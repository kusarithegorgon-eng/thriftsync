ALTER TABLE public.general_reports
  ADD COLUMN IF NOT EXISTS reported_message_source text,
  ADD COLUMN IF NOT EXISTS reported_message_id uuid,
  ADD COLUMN IF NOT EXISTS reported_message_snapshot text,
  ADD COLUMN IF NOT EXISTS reported_message_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reported_listing_title text,
  ADD COLUMN IF NOT EXISTS reported_listing_images text[] NOT NULL DEFAULT '{}';

DROP POLICY IF EXISTS "Admins update general reports" ON public.general_reports;

ALTER TABLE public.general_reports
  DROP CONSTRAINT IF EXISTS general_reports_status_check;

UPDATE public.general_reports
SET status = CASE status
  WHEN 'pending' THEN 'pending_review'
  WHEN 'under_review' THEN 'escalated'
  WHEN 'resolved' THEN 'action_taken'
  WHEN 'dismissed' THEN 'no_violation'
  ELSE status
END;

ALTER TABLE public.general_reports
  ADD CONSTRAINT general_reports_status_check
  CHECK (status IN ('pending_review', 'under_review', 'action_taken', 'no_violation', 'escalated'));

ALTER TABLE public.general_reports
  ALTER COLUMN status SET DEFAULT 'pending_review';

ALTER TABLE public.general_reports
  DROP CONSTRAINT IF EXISTS general_reports_violation_category_check;

ALTER TABLE public.general_reports
  ADD CONSTRAINT general_reports_violation_category_check
  CHECK (violation_category IN (
    'counterfeit_item', 'stolen_goods', 'misleading_location',
    'abusive_content', 'harassment', 'spam'
  ));

ALTER TABLE public.general_reports
  DROP CONSTRAINT IF EXISTS general_reports_evidence_paths_check;

ALTER TABLE public.general_reports
  ADD CONSTRAINT general_reports_evidence_paths_check
  CHECK (
    (reported_message_source IS NOT NULL AND cardinality(evidence_paths) BETWEEN 0 AND 5)
    OR (reported_message_source IS NULL AND cardinality(evidence_paths) BETWEEN 1 AND 5)
  );

