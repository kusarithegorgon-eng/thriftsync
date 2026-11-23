CREATE OR REPLACE FUNCTION public.reject_new_locker_fulfillment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.delivery_method = 'locker' THEN
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'Locker pickup is no longer available. Choose courier delivery or local pickup.';
    ELSIF OLD.delivery_method IS DISTINCT FROM 'locker' THEN
      RAISE EXCEPTION 'Locker pickup is no longer available. Choose courier delivery or local pickup.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reject_new_locker_fulfillment ON public.orders;
CREATE TRIGGER reject_new_locker_fulfillment
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_new_locker_fulfillment();

REVOKE ALL ON FUNCTION public.generate_handoff_pin(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_handoff_pickup(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_dropped_off(uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_order_locker_dropped_off(uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_order_locker_pickup(uuid, text)
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.locker_handoffs, public.locker_locations
  FROM PUBLIC, anon, authenticated;
