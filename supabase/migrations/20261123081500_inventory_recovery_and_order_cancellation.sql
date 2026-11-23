ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_status_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN (
    'pending_payment', 'payment_expired', 'escrow_held', 'shipped',
    'delivered', 'completed', 'disputed', 'refunded', 'in_escrow',
    'cancelled'
  ));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS inventory_returned_at timestamptz,
  ADD COLUMN IF NOT EXISTS inventory_returned_by uuid REFERENCES public.profiles(id);

CREATE OR REPLACE FUNCTION public.guard_order_inventory_recovery()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'cancelled'
    AND OLD.status IS DISTINCT FROM 'cancelled'
    AND current_setting('app.inventory_recovery_action', true) IS DISTINCT FROM 'cancel' THEN
    RAISE EXCEPTION 'Orders can only be cancelled through the order cancellation workflow.';
  END IF;

  IF (
    NEW.inventory_returned_at IS DISTINCT FROM OLD.inventory_returned_at
    OR NEW.inventory_returned_by IS DISTINCT FROM OLD.inventory_returned_by
  ) AND current_setting('app.inventory_recovery_action', true) IS DISTINCT FROM 'return' THEN
    RAISE EXCEPTION 'Return inventory can only be recorded through the return workflow.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_order_inventory_recovery ON public.orders;
CREATE TRIGGER guard_order_inventory_recovery
  BEFORE UPDATE OF status, inventory_returned_at, inventory_returned_by
  ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_order_inventory_recovery();

CREATE OR REPLACE FUNCTION public.cancel_cash_on_delivery_order(p_order_id uuid)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_listing public.listings%ROWTYPE;
  v_seller_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to cancel this order.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;

  SELECT seller_id INTO v_seller_id
  FROM public.boutiques
  WHERE id = v_order.boutique_id;

  IF auth.uid() NOT IN (v_order.buyer_id, v_seller_id) THEN
    RAISE EXCEPTION 'Only the buyer or seller can cancel this order.';
  END IF;
  IF v_order.status <> 'escrow_held'
    OR v_order.payment_method <> 'cash_on_delivery'
    OR v_order.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only an unshipped cash-on-delivery order can be cancelled here.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.delivery_jobs
    WHERE order_id = v_order.id AND status <> 'cancelled'
  ) THEN
    RAISE EXCEPTION 'Cancel the active courier delivery before cancelling this order.';
  END IF;

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = v_order.listing_id
  FOR UPDATE;
  IF NOT FOUND OR v_listing.listing_type <> 'fixed' OR v_listing.status <> 'sold' THEN
    RAISE EXCEPTION 'This order cannot safely return its listing to inventory.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.orders AS other_order
    WHERE other_order.listing_id = v_listing.id
      AND other_order.id <> v_order.id
      AND other_order.status NOT IN ('refunded', 'cancelled', 'payment_expired')
  ) THEN
    RAISE EXCEPTION 'Another order is still associated with this listing.';
  END IF;

  PERFORM set_config('app.inventory_recovery_action', 'cancel', true);
  UPDATE public.orders
  SET status = 'cancelled'
  WHERE id = v_order.id;

  UPDATE public.listings
  SET status = CASE WHEN moderation_status = 'approved' THEN 'active' ELSE 'draft' END
  WHERE id = v_listing.id AND status = 'sold';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The listing could not be restored to inventory.';
  END IF;

  RETURN QUERY SELECT true, 'Order cancelled and the item returned to inventory.'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_cash_on_delivery_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_cash_on_delivery_order(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_order_return_received(p_order_id uuid)
RETURNS TABLE(success boolean, message text, listing_status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_listing public.listings%ROWTYPE;
  v_seller_id uuid;
  v_listing_status text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to record a returned item.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'refunded' THEN
    RAISE EXCEPTION 'Only a refunded order can be recorded as returned.';
  END IF;
  IF v_order.inventory_returned_at IS NOT NULL THEN
    RAISE EXCEPTION 'This return has already been recorded.';
  END IF;

  SELECT seller_id INTO v_seller_id
  FROM public.boutiques
  WHERE id = v_order.boutique_id;
  IF auth.uid() <> v_seller_id THEN
    RAISE EXCEPTION 'Only the seller can confirm receipt of the returned item.';
  END IF;

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = v_order.listing_id
  FOR UPDATE;
  IF NOT FOUND OR v_listing.status NOT IN ('sold', 'draft') THEN
    RAISE EXCEPTION 'The listing is not eligible for return inventory recovery.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.orders AS other_order
    WHERE other_order.listing_id = v_listing.id
      AND other_order.id <> v_order.id
      AND other_order.status NOT IN ('refunded', 'cancelled', 'payment_expired')
  ) THEN
    RAISE EXCEPTION 'Another order is still associated with this listing.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.trade_inventory_locks
    WHERE listing_id = v_listing.id AND lock_status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'This listing is committed to an active barter offer.';
  END IF;

  PERFORM set_config('app.inventory_recovery_action', 'return', true);
  UPDATE public.orders
  SET inventory_returned_at = now(),
      inventory_returned_by = auth.uid()
  WHERE id = v_order.id;

  IF v_listing.listing_type = 'auction' THEN
    v_listing_status := 'draft';
  ELSIF v_listing.moderation_status = 'approved' THEN
    v_listing_status := 'active';
  ELSE
    v_listing_status := 'draft';
  END IF;

  UPDATE public.listings
  SET status = v_listing_status
  WHERE id = v_listing.id;

  RETURN QUERY SELECT true,
    CASE
      WHEN v_listing.listing_type = 'auction'
        THEN 'Return recorded. Create a new auction listing to preserve the original bid history.'
      WHEN v_listing_status = 'active'
        THEN 'Return recorded and the approved item is available again.'
      ELSE 'Return recorded. The listing needs moderation before it can become available.'
    END::text,
    v_listing_status;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_order_return_received(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_order_return_received(uuid) TO authenticated;
