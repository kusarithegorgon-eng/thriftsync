ALTER TABLE public.seller_verification_submissions
  ADD COLUMN IF NOT EXISTS document_confirmed boolean NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS public.review_seller_identity_verification(uuid, text, text);
DROP FUNCTION IF EXISTS public.review_seller_identity_verification(uuid, text, text, boolean);
CREATE FUNCTION public.review_seller_identity_verification(
  p_submission_id uuid,
  p_decision text,
  p_review_note text DEFAULT NULL,
  p_document_confirmed boolean DEFAULT false
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission public.seller_verification_submissions%ROWTYPE;
  v_note text := NULLIF(left(btrim(COALESCE(p_review_note, '')), 2000), '');
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Choose approve or reject.';
  END IF;
  IF p_decision = 'approve' AND p_document_confirmed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Confirm that the document type, identity, and validity were manually checked.';
  END IF;
  IF p_decision = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Add a reason when rejecting an identity document.';
  END IF;

  SELECT * INTO v_submission
  FROM public.seller_verification_submissions
  WHERE id = p_submission_id
  FOR UPDATE;
  IF NOT FOUND OR v_submission.status <> 'pending' THEN
    RAISE EXCEPTION 'Pending seller verification submission not found.';
  END IF;
  IF p_decision = 'approve' AND (
    v_submission.document_deleted_at IS NOT NULL
    OR NOT EXISTS (
      SELECT 1 FROM storage.objects
      WHERE bucket_id = 'seller-verification' AND name = v_submission.document_path
    )
  ) THEN
    RAISE EXCEPTION 'The private identity document is unavailable and cannot be approved.';
  END IF;

  UPDATE public.seller_verification_submissions
  SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      review_note = v_note,
      document_confirmed = p_decision = 'approve' AND p_document_confirmed
  WHERE id = v_submission.id;
  PERFORM set_config('app.review_seller_identity', 'true', true);
  UPDATE public.boutiques
  SET seller_identity_verified = (p_decision = 'approve')
  WHERE id = v_submission.boutique_id;
  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    auth.uid(),
    'seller_identity_' || p_decision,
    jsonb_build_object(
      'submission_id', p_submission_id,
      'seller_id', v_submission.seller_id,
      'document_type', v_submission.document_type,
      'document_confirmed', p_decision = 'approve' AND p_document_confirmed,
      'review_note', v_note
    )
  );
  RETURN QUERY SELECT true,
    CASE WHEN p_decision = 'approve'
      THEN 'Seller identity verification approved after manual document review.'
      ELSE 'Seller identity verification rejected.' END::text;
END;
$$;
REVOKE ALL ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean)
  TO authenticated;