ALTER TABLE public.general_reports
  ADD CONSTRAINT general_reports_reported_message_check
  CHECK (
    (reported_message_source IS NULL AND reported_message_id IS NULL
      AND reported_message_snapshot IS NULL AND reported_message_sent_at IS NULL)
    OR (reported_message_source IN ('marketplace', 'delivery')
      AND reported_message_id IS NOT NULL
      AND reported_message_snapshot IS NOT NULL
      AND reported_message_sent_at IS NOT NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS general_reports_reported_message_reporter_idx
  ON public.general_reports(reporter_id, reported_message_source, reported_message_id)
  WHERE reported_message_source IS NOT NULL;

CREATE OR REPLACE FUNCTION public.snapshot_general_report_listing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_title text;
  v_images text[];
BEGIN
  IF NEW.listing_id IS NOT NULL THEN
    SELECT listing.title, COALESCE(listing.images, '{}')
    INTO v_title, v_images
    FROM public.listings AS listing
    WHERE listing.id = NEW.listing_id;
    NEW.reported_listing_title := v_title;
    NEW.reported_listing_images := v_images;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.snapshot_general_report_listing() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS snapshot_general_report_listing ON public.general_reports;
CREATE TRIGGER snapshot_general_report_listing
  BEFORE INSERT ON public.general_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.snapshot_general_report_listing();

ALTER TABLE public.moderation_actions
  DROP CONSTRAINT IF EXISTS moderation_actions_action_check;

ALTER TABLE public.moderation_actions
  ADD CONSTRAINT moderation_actions_action_check
  CHECK (action IN (
    'warning', 'correction_request', 'temporary_hide', 'restore',
    'report_classified', 'temporary_hide_expired', 'report_review_started',
    'report_action_taken', 'report_no_violation', 'report_escalated',
    'report_note_recorded'
  ));

INSERT INTO public.moderation_actions (
  general_report_id, actor_id, action, notes, created_at
)
SELECT
  report.id,
  latest_action.actor_id,
  'report_note_recorded',
  report.admin_notes,
  COALESCE(latest_action.created_at, report.created_at)
FROM public.general_reports AS report
LEFT JOIN LATERAL (
  SELECT audit.actor_id, audit.created_at
  FROM public.admin_audit_logs AS audit
  WHERE audit.details->>'general_report_id' = report.id::text
  ORDER BY audit.created_at DESC
  LIMIT 1
) AS latest_action ON true
WHERE NULLIF(btrim(report.admin_notes), '') IS NOT NULL;

UPDATE public.general_reports SET admin_notes = NULL
WHERE admin_notes IS NOT NULL;

ALTER TABLE public.marketplace_notifications
  DROP CONSTRAINT IF EXISTS marketplace_notifications_entity_type_check;

ALTER TABLE public.marketplace_notifications
  ADD CONSTRAINT marketplace_notifications_entity_type_check
  CHECK (entity_type IN ('order', 'listing', 'checkout', 'report'));

CREATE OR REPLACE FUNCTION public.submit_message_report(
  p_message_id uuid,
  p_message_source text,
  p_violation_category text,
  p_description text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reported_user_id uuid;
  v_listing_id uuid;
  v_message_body text;
  v_message_sent_at timestamptz;
  v_report_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  IF p_message_source IS NULL OR p_message_source NOT IN ('marketplace', 'delivery') THEN
    RAISE EXCEPTION 'Choose a supported message source.';
  END IF;
  IF p_violation_category IS NULL
    OR p_violation_category NOT IN ('abusive_content', 'harassment', 'spam') THEN
    RAISE EXCEPTION 'Choose a valid message report category.';
  END IF;
  IF p_description IS NULL OR length(btrim(p_description)) < 3 THEN
    RAISE EXCEPTION 'Explain why this message should be reviewed.';
  END IF;

  IF p_message_source = 'marketplace' THEN
    SELECT message.sender_id, message.listing_id, message.body, message.created_at
    INTO v_reported_user_id, v_listing_id, v_message_body, v_message_sent_at
    FROM public.messages AS message
    JOIN public.conversations AS conversation
      ON conversation.id = message.conversation_id
    WHERE message.id = p_message_id
      AND message.sender_id <> auth.uid()
      AND message.receiver_id = auth.uid()
      AND auth.uid() IN (conversation.buyer_id, conversation.seller_id)
      AND message.sender_id IN (conversation.buyer_id, conversation.seller_id);
  ELSE
    SELECT message.sender_id, orders.listing_id, message.body, message.created_at
    INTO v_reported_user_id, v_listing_id, v_message_body, v_message_sent_at
    FROM public.delivery_messages AS message
    JOIN public.delivery_jobs AS job ON job.id = message.delivery_job_id
    JOIN public.orders AS orders ON orders.id = job.order_id
    WHERE message.id = p_message_id
      AND message.sender_id <> auth.uid()
      AND public.can_access_delivery_chat_message(message.delivery_job_id, message.sender_id);
  END IF;

  IF v_reported_user_id IS NULL THEN
    RAISE EXCEPTION 'That message is unavailable or you are not allowed to report it.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.general_reports AS existing_report
    WHERE existing_report.reporter_id = auth.uid()
      AND existing_report.reported_message_source = p_message_source
      AND existing_report.reported_message_id = p_message_id
  ) THEN
    RAISE EXCEPTION 'You have already reported this message.';
  END IF;

  INSERT INTO public.general_reports (
    reporter_id, reported_user_id, listing_id, violation_category, description,
    evidence_paths, reported_message_source, reported_message_id,
    reported_message_snapshot, reported_message_sent_at
  )
  VALUES (
    auth.uid(), v_reported_user_id, v_listing_id, p_violation_category,
    left(btrim(p_description), 2000), '{}', p_message_source, p_message_id,
    left(v_message_body, 4000), v_message_sent_at
  )
  RETURNING id INTO v_report_id;

  RETURN v_report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_message_report(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_message_report(uuid, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_general_report(
  p_reported_user_id uuid,
  p_listing_id uuid,
  p_violation_category text,
  p_description text,
  p_evidence_paths text[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_report_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  IF p_reported_user_id IS NULL OR p_reported_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Choose a valid seller or listing to report.';
  END IF;
  IF p_violation_category IS NULL OR p_violation_category NOT IN (
    'counterfeit_item', 'stolen_goods', 'misleading_location',
    'abusive_content', 'harassment', 'spam'
  ) THEN
    RAISE EXCEPTION 'Choose a valid violation category.';
  END IF;
  IF p_description IS NULL OR length(btrim(p_description)) = 0 THEN
    RAISE EXCEPTION 'A description is required.';
  END IF;
  IF p_evidence_paths IS NULL OR cardinality(p_evidence_paths) NOT BETWEEN 1 AND 5
    OR EXISTS (
      SELECT 1 FROM unnest(p_evidence_paths) AS evidence_path
      WHERE evidence_path NOT LIKE auth.uid()::text || '/%'
        OR NOT EXISTS (
          SELECT 1 FROM storage.objects AS evidence
          WHERE evidence.bucket_id = 'report-evidence' AND evidence.name = evidence_path
        )
    ) THEN
    RAISE EXCEPTION 'Upload between one and five image files as report evidence.';
  END IF;
  IF p_listing_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.listings AS listing
    JOIN public.boutiques AS boutique ON boutique.id = listing.boutique_id
    WHERE listing.id = p_listing_id AND boutique.seller_id = p_reported_user_id
  ) THEN
    RAISE EXCEPTION 'The reported seller does not own this listing.';
  END IF;

  INSERT INTO public.general_reports (
    reporter_id, reported_user_id, listing_id, violation_category, description, evidence_paths
  ) VALUES (
    auth.uid(), p_reported_user_id, p_listing_id, p_violation_category,
    left(btrim(p_description), 2000), p_evidence_paths
  )
  RETURNING id INTO v_report_id;

  RETURN v_report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_general_report(uuid, uuid, text, text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_general_report(uuid, uuid, text, text, text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.start_general_report_review(
  p_report_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_report public.general_reports%ROWTYPE;
  v_notes text := NULLIF(left(btrim(COALESCE(p_notes, '')), 2000), '');
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'Content moderation access required.';
  END IF;

  SELECT * INTO v_report
  FROM public.general_reports
  WHERE id = p_report_id
  FOR UPDATE;
  IF NOT FOUND OR v_report.status <> 'pending_review' THEN
    RETURN QUERY SELECT false, 'Pending report not found.'::text;
    RETURN;
  END IF;

  UPDATE public.general_reports
  SET status = 'under_review'
  WHERE id = p_report_id;

  INSERT INTO public.moderation_actions (
    general_report_id, actor_id, action, notes
  )
  VALUES (p_report_id, auth.uid(), 'report_review_started', v_notes);
  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    auth.uid(),
    'general_report_review_started',
    jsonb_build_object('general_report_id', p_report_id, 'actor_role', v_role, 'notes', v_notes)
  );

  RETURN QUERY SELECT true, 'Report moved to under review.'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.start_general_report_review(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_general_report_review(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.classify_general_report(
  p_report_id uuid,
  p_priority text,
  p_notes text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_report public.general_reports%ROWTYPE;
  v_role text;
  v_notes text := NULLIF(left(btrim(COALESCE(p_notes, '')), 2000), '');
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'Content moderation access required.';
  END IF;
  IF p_priority IS NULL OR p_priority NOT IN ('low', 'normal', 'high', 'urgent') THEN
    RAISE EXCEPTION 'Choose a valid report priority.';
  END IF;
  IF v_role = 'moderator' AND v_notes IS NULL THEN
    RAISE EXCEPTION 'Add a note when classifying a report.';
  END IF;

  SELECT * INTO v_report
  FROM public.general_reports
  WHERE id = p_report_id
  FOR UPDATE;
  IF NOT FOUND OR v_report.status IN ('action_taken', 'no_violation') THEN
    RETURN QUERY SELECT false, 'Open report not found.'::text;
    RETURN;
  END IF;
  IF v_role = 'moderator' AND v_report.status = 'escalated' THEN
    RAISE EXCEPTION 'This escalated report is awaiting system administrator review.';
  END IF;
  UPDATE public.general_reports
  SET moderation_priority = p_priority
  WHERE id = p_report_id;

  INSERT INTO public.moderation_actions (
    general_report_id, actor_id, action, notes, classification
  )
  VALUES (p_report_id, auth.uid(), 'report_classified', v_notes, p_priority);
  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    auth.uid(),
    'report_classified',
    jsonb_build_object('general_report_id', p_report_id, 'priority', p_priority, 'notes', v_notes)
  );
  RETURN QUERY SELECT true, 'Report priority updated.'::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_general_report(
  p_report_id uuid,
  p_action text,
  p_admin_notes text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_report public.general_reports%ROWTYPE;
  v_status text;
  v_action text;
  v_notes text := NULLIF(left(btrim(COALESCE(p_admin_notes, '')), 2000), '');
BEGIN
  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'Content moderation access required.';
  END IF;
  IF p_action IS NULL
    OR p_action NOT IN ('action_taken', 'no_violation', 'escalate', 'resolve', 'dismiss') THEN
    RAISE EXCEPTION 'Choose action taken, no violation, or escalate.';
  END IF;
  IF v_notes IS NULL THEN
    RAISE EXCEPTION 'Add a note explaining this moderation decision.';
  END IF;

  SELECT * INTO v_report
  FROM public.general_reports
  WHERE id = p_report_id
  FOR UPDATE;
  IF NOT FOUND OR v_report.status IN ('action_taken', 'no_violation') THEN
    RETURN QUERY SELECT false, 'Open report not found.'::text;
    RETURN;
  END IF;
  IF v_role = 'moderator' AND v_report.status = 'escalated' THEN
    RAISE EXCEPTION 'This escalated report is awaiting system administrator review.';
  END IF;
  IF p_action = 'escalate' AND v_role <> 'moderator' THEN
    RAISE EXCEPTION 'Only a content moderator can escalate a report.';
  END IF;

  v_action := CASE p_action
    WHEN 'action_taken' THEN 'action_taken'
    WHEN 'resolve' THEN 'action_taken'
    WHEN 'no_violation' THEN 'no_violation'
    WHEN 'dismiss' THEN 'no_violation'
    ELSE 'escalate'
  END;
  IF v_role = 'moderator' AND v_report.status = 'pending_review'
    AND v_action IN ('action_taken', 'no_violation') THEN
    RAISE EXCEPTION 'Start the review before recording a final decision.';
  END IF;
  v_status := CASE v_action
    WHEN 'action_taken' THEN 'action_taken'
    WHEN 'no_violation' THEN 'no_violation'
    ELSE 'escalated'
  END;

  UPDATE public.general_reports
  SET status = v_status
  WHERE id = p_report_id;

  INSERT INTO public.moderation_actions (
    general_report_id, actor_id, action, notes
  )
  VALUES (
    p_report_id,
    auth.uid(),
    CASE v_status
      WHEN 'action_taken' THEN 'report_action_taken'
      WHEN 'no_violation' THEN 'report_no_violation'
      ELSE 'report_escalated'
    END,
    v_notes
  );
  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    auth.uid(),
    'general_report_' || v_status,
    jsonb_build_object(
      'general_report_id', p_report_id,
      'actor_role', v_role,
      'notes', v_notes
    )
  );

  RETURN QUERY SELECT true, CASE v_status
    WHEN 'action_taken' THEN 'Moderation action recorded.'
    WHEN 'no_violation' THEN 'Report closed with no policy violation.'
    ELSE 'Report escalated to a system administrator.'
  END::text;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_general_report(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_general_report(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_general_reporter_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_title text;
  v_body text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  CASE NEW.status
    WHEN 'under_review' THEN
      v_title := 'Your report is under review';
      v_body := 'A content moderator has started reviewing your report.';
    WHEN 'action_taken' THEN
      v_title := 'Your report was reviewed';
      v_body := 'The moderation team reviewed your report and recorded an action.';
    WHEN 'no_violation' THEN
      v_title := 'Your report was reviewed';
      v_body := 'The moderation team reviewed your report and found no policy violation.';
    WHEN 'escalated' THEN
      v_title := 'Your report was escalated';
      v_body := 'Your report was referred to a system administrator for further review.';
    ELSE
      RETURN NEW;
  END CASE;

  PERFORM public.create_marketplace_notification(
    NEW.reporter_id,
    'content_report_status',
    'report',
    NEW.id,
    'content-report-status:' || NEW.id::text || ':' || NEW.status,
    v_title,
    v_body
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_general_reporter_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS notify_general_reporter_status ON public.general_reports;
CREATE TRIGGER notify_general_reporter_status
  AFTER UPDATE OF status ON public.general_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_general_reporter_status();

CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access required.';
  END IF;

  RETURN jsonb_build_object(
    'total_accounts', (SELECT count(*) FROM public.profiles),
    'seller_accounts', (SELECT count(DISTINCT seller_id) FROM public.boutiques),
    'moderator_accounts', (SELECT count(*) FROM public.profiles WHERE role = 'moderator'),
    'restricted_accounts', (
      SELECT count(*) FROM public.profiles
      WHERE account_status = 'restricted'
        AND (account_restricted_until IS NULL OR account_restricted_until > now())
    ),
    'suspended_accounts', (SELECT count(*) FROM public.profiles WHERE account_status = 'suspended'),
    'active_listings', (
      SELECT count(*) FROM public.listings
      WHERE status = 'active' AND moderation_status = 'approved'
    ),
    'pending_listings', (
      SELECT count(*) FROM public.listings WHERE moderation_status = 'pending_review'
    ),
    'temporarily_hidden_listings', (
      SELECT count(*) FROM public.listings WHERE moderation_status = 'temporarily_hidden'
    ),
    'active_auctions', (
      SELECT count(*) FROM public.listings
      WHERE listing_type = 'auction' AND status = 'active' AND auction_end_at > now()
    ),
    'pending_auction_payments', (
      SELECT count(*) FROM public.orders
      WHERE status = 'pending_payment' AND payment_due_at IS NOT NULL
    ),
    'open_orders', (
      SELECT count(*) FROM public.orders
      WHERE status IN ('pending_payment', 'escrow_held', 'in_escrow', 'shipped', 'delivered', 'disputed')
    ),
    'disputed_orders', (SELECT count(*) FROM public.orders WHERE status = 'disputed'),
    'completed_sales_count', (SELECT count(*) FROM public.orders WHERE status = 'completed'),
    'completed_sales_total', (
      SELECT COALESCE(sum(amount), 0) FROM public.orders WHERE status = 'completed'
    ),
    'open_barter_offers', (
      SELECT count(*) FROM public.trade_offers
      WHERE status IN ('PENDING', 'COUNTERED', 'ACCEPTED', 'SHIPPED_BY_PARTY_A', 'SHIPPED_BY_PARTY_B')
    ),
    'completed_barter_offers', (
      SELECT count(*) FROM public.trade_offers WHERE status = 'COMPLETED'
    ),
    'open_transaction_reports', (
      SELECT count(*) FROM public.reports WHERE status IN ('pending', 'under_review')
    ),
    'open_content_reports', (
      SELECT count(*) FROM public.general_reports
      WHERE status IN ('pending_review', 'under_review', 'escalated')
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary() TO authenticated;
