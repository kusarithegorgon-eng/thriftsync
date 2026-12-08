CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE IF NOT EXISTS public.marketplace_automation_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id IS TRUE),
  barter_offer_expiry_hours integer NOT NULL DEFAULT 72
    CHECK (barter_offer_expiry_hours BETWEEN 1 AND 720),
  unpaid_order_expiry_hours integer NOT NULL DEFAULT 24
    CHECK (unpaid_order_expiry_hours BETWEEN 1 AND 720),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.marketplace_automation_settings
  ADD COLUMN IF NOT EXISTS id boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS barter_offer_expiry_hours integer NOT NULL DEFAULT 72,
  ADD COLUMN IF NOT EXISTS unpaid_order_expiry_hours integer NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

WITH selected_setting AS (
  SELECT ctid
  FROM public.marketplace_automation_settings
  WHERE id IS TRUE
  ORDER BY updated_at DESC NULLS LAST
  LIMIT 1
)
UPDATE public.marketplace_automation_settings
SET id = false
WHERE id IS TRUE
  AND ctid NOT IN (SELECT ctid FROM selected_setting);

INSERT INTO public.marketplace_automation_settings (id)
SELECT true
WHERE NOT EXISTS (
  SELECT 1
  FROM public.marketplace_automation_settings
  WHERE id IS TRUE
);

ALTER TABLE public.marketplace_automation_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_automation_settings FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.apply_marketplace_expiration_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.barter_offer_expiry_hours IS DISTINCT FROM NEW.barter_offer_expiry_hours THEN
    UPDATE public.trade_offers
    SET expires_at = COALESCE(created_at, now())
      + make_interval(hours => NEW.barter_offer_expiry_hours)
    WHERE status IN ('PENDING', 'COUNTERED');
  END IF;

  IF OLD.unpaid_order_expiry_hours IS DISTINCT FROM NEW.unpaid_order_expiry_hours THEN
    UPDATE public.orders
    SET payment_due_at = COALESCE(created_at, now())
      + make_interval(hours => NEW.unpaid_order_expiry_hours)
    WHERE status = 'pending_payment';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS apply_marketplace_expiration_settings
  ON public.marketplace_automation_settings;
CREATE TRIGGER apply_marketplace_expiration_settings
  BEFORE UPDATE ON public.marketplace_automation_settings
  FOR EACH ROW EXECUTE FUNCTION public.apply_marketplace_expiration_settings();

CREATE OR REPLACE FUNCTION public.set_marketplace_expiration_deadlines()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_barter_hours integer;
  v_order_hours integer;
BEGIN
  SELECT barter_offer_expiry_hours, unpaid_order_expiry_hours
  INTO v_barter_hours, v_order_hours
  FROM public.marketplace_automation_settings
  WHERE id IS TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Marketplace automation settings are missing.';
  END IF;

  IF TG_TABLE_NAME = 'trade_offers' THEN
    NEW.expires_at := COALESCE(NEW.created_at, now())
      + make_interval(hours => v_barter_hours);
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'pending_payment' THEN
      NEW.payment_due_at := COALESCE(NEW.created_at, now())
        + make_interval(hours => v_order_hours);
    END IF;
  ELSIF NEW.status = 'pending_payment' AND OLD.status IS DISTINCT FROM NEW.status THEN
    NEW.payment_due_at := COALESCE(NEW.created_at, now())
      + make_interval(hours => v_order_hours);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_marketplace_trade_expiration_deadline
  ON public.trade_offers;
CREATE TRIGGER set_marketplace_trade_expiration_deadline
  BEFORE INSERT ON public.trade_offers
  FOR EACH ROW EXECUTE FUNCTION public.set_marketplace_expiration_deadlines();

DROP TRIGGER IF EXISTS set_marketplace_order_expiration_deadline
  ON public.orders;
CREATE TRIGGER set_marketplace_order_expiration_deadline
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.set_marketplace_expiration_deadlines();

UPDATE public.trade_offers AS offer
SET expires_at = COALESCE(offer.created_at, now())
  + make_interval(hours => settings.barter_offer_expiry_hours)
FROM public.marketplace_automation_settings AS settings
WHERE settings.id IS TRUE
  AND offer.status IN ('PENDING', 'COUNTERED');

UPDATE public.orders AS marketplace_order
SET payment_due_at = COALESCE(marketplace_order.created_at, now())
  + make_interval(hours => settings.unpaid_order_expiry_hours)
FROM public.marketplace_automation_settings AS settings
WHERE settings.id IS TRUE
  AND marketplace_order.status = 'pending_payment';

CREATE INDEX IF NOT EXISTS idx_orders_pending_payment_deadline
  ON public.orders (payment_due_at, id)
  WHERE status = 'pending_payment';

CREATE OR REPLACE FUNCTION public.run_marketplace_expiration_jobs()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_expired_offers integer;
  v_expired_orders integer;
BEGIN
  v_expired_offers := public.expire_trade_offers();
  v_expired_orders := public.expire_unpaid_auction_orders();

  RETURN jsonb_build_object(
    'expired_trade_offers', v_expired_offers,
    'expired_unpaid_orders', v_expired_orders
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_marketplace_expiration_jobs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_marketplace_expiration_jobs() TO service_role;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid
    FROM cron.job
    WHERE jobname IN ('expire-trade-offers', 'expire-unpaid-auction-orders', 'expire-marketplace-deadlines')
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;

  PERFORM cron.schedule(
    'expire-marketplace-deadlines',
    '* * * * *',
    'SELECT public.run_marketplace_expiration_jobs();'
  );
END;
$$;