CREATE TABLE IF NOT EXISTS public.courier_license_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  courier_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  document_type text NOT NULL DEFAULT 'drivers_license' CHECK (document_type = 'drivers_license'),
  document_path text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  document_confirmed boolean NOT NULL DEFAULT false,
  verified_expires_on date,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  review_note text,
  document_deleted_at timestamptz,
  CHECK (
    (status = 'approved' AND document_confirmed AND verified_expires_on IS NOT NULL)
    OR (status <> 'approved' AND NOT document_confirmed AND verified_expires_on IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS courier_license_submissions_courier_submitted_idx
  ON public.courier_license_submissions(courier_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS courier_license_submissions_status_submitted_idx
  ON public.courier_license_submissions(status, submitted_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS courier_license_one_pending_submission_idx
  ON public.courier_license_submissions(courier_id) WHERE status = 'pending';

ALTER TABLE public.courier_license_submissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Couriers and admins read license submission status"
  ON public.courier_license_submissions;
CREATE POLICY "Couriers and admins read license submission status"
  ON public.courier_license_submissions FOR SELECT TO authenticated
  USING (
    courier_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin')
  );
GRANT SELECT ON public.courier_license_submissions TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.courier_license_submissions
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.has_current_courier_license(p_courier_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_courier_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles AS profile
    JOIN public.courier_license_submissions AS submission
      ON submission.courier_id = profile.id
    WHERE profile.id = p_courier_id
      AND profile.role = 'courier'
      AND profile.account_status = 'active'
      AND submission.status = 'approved'
      AND submission.document_confirmed
      AND submission.verified_expires_on >= current_date
  );
$$;
REVOKE ALL ON FUNCTION public.has_current_courier_license(uuid)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_upload_courier_license_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_path ~ ('^' || auth.uid()::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|pdf)$')
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'courier' AND account_status = 'active'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.courier_license_submissions
      WHERE courier_id = auth.uid() AND status = 'pending'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.courier_license_submissions WHERE document_path = p_path
    );
$$;
CREATE OR REPLACE FUNCTION public.can_read_courier_license_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin')
    AND EXISTS (
      SELECT 1 FROM public.courier_license_submissions
      WHERE document_path = p_path AND document_deleted_at IS NULL
    );
$$;
CREATE OR REPLACE FUNCTION public.can_delete_unlinked_courier_license_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND split_part(p_path, '/', 1) = auth.uid()::text
    AND NOT EXISTS (
      SELECT 1 FROM public.courier_license_submissions WHERE document_path = p_path
    );
$$;
REVOKE ALL ON FUNCTION public.can_upload_courier_license_document(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_courier_license_document(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_delete_unlinked_courier_license_document(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_courier_license_document(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_courier_license_document(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_delete_unlinked_courier_license_document(text) TO authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'courier-verification', 'courier-verification', false, 8388608,
  ARRAY['image/jpeg', 'image/png', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 8388608,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'application/pdf'];

DROP POLICY IF EXISTS "Couriers upload license documents" ON storage.objects;
CREATE POLICY "Couriers upload license documents" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'courier-verification'
    AND public.can_upload_courier_license_document(name)
  );
DROP POLICY IF EXISTS "Admins read courier license documents" ON storage.objects;
CREATE POLICY "Admins read courier license documents" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'courier-verification'
    AND public.can_read_courier_license_document(name)
  );
DROP POLICY IF EXISTS "Couriers delete unlinked license documents" ON storage.objects;
CREATE POLICY "Couriers delete unlinked license documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'courier-verification'
    AND public.can_delete_unlinked_courier_license_document(name)
  );
DROP POLICY IF EXISTS "Admins delete reviewed courier license documents" ON storage.objects;
CREATE POLICY "Admins delete reviewed courier license documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'courier-verification'
    AND EXISTS (
      SELECT 1
      FROM public.courier_license_submissions AS submission
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE submission.document_path = storage.objects.name
        AND submission.status <> 'pending'
        AND submission.document_deleted_at IS NULL
        AND admin_profile.role = 'admin'
    )
  );

CREATE OR REPLACE FUNCTION public.submit_courier_license_verification(p_document_path text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'courier' AND account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'An active courier account is required to submit a driver license.';
  END IF;
  IF NOT public.can_upload_courier_license_document(p_document_path)
    OR NOT EXISTS (
      SELECT 1 FROM storage.objects
      WHERE bucket_id = 'courier-verification' AND name = p_document_path
    ) THEN
    RAISE EXCEPTION 'Upload a valid private driver license document before submitting.';
  END IF;

  INSERT INTO public.courier_license_submissions (courier_id, document_type, document_path)
  VALUES (auth.uid(), 'drivers_license', p_document_path)
  RETURNING id INTO v_submission_id;
  RETURN v_submission_id;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_courier_license_verification(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_courier_license_verification(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_courier_license_verification(
  p_submission_id uuid,
  p_decision text,
  p_document_confirmed boolean DEFAULT false,
  p_verified_expires_on date DEFAULT NULL,
  p_review_note text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission public.courier_license_submissions%ROWTYPE;
  v_note text := NULLIF(left(btrim(COALESCE(p_review_note, '')), 2000), '');
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Choose approve or reject.';
  END IF;
  IF p_decision = 'approve'
    AND (p_document_confirmed IS DISTINCT FROM true
      OR p_verified_expires_on IS NULL
      OR p_verified_expires_on < current_date) THEN
    RAISE EXCEPTION 'Confirm the driver license and enter its valid expiry date.';
  END IF;
  IF p_decision = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Add a reason when rejecting a driver license.';
  END IF;

  SELECT * INTO v_submission
  FROM public.courier_license_submissions
  WHERE id = p_submission_id
  FOR UPDATE;
  IF NOT FOUND OR v_submission.status <> 'pending'
    OR v_submission.document_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Pending courier license submission not found.';
  END IF;
  IF p_decision = 'approve' AND NOT EXISTS (
    SELECT 1 FROM storage.objects
    WHERE bucket_id = 'courier-verification' AND name = v_submission.document_path
  ) THEN
    RAISE EXCEPTION 'The private driver license is unavailable and cannot be approved.';
  END IF;

  UPDATE public.courier_license_submissions
  SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
      document_confirmed = p_decision = 'approve' AND p_document_confirmed,
      verified_expires_on = CASE WHEN p_decision = 'approve' THEN p_verified_expires_on ELSE NULL END,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      review_note = v_note
  WHERE id = p_submission_id;
  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    auth.uid(),
    'courier_license_' || p_decision,
    jsonb_build_object(
      'submission_id', p_submission_id,
      'courier_id', v_submission.courier_id,
      'document_type', v_submission.document_type,
      'document_confirmed', p_decision = 'approve' AND p_document_confirmed,
      'verified_expires_on', CASE
        WHEN p_decision = 'approve' THEN p_verified_expires_on::text ELSE NULL
      END,
      'review_note', v_note
    )
  );
  RETURN QUERY SELECT true,
    CASE WHEN p_decision = 'approve'
      THEN 'Courier driver license approved through ' || p_verified_expires_on::text || '.'
      ELSE 'Courier driver license rejected.' END::text;
END;
$$;
REVOKE ALL ON FUNCTION public.review_courier_license_verification(uuid, text, boolean, date, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_courier_license_verification(uuid, text, boolean, date, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_courier_license_document_deleted(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  UPDATE public.courier_license_submissions
  SET document_deleted_at = COALESCE(document_deleted_at, now())
  WHERE id = p_submission_id AND status <> 'pending' AND document_deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an undeleted, reviewed courier license can be marked deleted.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_courier_license_document_deleted(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_courier_license_document_deleted(uuid) TO authenticated;

DROP FUNCTION IF EXISTS public.seller_list_couriers();
CREATE FUNCTION public.seller_list_couriers()
RETURNS TABLE(
  courier_id uuid,
  display_name text,
  account_role text,
  account_status text,
  is_active boolean,
  created_at timestamptz,
  license_status text,
  license_expires_on date,
  license_valid boolean
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.current_user_can_manage_boutique() THEN
    RAISE EXCEPTION 'An active account with a boutique is required.';
  END IF;
  RETURN QUERY
  SELECT sc.courier_id, p.display_name, p.role, p.account_status,
    sc.is_active, sc.created_at,
    COALESCE(latest.status, 'not_submitted'),
    current_license.verified_expires_on,
    public.has_current_courier_license(sc.courier_id)
  FROM public.seller_couriers AS sc
  JOIN public.profiles AS p ON p.id = sc.courier_id
  LEFT JOIN LATERAL (
    SELECT submission.status
    FROM public.courier_license_submissions AS submission
    WHERE submission.courier_id = sc.courier_id
    ORDER BY submission.submitted_at DESC
    LIMIT 1
  ) AS latest ON true
  LEFT JOIN LATERAL (
    SELECT submission.verified_expires_on
    FROM public.courier_license_submissions AS submission
    WHERE submission.courier_id = sc.courier_id
      AND submission.status = 'approved'
      AND submission.document_confirmed
      AND submission.verified_expires_on >= current_date
    ORDER BY submission.reviewed_at DESC, submission.submitted_at DESC
    LIMIT 1
  ) AS current_license ON true
  WHERE sc.seller_id = auth.uid()
  ORDER BY sc.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.seller_list_couriers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_list_couriers() TO authenticated;

CREATE OR REPLACE FUNCTION public.seller_link_existing_courier(p_email text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_courier_id uuid;
BEGIN
  IF NOT public.current_user_can_manage_boutique() THEN
    RAISE EXCEPTION 'An active account with a boutique is required.';
  END IF;
  IF p_email IS NULL OR length(btrim(p_email)) > 254 THEN
    RAISE EXCEPTION 'Enter the driver account email.';
  END IF;

  SELECT profile.id INTO v_courier_id
  FROM auth.users AS auth_user
  JOIN public.profiles AS profile ON profile.id = auth_user.id
  WHERE lower(auth_user.email) = lower(btrim(p_email))
    AND profile.role = 'courier'
    AND profile.account_status = 'active'
  LIMIT 1;
  IF v_courier_id IS NULL THEN
    RAISE EXCEPTION 'No active courier account was found for that email.';
  END IF;

  INSERT INTO public.seller_couriers (seller_id, courier_id, is_active)
  VALUES (auth.uid(), v_courier_id, public.has_current_courier_license(v_courier_id))
  ON CONFLICT (seller_id, courier_id)
  DO UPDATE SET is_active = EXCLUDED.is_active;
END;
$$;
REVOKE ALL ON FUNCTION public.seller_link_existing_courier(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_link_existing_courier(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.seller_set_courier_active(
  p_courier_id uuid,
  p_is_active boolean
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.current_user_can_manage_boutique() THEN
    RAISE EXCEPTION 'An active account with a boutique is required.';
  END IF;
  PERFORM 1 FROM public.seller_couriers
  WHERE seller_id = auth.uid() AND courier_id = p_courier_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This driver is not linked to your account.';
  END IF;
  IF p_is_active AND NOT public.has_current_courier_license(p_courier_id) THEN
    RAISE EXCEPTION 'This driver needs an administrator-approved, unexpired driver license before activation.';
  END IF;
  IF NOT p_is_active AND EXISTS (
    SELECT 1
    FROM public.delivery_jobs AS job
    JOIN public.orders AS orders ON orders.id = job.order_id
    JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
    WHERE boutique.seller_id = auth.uid()
      AND job.courier_id = p_courier_id
      AND job.status IN ('assigned', 'accepted', 'picked_up', 'in_transit')
  ) THEN
    RAISE EXCEPTION 'This driver has an active delivery. Reassign or complete it before pausing the account.';
  END IF;
  UPDATE public.seller_couriers
  SET is_active = p_is_active
  WHERE seller_id = auth.uid() AND courier_id = p_courier_id;
END;
$$;
REVOKE ALL ON FUNCTION public.seller_set_courier_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_set_courier_active(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_delivery_job(p_delivery_job_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.delivery_jobs AS job
    JOIN public.orders AS orders ON orders.id = job.order_id
    LEFT JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
    WHERE job.id = p_delivery_job_id
      AND (
        (
          job.courier_id = auth.uid()
          AND public.has_current_courier_license(job.courier_id)
          AND EXISTS (
            SELECT 1 FROM public.seller_couriers AS link
            WHERE link.seller_id = boutique.seller_id
              AND link.courier_id = job.courier_id
              AND link.is_active
          )
        )
        OR orders.buyer_id = auth.uid()
        OR boutique.seller_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.profiles
          WHERE id = auth.uid() AND role = 'admin'
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_assigned_delivery_courier(p_order_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.delivery_jobs AS job
    JOIN public.orders AS orders ON orders.id = job.order_id
    JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
    JOIN public.profiles AS profile ON profile.id = job.courier_id
    JOIN public.seller_couriers AS link
      ON link.seller_id = boutique.seller_id
      AND link.courier_id = job.courier_id
      AND link.is_active
    WHERE job.order_id = p_order_id
      AND job.courier_id = auth.uid()
      AND profile.role = 'courier'
      AND profile.account_status = 'active'
      AND public.has_current_courier_license(job.courier_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_delivery_chat_message(
  p_delivery_job_id uuid,
  p_sender_id uuid
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.delivery_jobs AS job
    JOIN public.orders AS orders ON orders.id = job.order_id
    JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
    WHERE job.id = p_delivery_job_id
      AND job.status IN ('accepted', 'picked_up', 'in_transit', 'delivered')
      AND p_sender_id IN (orders.buyer_id, job.courier_id)
      AND (
        auth.uid() = orders.buyer_id
        OR (
          auth.uid() = job.courier_id
          AND public.has_current_courier_license(job.courier_id)
          AND EXISTS (
            SELECT 1 FROM public.profiles AS profile
            WHERE profile.id = auth.uid()
              AND profile.role = 'courier'
              AND profile.account_status = 'active'
          )
          AND EXISTS (
            SELECT 1 FROM public.seller_couriers AS link
            WHERE link.seller_id = boutique.seller_id
              AND link.courier_id = auth.uid()
              AND link.is_active
          )
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.can_send_delivery_chat_message(
  p_delivery_job_id uuid,
  p_sender_id uuid
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_sender_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.delivery_jobs AS job
      JOIN public.orders AS orders ON orders.id = job.order_id
      JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
      WHERE job.id = p_delivery_job_id
        AND job.status IN ('accepted', 'picked_up', 'in_transit')
        AND (
          auth.uid() = orders.buyer_id
          OR (
            auth.uid() = job.courier_id
            AND public.has_current_courier_license(job.courier_id)
            AND EXISTS (
              SELECT 1 FROM public.profiles AS profile
              WHERE profile.id = auth.uid()
                AND profile.role = 'courier'
                AND profile.account_status = 'active'
            )
            AND EXISTS (
              SELECT 1 FROM public.seller_couriers AS link
              WHERE link.seller_id = boutique.seller_id
                AND link.courier_id = auth.uid()
                AND link.is_active
            )
          )
        )
    );
$$;

REVOKE ALL ON FUNCTION public.can_access_delivery_job(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_assigned_delivery_courier(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_access_delivery_chat_message(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_send_delivery_chat_message(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_delivery_job(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_assigned_delivery_courier(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_delivery_chat_message(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_send_delivery_chat_message(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_courier_license_for_delivery_job()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.courier_id IS NOT NULL
      AND NOT public.has_current_courier_license(NEW.courier_id) THEN
      RAISE EXCEPTION 'An administrator-approved, unexpired driver license is required for delivery assignments.';
    END IF;
  ELSE
    IF NEW.courier_id IS DISTINCT FROM OLD.courier_id
      AND NEW.courier_id IS NOT NULL
      AND NOT public.has_current_courier_license(NEW.courier_id) THEN
      RAISE EXCEPTION 'An administrator-approved, unexpired driver license is required for delivery assignments.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status
      AND NEW.status <> 'cancelled'
      AND NEW.courier_id IS NOT NULL
      AND NOT public.has_current_courier_license(NEW.courier_id) THEN
      RAISE EXCEPTION 'An administrator-approved, unexpired driver license is required to update a delivery.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_courier_license_for_delivery_job ON public.delivery_jobs;
DROP TRIGGER IF EXISTS enforce_courier_license_for_delivery_job_insert ON public.delivery_jobs;
CREATE TRIGGER enforce_courier_license_for_delivery_job_insert
  BEFORE INSERT ON public.delivery_jobs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_courier_license_for_delivery_job();
CREATE TRIGGER enforce_courier_license_for_delivery_job
  BEFORE UPDATE OF courier_id, status ON public.delivery_jobs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_courier_license_for_delivery_job();

CREATE OR REPLACE FUNCTION public.enforce_courier_license_for_delivery_event()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
    AND NEW.actor_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'courier'
    )
    AND NOT public.has_current_courier_license(auth.uid()) THEN
    RAISE EXCEPTION 'Your driver license must be approved and unexpired to update a delivery.';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS enforce_courier_license_for_delivery_event ON public.delivery_job_events;
CREATE TRIGGER enforce_courier_license_for_delivery_event
  BEFORE INSERT ON public.delivery_job_events
  FOR EACH ROW EXECUTE FUNCTION public.enforce_courier_license_for_delivery_event();