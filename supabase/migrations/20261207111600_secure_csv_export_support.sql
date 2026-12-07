ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

UPDATE public.orders AS orders
SET completed_at = (
  SELECT max(events.created_at)
  FROM public.order_events AS events
  WHERE events.order_reference = orders.id
    AND events.new_status = 'completed'
)
WHERE orders.status = 'completed'
  AND orders.completed_at IS NULL;

CREATE OR REPLACE FUNCTION public.set_order_completed_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'completed' THEN
      NEW.completed_at := COALESCE(NEW.completed_at, now());
    ELSIF NEW.completed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only completed orders can have a completion timestamp.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    NEW.completed_at := now();
  ELSIF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'Order completion timestamps cannot be changed directly.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_order_completed_at_insert ON public.orders;
CREATE TRIGGER set_order_completed_at_insert
  BEFORE INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_order_completed_at();

DROP TRIGGER IF EXISTS set_order_completed_at_update ON public.orders;
CREATE TRIGGER set_order_completed_at_update
  BEFORE UPDATE OF status, completed_at ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_order_completed_at();

CREATE OR REPLACE FUNCTION public.export_admin_escrow_ledger()
RETURNS TABLE(
  order_id uuid,
  tracking_code text,
  gross_total numeric,
  escrow_status text,
  dispute_flagged boolean,
  created_at timestamptz,
  settled_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;

  RETURN QUERY
  SELECT
    o.id,
    COALESCE(job.tracking_code, o.tracking_number),
    o.amount,
    o.status,
    (
      o.status = 'disputed'
      OR EXISTS (
        SELECT 1 FROM public.order_transaction_complaints AS complaint
        WHERE complaint.order_id = o.id
      )
    ),
    o.created_at,
    o.completed_at
  FROM public.orders AS o
  LEFT JOIN LATERAL (
    SELECT delivery_job.tracking_code
    FROM public.delivery_jobs AS delivery_job
    WHERE delivery_job.order_id = o.id
    ORDER BY delivery_job.created_at DESC
    LIMIT 1
  ) AS job ON true
  ORDER BY o.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.export_admin_escrow_ledger()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_admin_escrow_ledger()
  TO authenticated;
