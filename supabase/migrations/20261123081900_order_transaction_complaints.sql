CREATE TABLE IF NOT EXISTS public.order_transaction_complaints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN (
    'incomplete_or_not_received', 'cancelled_order', 'disputed_transaction', 'other'
  )),
  description text NOT NULL CHECK (
    char_length(btrim(description)) BETWEEN 10 AND 2000
  ),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'under_review', 'resolved', 'dismissed')
  ),
  admin_notes text,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_transaction_complaints_status_created_idx
  ON public.order_transaction_complaints (status, created_at DESC);
CREATE INDEX IF NOT EXISTS order_transaction_complaints_reporter_order_idx
  ON public.order_transaction_complaints (reporter_id, order_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_transaction_complaint_per_participant
  ON public.order_transaction_complaints (order_id, reporter_id)
  WHERE status IN ('pending', 'under_review');

ALTER TABLE public.order_transaction_complaints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Reporters and admins read transaction complaints"
  ON public.order_transaction_complaints;
CREATE POLICY "Reporters and admins read transaction complaints"
  ON public.order_transaction_complaints
  FOR SELECT TO authenticated
  USING (
    reporter_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'admin'
    )
  );

GRANT SELECT ON public.order_transaction_complaints TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.order_transaction_complaints
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_order_transaction_complaint(
  p_order_id uuid,
  p_category text,
  p_description text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_buyer_id uuid;
  v_seller_id uuid;
  v_complaint_id uuid;
  v_recipient_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to submit a transaction complaint.';
  END IF;
  IF p_category NOT IN (
    'incomplete_or_not_received', 'cancelled_order', 'disputed_transaction', 'other'
  ) THEN
    RAISE EXCEPTION 'Choose a valid transaction complaint category.';
  END IF;
  IF p_description IS NULL OR char_length(btrim(p_description)) < 10
    OR char_length(p_description) > 2000 THEN
    RAISE EXCEPTION 'Describe the transaction issue in 10 to 2000 characters.';
  END IF;

  SELECT o.buyer_id, b.seller_id
  INTO v_buyer_id, v_seller_id
  FROM public.orders AS o
  JOIN public.boutiques AS b ON b.id = o.boutique_id
  WHERE o.id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF auth.uid() NOT IN (v_buyer_id, v_seller_id) THEN
    RAISE EXCEPTION 'Only the buyer or seller on this order can submit a complaint.';
  END IF;

  INSERT INTO public.order_transaction_complaints (
    order_id, reporter_id, category, description
  )
  VALUES (p_order_id, auth.uid(), p_category, btrim(p_description))
  RETURNING id INTO v_complaint_id;

  v_recipient_id := CASE
    WHEN auth.uid() = v_buyer_id THEN v_seller_id
    ELSE v_buyer_id
  END;
  PERFORM public.create_marketplace_notification(
    v_recipient_id,
    'transaction_complaint',
    'order',
    p_order_id,
    'transaction-complaint:' || v_complaint_id,
    'A transaction complaint was submitted',
    'A participant submitted an issue about order ' || left(p_order_id::text, 8)
      || '. An administrator will review it.'
  );

  RETURN v_complaint_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_order_transaction_complaint(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_order_transaction_complaint(uuid, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.review_order_transaction_complaint(
  p_complaint_id uuid,
  p_decision text,
  p_admin_notes text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_complaint public.order_transaction_complaints%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_decision NOT IN ('review', 'resolve', 'dismiss') THEN
    RAISE EXCEPTION 'Choose a valid complaint review action.';
  END IF;

  SELECT * INTO v_complaint
  FROM public.order_transaction_complaints
  WHERE id = p_complaint_id
  FOR UPDATE;
  IF NOT FOUND OR v_complaint.status IN ('resolved', 'dismissed') THEN
    RAISE EXCEPTION 'Open transaction complaint not found.';
  END IF;

  UPDATE public.order_transaction_complaints
  SET status = CASE p_decision
        WHEN 'review' THEN 'under_review'
        WHEN 'resolve' THEN 'resolved'
        ELSE 'dismissed'
      END,
      admin_notes = left(btrim(COALESCE(p_admin_notes, '')), 2000),
      reviewed_by = auth.uid(),
      reviewed_at = now()
  WHERE id = v_complaint.id;

  PERFORM public.create_marketplace_notification(
    v_complaint.reporter_id,
    'transaction_complaint_update',
    'order',
    v_complaint.order_id,
    'transaction-complaint-update:' || v_complaint.id || ':' || p_decision,
    'Transaction complaint updated',
    CASE p_decision
      WHEN 'review' THEN 'An administrator is reviewing your transaction complaint.'
      WHEN 'resolve' THEN 'An administrator resolved your transaction complaint.'
      ELSE 'An administrator dismissed your transaction complaint.'
    END
  );

  RETURN QUERY SELECT true,
    CASE p_decision
      WHEN 'review' THEN 'Complaint moved to administrator review.'
      WHEN 'resolve' THEN 'Complaint resolved.'
      ELSE 'Complaint dismissed.'
    END::text;
END;
$$;

REVOKE ALL ON FUNCTION public.review_order_transaction_complaint(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_order_transaction_complaint(uuid, text, text)
  TO authenticated;
