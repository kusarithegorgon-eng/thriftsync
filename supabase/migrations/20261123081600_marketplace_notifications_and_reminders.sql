CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE IF NOT EXISTS public.marketplace_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('order', 'listing', 'checkout')),
  entity_id uuid NOT NULL,
  dedupe_key text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_id, dedupe_key)
);

ALTER TABLE public.marketplace_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_notifications REPLICA IDENTITY FULL;

DROP POLICY IF EXISTS "Users read their marketplace notifications"
  ON public.marketplace_notifications;
CREATE POLICY "Users read their marketplace notifications"
  ON public.marketplace_notifications
  FOR SELECT TO authenticated
  USING (recipient_id = auth.uid());

GRANT SELECT ON public.marketplace_notifications TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'marketplace_notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.marketplace_notifications;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_marketplace_notification(
  p_recipient_id uuid,
  p_notification_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_dedupe_key text,
  p_title text,
  p_body text
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.marketplace_notifications (
    recipient_id, notification_type, entity_type, entity_id, dedupe_key, title, body
  )
  VALUES (
    p_recipient_id, p_notification_type, p_entity_type, p_entity_id,
    p_dedupe_key, p_title, p_body
  )
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_notification(
  uuid, text, text, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mark_marketplace_notification_read(p_notification_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'User authentication required.';
  END IF;

  UPDATE public.marketplace_notifications
  SET read_at = COALESCE(read_at, now())
  WHERE id = p_notification_id AND recipient_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.mark_marketplace_notification_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_marketplace_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_order_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seller_id uuid;
  v_order_label text;
  v_title text;
  v_body text;
BEGIN
  SELECT seller_id INTO v_seller_id
  FROM public.boutiques
  WHERE id = NEW.boutique_id;

  v_order_label := 'Order ' || left(NEW.id::text, 8);

  IF TG_OP = 'INSERT' THEN
    PERFORM public.create_marketplace_notification(
      NEW.buyer_id, 'order_created', 'order', NEW.id, 'order-created:' || NEW.id,
      'Order confirmed', v_order_label || ' has been placed. Track its progress in My Orders.'
    );
    PERFORM public.create_marketplace_notification(
      v_seller_id, 'order_created', 'order', NEW.id, 'seller-order-created:' || NEW.id,
      'New order received', v_order_label || ' is ready for fulfillment.'
    );
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_title := 'Order update';
    v_body := v_order_label || ' is now ' || replace(NEW.status, '_', ' ') || '.';
    PERFORM public.create_marketplace_notification(
      NEW.buyer_id, 'order_status', 'order', NEW.id,
      'order-status:' || NEW.id || ':' || NEW.status,
      v_title, v_body
    );
    PERFORM public.create_marketplace_notification(
      v_seller_id, 'order_status', 'order', NEW.id,
      'seller-order-status:' || NEW.id || ':' || NEW.status,
      v_title, v_body
    );
  END IF;

  IF NEW.inventory_returned_at IS DISTINCT FROM OLD.inventory_returned_at
    AND NEW.inventory_returned_at IS NOT NULL THEN
    PERFORM public.create_marketplace_notification(
      NEW.buyer_id, 'item_returned', 'order', NEW.id, 'item-returned:' || NEW.id,
      'Returned item received', 'The seller confirmed receiving the returned item.'
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_order_activity ON public.orders;
CREATE TRIGGER notify_order_activity
  AFTER INSERT OR UPDATE OF status, inventory_returned_at
  ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_order_activity();

CREATE OR REPLACE FUNCTION public.notify_expiring_marketplace_deadlines()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted_count integer := 0;
  v_rows integer;
BEGIN
  INSERT INTO public.marketplace_notifications (
    recipient_id, notification_type, entity_type, entity_id, dedupe_key, title, body
  )
  SELECT
    checkout.buyer_id,
    'checkout_expiring',
    'checkout',
    checkout.id,
    'checkout-expiring:' || checkout.id,
    'Checkout reservation expires soon',
    'Your reserved cart items will be released in about five minutes unless payment is completed.'
  FROM public.paymongo_checkouts AS checkout
  WHERE checkout.status = 'pending'
    AND checkout.expires_at > now()
    AND checkout.expires_at <= now() + interval '5 minutes'
    AND COALESCE(checkout.payload->>'kind', 'fixed_items') <> 'auction_payment'
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_inserted_count := v_inserted_count + v_rows;

  INSERT INTO public.marketplace_notifications (
    recipient_id, notification_type, entity_type, entity_id, dedupe_key, title, body
  )
  SELECT
    orders.buyer_id,
    'auction_payment_reminder',
    'order',
    orders.id,
    'auction-payment-reminder:' || reminder.lead_label || ':' || orders.id,
    'Auction payment deadline approaching',
    'Complete payment for your auction win before the ' || reminder.lead_label || ' deadline.'
  FROM public.orders AS orders
  CROSS JOIN (
    VALUES ('4-hour'::text, interval '4 hours'),
           ('1-hour'::text, interval '1 hour')
  ) AS reminder(lead_label, lead_time)
  WHERE orders.status = 'pending_payment'
    AND orders.payment_due_at > now()
    AND orders.payment_due_at <= now() + reminder.lead_time
    AND orders.payment_due_at > now() + reminder.lead_time - interval '5 minutes'
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_inserted_count := v_inserted_count + v_rows;

  RETURN v_inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_expiring_marketplace_deadlines()
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'notify-marketplace-deadlines'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;

  PERFORM cron.schedule(
    'notify-marketplace-deadlines',
    '* * * * *',
    'SELECT public.notify_expiring_marketplace_deadlines();'
  );
END;
$$;
