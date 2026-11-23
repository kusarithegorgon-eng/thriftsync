CREATE TABLE IF NOT EXISTS public.local_pickup_handoff_secrets (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  handoff_code text NOT NULL UNIQUE CHECK (handoff_code ~ '^[A-F0-9]{12}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_cash_collected_at timestamptz;

ALTER TABLE public.local_pickup_handoff_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.local_pickup_handoff_secrets FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.local_pickup_handoff_authorizations (
  transaction_id bigint NOT NULL,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  PRIMARY KEY (transaction_id, order_id)
);

ALTER TABLE public.local_pickup_handoff_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.local_pickup_handoff_authorizations FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_buyer_local_pickup_handoff_code(p_order_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_code text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to open the local pickup confirmation QR.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.buyer_id <> auth.uid()
    OR v_order.delivery_method <> 'pickup'
    OR v_order.status <> 'shipped' THEN
    RAISE EXCEPTION 'Only the buyer of a shipped local pickup order can open its handoff QR.';
  END IF;

  INSERT INTO public.local_pickup_handoff_secrets (order_id, handoff_code)
  VALUES (
    p_order_id,
    upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
  )
  ON CONFLICT (order_id) DO NOTHING;

  SELECT handoff_code INTO v_code
  FROM public.local_pickup_handoff_secrets
  WHERE order_id = p_order_id;

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.get_buyer_local_pickup_handoff_code(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_buyer_local_pickup_handoff_code(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_local_pickup_handoff_confirmation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_authorized boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.local_pickup_handoff_authorizations
    WHERE transaction_id = txid_current()
      AND order_id = NEW.id
  ) INTO v_authorized;

  IF NEW.status = 'delivered'
    AND OLD.status IS DISTINCT FROM 'delivered'
    AND OLD.delivery_method = 'pickup'
    AND NOT v_authorized THEN
    RAISE EXCEPTION 'Local pickup delivery must be confirmed by the seller using the buyer handoff code.';
  END IF;
  IF NEW.pickup_cash_collected_at IS DISTINCT FROM OLD.pickup_cash_collected_at
    AND NOT v_authorized THEN
    RAISE EXCEPTION 'Local pickup cash collection can only be recorded during seller handoff confirmation.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_local_pickup_handoff_confirmation ON public.orders;
CREATE TRIGGER guard_local_pickup_handoff_confirmation
  BEFORE UPDATE OF status, pickup_cash_collected_at ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_local_pickup_handoff_confirmation();

CREATE OR REPLACE FUNCTION public.confirm_seller_local_pickup_handoff(
  p_order_id uuid,
  p_handoff_code text,
  p_cash_collected boolean
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_seller_id uuid;
  v_saved_code text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to confirm the local pickup handoff.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'Order not found.'::text;
    RETURN;
  END IF;
  IF v_order.delivery_method <> 'pickup' OR v_order.status <> 'shipped' THEN
    RETURN QUERY SELECT false, 'This local pickup order is not awaiting handoff confirmation.'::text;
    RETURN;
  END IF;

  SELECT seller_id INTO v_seller_id
  FROM public.boutiques
  WHERE id = v_order.boutique_id;
  IF v_seller_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only this order''s seller can confirm local pickup.';
  END IF;

  SELECT handoff_code INTO v_saved_code
  FROM public.local_pickup_handoff_secrets
  WHERE order_id = p_order_id
  FOR UPDATE;
  IF v_saved_code IS NULL OR p_handoff_code IS NULL
    OR upper(btrim(p_handoff_code)) <> v_saved_code THEN
    RETURN QUERY SELECT false, 'The buyer handoff QR code is incorrect or expired.'::text;
    RETURN;
  END IF;
  IF v_order.payment_method = 'cash_on_delivery'
    AND NOT COALESCE(p_cash_collected, false) THEN
    RETURN QUERY SELECT false, 'Confirm cash collection before recording this COD pickup.'::text;
    RETURN;
  END IF;

  INSERT INTO public.local_pickup_handoff_authorizations (transaction_id, order_id)
  VALUES (txid_current(), p_order_id);
  UPDATE public.orders
  SET status = 'delivered',
      pickup_cash_collected_at = CASE
        WHEN v_order.payment_method = 'cash_on_delivery' THEN now()
        ELSE NULL
      END
  WHERE id = p_order_id;
  DELETE FROM public.local_pickup_handoff_authorizations
  WHERE transaction_id = txid_current()
    AND order_id = p_order_id;
  DELETE FROM public.local_pickup_handoff_secrets
  WHERE order_id = p_order_id;

  RETURN QUERY SELECT true, 'Local pickup handoff confirmed.'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_seller_local_pickup_handoff(uuid, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_seller_local_pickup_handoff(uuid, text, boolean)
  TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_order_delivered(uuid)
  FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'orders'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
  END IF;
END;
$$;
