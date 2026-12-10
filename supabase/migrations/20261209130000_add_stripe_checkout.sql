ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_payment_method_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method IN ('stripe', 'paymongo', 'voucher', 'gcash_demo', 'cash_on_delivery', 'unknown'));

ALTER TABLE public.paymongo_checkouts
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'paymongo';

ALTER TABLE public.paymongo_checkouts
  DROP CONSTRAINT IF EXISTS paymongo_checkouts_provider_check;

ALTER TABLE public.paymongo_checkouts
  ADD CONSTRAINT paymongo_checkouts_provider_check
  CHECK (provider IN ('paymongo', 'stripe'));

CREATE INDEX IF NOT EXISTS paymongo_checkouts_provider_pending_expiry_idx
  ON public.paymongo_checkouts (provider, expires_at)
  WHERE status IN ('pending', 'paid');

CREATE OR REPLACE FUNCTION public.create_auction_stripe_checkout(p_order_id uuid)
RETURNS TABLE(checkout_id uuid, amount_centavos integer, expires_at timestamptz, listing_title text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_checkout_id uuid;
  v_amount_centavos integer;
  v_expires_at timestamptz;
  v_listing_title text;
BEGIN
  SELECT result.checkout_id, result.amount_centavos, result.expires_at, result.listing_title
  INTO v_checkout_id, v_amount_centavos, v_expires_at, v_listing_title
  FROM public.create_auction_paymongo_checkout(p_order_id) AS result;

  UPDATE public.paymongo_checkouts
  SET provider = 'stripe', updated_at = now()
  WHERE id = v_checkout_id AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not mark the auction checkout for Stripe.';
  END IF;

  RETURN QUERY SELECT v_checkout_id, v_amount_centavos, v_expires_at, v_listing_title;
END;
$$;

REVOKE ALL ON FUNCTION public.create_auction_stripe_checkout(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_auction_stripe_checkout(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fulfill_stripe_checkout(p_checkout_id uuid)
RETURNS TABLE(order_ids uuid[], discount_amount numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_ids uuid[];
  v_discount_amount numeric;
BEGIN
  SELECT result.order_ids, result.discount_amount
  INTO v_order_ids, v_discount_amount
  FROM public.fulfill_paymongo_checkout(p_checkout_id) AS result;

  UPDATE public.orders
  SET payment_method = 'stripe'
  WHERE id = ANY(v_order_ids);

  RETURN QUERY SELECT v_order_ids, v_discount_amount;
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_stripe_checkout(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_stripe_checkout(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fulfill_stripe_auction_order(p_checkout_id uuid)
RETURNS TABLE(order_ids uuid[], discount_amount numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_ids uuid[];
  v_discount_amount numeric;
BEGIN
  SELECT result.order_ids, result.discount_amount
  INTO v_order_ids, v_discount_amount
  FROM public.fulfill_paymongo_auction_order(p_checkout_id) AS result;

  UPDATE public.orders
  SET payment_method = 'stripe'
  WHERE id = ANY(v_order_ids);

  RETURN QUERY SELECT v_order_ids, v_discount_amount;
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_stripe_auction_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_stripe_auction_order(uuid) TO service_role;
