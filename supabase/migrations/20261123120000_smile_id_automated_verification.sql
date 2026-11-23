ALTER TABLE public.seller_verification_submissions
  ALTER COLUMN document_path DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS verified_expires_on date,
  ADD COLUMN IF NOT EXISTS verification_method text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS provider_job_id text,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_reason text,
  ADD COLUMN IF NOT EXISTS name_match boolean,
  ADD COLUMN IF NOT EXISTS verified_id_type text,
  ADD COLUMN IF NOT EXISTS verified_country text,
  ADD COLUMN IF NOT EXISTS exception_document_path text,
  ADD COLUMN IF NOT EXISTS exception_selfie_path text,
  ADD COLUMN IF NOT EXISTS exception_back_path text;

ALTER TABLE public.courier_license_submissions
  ALTER COLUMN document_path DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS verification_method text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS provider_job_id text,
  ADD COLUMN IF NOT EXISTS provider_status text,
  ADD COLUMN IF NOT EXISTS provider_reason text,
  ADD COLUMN IF NOT EXISTS name_match boolean,
  ADD COLUMN IF NOT EXISTS verified_id_type text,
  ADD COLUMN IF NOT EXISTS verified_country text,
  ADD COLUMN IF NOT EXISTS exception_document_path text,
  ADD COLUMN IF NOT EXISTS exception_selfie_path text,
  ADD COLUMN IF NOT EXISTS exception_back_path text;

ALTER TABLE public.seller_verification_submissions
  DROP CONSTRAINT IF EXISTS seller_verification_submissions_status_check,
  DROP CONSTRAINT IF EXISTS seller_verification_method_check,
  DROP CONSTRAINT IF EXISTS seller_verification_provider_status_check;
ALTER TABLE public.seller_verification_submissions
  ADD CONSTRAINT seller_verification_submissions_status_check
    CHECK (status IN ('pending', 'needs_review', 'failed', 'approved', 'rejected')),
  ADD CONSTRAINT seller_verification_method_check
    CHECK (verification_method IN ('manual', 'smile_id')),
  ADD CONSTRAINT seller_verification_provider_status_check
    CHECK (provider_status IS NULL OR provider_status IN ('clear', 'attention', 'block', 'error')),
  ADD CONSTRAINT seller_verification_source_document_check
    CHECK (document_path IS NOT NULL OR verification_method = 'smile_id');

ALTER TABLE public.courier_license_submissions
  DROP CONSTRAINT IF EXISTS courier_license_submissions_status_check,
  DROP CONSTRAINT IF EXISTS courier_license_method_check,
  DROP CONSTRAINT IF EXISTS courier_license_provider_status_check;
ALTER TABLE public.courier_license_submissions
  ADD CONSTRAINT courier_license_submissions_status_check
    CHECK (status IN ('pending', 'needs_review', 'failed', 'approved', 'rejected')),
  ADD CONSTRAINT courier_license_method_check
    CHECK (verification_method IN ('manual', 'smile_id')),
  ADD CONSTRAINT courier_license_provider_status_check
    CHECK (provider_status IS NULL OR provider_status IN ('clear', 'attention', 'block', 'error')),
  ADD CONSTRAINT courier_license_source_document_check
    CHECK (document_path IS NOT NULL OR verification_method = 'smile_id');

CREATE INDEX IF NOT EXISTS seller_verification_provider_review_idx
  ON public.seller_verification_submissions(status, submitted_at DESC)
  WHERE verification_method = 'smile_id';
CREATE INDEX IF NOT EXISTS courier_license_provider_review_idx
  ON public.courier_license_submissions(status, submitted_at DESC)
  WHERE verification_method = 'smile_id';

CREATE OR REPLACE FUNCTION public.can_upload_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_path ~ (
      '^' || auth.uid()::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|pdf)$'
    )
    AND EXISTS (
      SELECT 1 FROM public.boutiques
      WHERE seller_id = auth.uid() AND NOT seller_identity_verified
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE seller_id = auth.uid() AND status IN ('pending', 'needs_review')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.seller_verification_submissions WHERE document_path = p_path
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND account_status = 'active'
    );
$$;
REVOKE ALL ON FUNCTION public.can_upload_seller_verification_document(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_seller_verification_document(text) TO authenticated;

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
      WHERE courier_id = auth.uid() AND status IN ('pending', 'needs_review')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.courier_license_submissions WHERE document_path = p_path
    );
$$;
REVOKE ALL ON FUNCTION public.can_upload_courier_license_document(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_courier_license_document(text) TO authenticated;

CREATE TABLE IF NOT EXISTS public.identity_document_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  submission_id uuid NOT NULL,
  submission_type text NOT NULL CHECK (submission_type IN ('seller', 'courier')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 1000),
  asset_paths text[] NOT NULL CHECK (cardinality(asset_paths) > 0),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > granted_at AND expires_at <= granted_at + interval '5 minutes')
);
CREATE INDEX IF NOT EXISTS identity_document_access_audit_lookup_idx
  ON public.identity_document_access_audit(admin_id, expires_at DESC);
ALTER TABLE public.identity_document_access_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read their identity document access audit"
  ON public.identity_document_access_audit;
CREATE POLICY "Admins read their identity document access audit"
  ON public.identity_document_access_audit FOR SELECT TO authenticated
  USING (
    admin_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin')
  );
REVOKE ALL ON public.identity_document_access_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.identity_document_access_audit TO authenticated;

CREATE OR REPLACE FUNCTION public.can_read_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.identity_document_access_audit AS audit
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE audit.admin_id = auth.uid()
        AND audit.submission_type = 'seller'
        AND p_path = ANY(audit.asset_paths)
        AND audit.expires_at > now()
        AND admin_profile.role = 'admin'
    )
    AND EXISTS (
      SELECT 1 FROM public.seller_verification_submissions AS submission
      WHERE submission.document_deleted_at IS NULL
        AND (submission.document_path = p_path
        OR submission.exception_document_path = p_path
        OR submission.exception_selfie_path = p_path
        OR submission.exception_back_path = p_path)
    );
$$;

CREATE OR REPLACE FUNCTION public.can_read_courier_license_document(p_path text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.identity_document_access_audit AS audit
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE audit.admin_id = auth.uid()
        AND audit.submission_type = 'courier'
        AND p_path = ANY(audit.asset_paths)
        AND audit.expires_at > now()
        AND admin_profile.role = 'admin'
    )
    AND EXISTS (
      SELECT 1 FROM public.courier_license_submissions AS submission
      WHERE submission.document_deleted_at IS NULL
        AND (submission.document_path = p_path
        OR submission.exception_document_path = p_path
        OR submission.exception_selfie_path = p_path
        OR submission.exception_back_path = p_path)
    );
$$;
REVOKE ALL ON FUNCTION public.can_read_seller_verification_document(text)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_courier_license_document(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_seller_verification_document(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_courier_license_document(text) TO authenticated;

DROP POLICY IF EXISTS "Admins delete reviewed verification documents" ON storage.objects;
CREATE POLICY "Admins delete reviewed verification documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'seller-verification'
    AND EXISTS (
      SELECT 1
      FROM public.seller_verification_submissions AS submission
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE storage.objects.name IN (
        submission.document_path,
        submission.exception_document_path,
        submission.exception_selfie_path,
        submission.exception_back_path
      )
        AND submission.status IN ('approved', 'rejected', 'failed')
        AND submission.document_deleted_at IS NULL
        AND admin_profile.role = 'admin'
    )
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
      WHERE storage.objects.name IN (
        submission.document_path,
        submission.exception_document_path,
        submission.exception_selfie_path,
        submission.exception_back_path
      )
        AND submission.status IN ('approved', 'rejected', 'failed')
        AND submission.document_deleted_at IS NULL
        AND admin_profile.role = 'admin'
    )
  );

CREATE OR REPLACE FUNCTION public.start_smile_id_verification(
  p_role text,
  p_boutique_id uuid,
  p_document_type text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission_id uuid;
  v_account_status text;
  v_role text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to start identity verification.';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('seller', 'courier') THEN
    RAISE EXCEPTION 'Choose seller or courier verification.';
  END IF;
  IF p_document_type IS NULL OR p_document_type NOT IN ('national_id', 'passport', 'drivers_license')
    OR (p_role = 'courier' AND p_document_type <> 'drivers_license') THEN
    RAISE EXCEPTION 'Choose a supported identity document type.';
  END IF;

  SELECT profile.role, profile.account_status
  INTO v_role, v_account_status
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid()
  FOR UPDATE;
  IF NOT FOUND OR v_role <> p_role OR v_account_status <> 'active' THEN
    RAISE EXCEPTION 'An active account with the selected role is required.';
  END IF;

  IF p_role = 'seller' THEN
    IF p_boutique_id IS NULL THEN
      RAISE EXCEPTION 'Choose the boutique for seller verification.';
    END IF;
    PERFORM 1 FROM public.boutiques
    WHERE id = p_boutique_id AND seller_id = auth.uid()
      AND NOT seller_identity_verified
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Only the owner of an unverified boutique can start verification.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE boutique_id = p_boutique_id AND status IN ('pending', 'needs_review')
    ) THEN
      RAISE EXCEPTION 'A seller verification submission is already pending.';
    END IF;

    INSERT INTO public.seller_verification_submissions (
      boutique_id, seller_id, document_type, document_path, verification_method
    ) VALUES (
      p_boutique_id, auth.uid(), p_document_type, NULL, 'smile_id'
    ) RETURNING id INTO v_submission_id;
  ELSE
    IF p_boutique_id IS NOT NULL THEN
      RAISE EXCEPTION 'Courier verification does not use a boutique.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.courier_license_submissions
      WHERE courier_id = auth.uid() AND status IN ('pending', 'needs_review')
    ) THEN
      RAISE EXCEPTION 'A courier license submission is already pending.';
    END IF;

    INSERT INTO public.courier_license_submissions (
      courier_id, document_type, document_path, verification_method
    ) VALUES (
      auth.uid(), 'drivers_license', NULL, 'smile_id'
    ) RETURNING id INTO v_submission_id;
  END IF;
  RETURN v_submission_id;
END;
$$;
REVOKE ALL ON FUNCTION public.start_smile_id_verification(text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_smile_id_verification(text, uuid, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_smile_id_verification(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to cancel identity verification.';
  END IF;

  UPDATE public.seller_verification_submissions
  SET status = 'failed',
      provider_reason = 'client_cancelled'
  WHERE id = p_submission_id
    AND seller_id = auth.uid()
    AND verification_method = 'smile_id'
    AND status = 'pending';
  IF FOUND THEN RETURN; END IF;

  UPDATE public.courier_license_submissions
  SET status = 'failed',
      provider_reason = 'client_cancelled'
  WHERE id = p_submission_id
    AND courier_id = auth.uid()
    AND verification_method = 'smile_id'
    AND status = 'pending';
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_smile_id_verification(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_smile_id_verification(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.fail_smile_id_verification(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role access is required.';
  END IF;
  UPDATE public.seller_verification_submissions
  SET status = 'failed', provider_reason = 'token_issuance_failed'
  WHERE id = p_submission_id AND verification_method = 'smile_id' AND status = 'pending';
  IF FOUND THEN RETURN; END IF;
  UPDATE public.courier_license_submissions
  SET status = 'failed', provider_reason = 'token_issuance_failed'
  WHERE id = p_submission_id AND verification_method = 'smile_id' AND status = 'pending';
END;
$$;
REVOKE ALL ON FUNCTION public.fail_smile_id_verification(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_smile_id_verification(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_smile_id_verification(
  p_submission_id uuid,
  p_provider_job_id text,
  p_provider_status text,
  p_provider_reason text,
  p_name_match boolean,
  p_verified_id_type text,
  p_verified_country text,
  p_verified_expires_on date,
  p_exception_document_path text,
  p_exception_selfie_path text,
  p_exception_back_path text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seller public.seller_verification_submissions%ROWTYPE;
  v_courier public.courier_license_submissions%ROWTYPE;
  v_approved boolean;
  v_new_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role access is required.';
  END IF;
  IF p_provider_status IS NULL
    OR p_provider_status NOT IN ('clear', 'attention', 'block', 'error') THEN
    RAISE EXCEPTION 'Unsupported provider result status.';
  END IF;
  IF p_provider_job_id IS NOT NULL AND (
    length(p_provider_job_id) > 200 OR p_provider_job_id !~ '^[A-Za-z0-9._:-]+$'
  ) THEN
    RAISE EXCEPTION 'Invalid provider job identifier.';
  END IF;
  IF p_provider_reason IS NOT NULL AND (
    length(p_provider_reason) > 200 OR p_provider_reason !~ '^[A-Za-z0-9._:-]+$'
  ) THEN
    RAISE EXCEPTION 'Invalid provider reason code.';
  END IF;

  SELECT * INTO v_seller
  FROM public.seller_verification_submissions
  WHERE id = p_submission_id AND verification_method = 'smile_id'
  FOR UPDATE;
  IF FOUND THEN
    IF v_seller.status <> 'pending'
      AND NOT (v_seller.status = 'failed' AND v_seller.provider_reason = 'client_cancelled') THEN
      RETURN;
    END IF;
    v_approved := p_provider_status = 'clear'
      AND p_name_match IS TRUE
      AND upper(COALESCE(p_verified_country, '')) = 'PH'
      AND CASE v_seller.document_type
        WHEN 'national_id' THEN upper(COALESCE(p_verified_id_type, '')) = 'IDENTITY_CARD'
        WHEN 'passport' THEN upper(COALESCE(p_verified_id_type, '')) = 'PASSPORT'
        WHEN 'drivers_license' THEN upper(COALESCE(p_verified_id_type, '')) = 'DRIVERS_LICENSE'
          AND p_verified_expires_on IS NOT NULL
          AND p_verified_expires_on >= current_date
        ELSE false
      END;
    v_new_status := CASE
      WHEN v_approved THEN 'approved'
      WHEN p_provider_status = 'error' THEN 'failed'
      ELSE 'needs_review'
    END;
    IF v_new_status = 'needs_review' AND (
      (p_exception_document_path IS NOT NULL AND p_exception_document_path NOT LIKE p_submission_id::text || '/%')
      OR (p_exception_selfie_path IS NOT NULL AND p_exception_selfie_path NOT LIKE p_submission_id::text || '/%')
      OR (p_exception_back_path IS NOT NULL AND p_exception_back_path NOT LIKE p_submission_id::text || '/%')
    ) THEN
      RAISE EXCEPTION 'Invalid exception document path.';
    END IF;
    UPDATE public.seller_verification_submissions
    SET status = v_new_status,
        provider_job_id = p_provider_job_id,
        provider_status = p_provider_status,
        provider_reason = p_provider_reason,
        name_match = p_name_match,
        verified_id_type = p_verified_id_type,
        verified_country = p_verified_country,
        document_confirmed = v_approved,
        verified_expires_on = CASE
          WHEN v_approved AND v_seller.document_type = 'drivers_license'
            THEN p_verified_expires_on
          ELSE NULL
        END,
        exception_document_path = CASE WHEN v_approved THEN NULL ELSE p_exception_document_path END,
        exception_selfie_path = CASE WHEN v_approved THEN NULL ELSE p_exception_selfie_path END,
        exception_back_path = CASE WHEN v_approved THEN NULL ELSE p_exception_back_path END,
        reviewed_at = CASE WHEN v_new_status = 'approved' THEN now() ELSE NULL END,
        reviewed_by = NULL
    WHERE id = p_submission_id;
    IF v_approved THEN
      PERFORM set_config('app.review_seller_identity', 'true', true);
      UPDATE public.boutiques SET seller_identity_verified = true
      WHERE id = v_seller.boutique_id;
    END IF;
    RETURN;
  END IF;

  SELECT * INTO v_courier
  FROM public.courier_license_submissions
  WHERE id = p_submission_id AND verification_method = 'smile_id'
  FOR UPDATE;
  IF NOT FOUND OR (
    v_courier.status <> 'pending'
    AND NOT (v_courier.status = 'failed' AND v_courier.provider_reason = 'client_cancelled')
  ) THEN RETURN; END IF;

  v_approved := p_provider_status = 'clear'
    AND p_name_match IS TRUE
    AND upper(COALESCE(p_verified_country, '')) = 'PH'
    AND upper(COALESCE(p_verified_id_type, '')) = 'DRIVERS_LICENSE'
    AND p_verified_expires_on IS NOT NULL
    AND p_verified_expires_on >= current_date;
  v_new_status := CASE
    WHEN v_approved THEN 'approved'
    WHEN p_provider_status = 'error' THEN 'failed'
    ELSE 'needs_review'
  END;
  IF v_new_status = 'needs_review' AND (
    (p_exception_document_path IS NOT NULL AND p_exception_document_path NOT LIKE p_submission_id::text || '/%')
    OR (p_exception_selfie_path IS NOT NULL AND p_exception_selfie_path NOT LIKE p_submission_id::text || '/%')
    OR (p_exception_back_path IS NOT NULL AND p_exception_back_path NOT LIKE p_submission_id::text || '/%')
  ) THEN
    RAISE EXCEPTION 'Invalid exception document path.';
  END IF;
  UPDATE public.courier_license_submissions
  SET status = v_new_status,
      provider_job_id = p_provider_job_id,
      provider_status = p_provider_status,
      provider_reason = p_provider_reason,
      name_match = p_name_match,
      verified_id_type = p_verified_id_type,
      verified_country = p_verified_country,
      document_confirmed = v_approved,
      verified_expires_on = CASE WHEN v_approved THEN p_verified_expires_on ELSE NULL END,
      exception_document_path = CASE WHEN v_approved THEN NULL ELSE p_exception_document_path END,
      exception_selfie_path = CASE WHEN v_approved THEN NULL ELSE p_exception_selfie_path END,
      exception_back_path = CASE WHEN v_approved THEN NULL ELSE p_exception_back_path END,
      reviewed_at = CASE WHEN v_new_status = 'approved' THEN now() ELSE NULL END,
      reviewed_by = NULL
  WHERE id = p_submission_id;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_smile_id_verification(
  uuid, text, text, text, boolean, text, text, date, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_smile_id_verification(
  uuid, text, text, text, boolean, text, text, date, text, text, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.grant_identity_document_access(
  p_submission_id uuid,
  p_submission_type text,
  p_reason text
)
RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_paths text[];
  v_expiry timestamptz := now() + interval '5 minutes';
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_submission_type IS NULL OR p_submission_type NOT IN ('seller', 'courier') THEN
    RAISE EXCEPTION 'Submission type must be seller or courier.';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION 'Provide an access reason between 5 and 1000 characters.';
  END IF;

  IF p_submission_type = 'seller' THEN
    SELECT array_agg(DISTINCT path)
    INTO v_paths
    FROM public.seller_verification_submissions AS submission
    CROSS JOIN LATERAL unnest(ARRAY[
      submission.document_path,
      submission.exception_document_path,
      submission.exception_selfie_path,
      submission.exception_back_path
    ]) AS assets(path)
    JOIN storage.objects AS object ON object.bucket_id = 'seller-verification'
      AND object.name = assets.path
    WHERE submission.id = p_submission_id
      AND submission.document_deleted_at IS NULL
      AND submission.status IN ('pending', 'needs_review', 'failed', 'approved', 'rejected');
  ELSE
    SELECT array_agg(DISTINCT path)
    INTO v_paths
    FROM public.courier_license_submissions AS submission
    CROSS JOIN LATERAL unnest(ARRAY[
      submission.document_path,
      submission.exception_document_path,
      submission.exception_selfie_path,
      submission.exception_back_path
    ]) AS assets(path)
    JOIN storage.objects AS object ON object.bucket_id = 'courier-verification'
      AND object.name = assets.path
    WHERE submission.id = p_submission_id
      AND submission.document_deleted_at IS NULL
      AND submission.status IN ('pending', 'needs_review', 'failed', 'approved', 'rejected');
  END IF;

  IF COALESCE(cardinality(v_paths), 0) = 0 THEN
    RAISE EXCEPTION 'No available documents exist for this submission.';
  END IF;
  INSERT INTO public.identity_document_access_audit (
    admin_id, submission_id, submission_type, reason, asset_paths, expires_at
  ) VALUES (
    auth.uid(), p_submission_id, p_submission_type, btrim(p_reason), v_paths, v_expiry
  );
  RETURN v_paths;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_identity_document_access(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_identity_document_access(uuid, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_seller_verification_document_deleted(p_submission_id uuid)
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
  UPDATE public.seller_verification_submissions
  SET document_deleted_at = COALESCE(document_deleted_at, now())
  WHERE id = p_submission_id
    AND status IN ('approved', 'rejected', 'failed')
    AND document_deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an undeleted, finalized identity submission can be marked deleted.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_seller_verification_document_deleted(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_seller_verification_document_deleted(uuid)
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
  WHERE id = p_submission_id
    AND status IN ('approved', 'rejected', 'failed')
    AND document_deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an undeleted, finalized courier submission can be marked deleted.';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_courier_license_document_deleted(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_courier_license_document_deleted(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.review_seller_identity_verification(
  p_submission_id uuid,
  p_decision text,
  p_review_note text,
  p_document_confirmed boolean,
  p_verified_expires_on date
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql SECURITY DEFINER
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
    AND verification_method = 'manual'
    AND status = 'pending'
  FOR UPDATE;
  IF NOT FOUND OR v_submission.document_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Pending manual seller verification submission not found.';
  END IF;
  IF p_decision = 'approve' AND v_submission.document_type = 'drivers_license'
    AND (p_verified_expires_on IS NULL OR p_verified_expires_on < current_date) THEN
    RAISE EXCEPTION 'Enter a driver license expiration date that has not passed.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects
    WHERE bucket_id = 'seller-verification' AND name = v_submission.document_path
  ) THEN
    RAISE EXCEPTION 'The private identity document is unavailable.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.identity_document_access_audit AS audit
    WHERE audit.admin_id = auth.uid()
      AND audit.submission_id = p_submission_id
      AND audit.submission_type = 'seller'
      AND v_submission.document_path = ANY(audit.asset_paths)
  ) THEN
    RAISE EXCEPTION 'Log an access reason and view the identity document before reviewing it.';
  END IF;

  UPDATE public.seller_verification_submissions
  SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      review_note = v_note,
      document_confirmed = p_decision = 'approve' AND p_document_confirmed,
      verified_expires_on = CASE
        WHEN p_decision = 'approve' AND v_submission.document_type = 'drivers_license'
          THEN p_verified_expires_on
        ELSE NULL
      END
  WHERE id = p_submission_id;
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
      'verified_expires_on', CASE
        WHEN p_decision = 'approve' THEN p_verified_expires_on::text ELSE NULL
      END,
      'review_note', v_note
    )
  );
  RETURN QUERY SELECT true,
    CASE WHEN p_decision = 'approve'
      THEN 'Seller identity verification approved after manual document review.'
      ELSE 'Seller identity verification rejected.' END::text;
END;
$$;
REVOKE ALL ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean, date)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.review_seller_identity_verification(
  p_submission_id uuid,
  p_decision text,
  p_review_note text DEFAULT NULL,
  p_document_confirmed boolean DEFAULT false
)
RETURNS TABLE(success boolean, message text)
LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM public.review_seller_identity_verification(
    p_submission_id, p_decision, p_review_note, p_document_confirmed, NULL
  );
$$;
REVOKE ALL ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_seller_identity_verification(uuid, text, text, boolean)
  TO authenticated;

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
  IF p_decision = 'approve' AND (
    p_document_confirmed IS DISTINCT FROM true
    OR p_verified_expires_on IS NULL
    OR p_verified_expires_on < current_date
  ) THEN
    RAISE EXCEPTION 'Confirm the driver license and enter an expiry date that has not passed.';
  END IF;
  IF p_decision = 'reject' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Add a reason when rejecting a driver license.';
  END IF;

  SELECT * INTO v_submission
  FROM public.courier_license_submissions
  WHERE id = p_submission_id
    AND verification_method = 'manual'
    AND status = 'pending'
  FOR UPDATE;
  IF NOT FOUND OR v_submission.document_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Pending manual courier license submission not found.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects
    WHERE bucket_id = 'courier-verification' AND name = v_submission.document_path
  ) THEN
    RAISE EXCEPTION 'The private driver license is unavailable.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.identity_document_access_audit AS audit
    WHERE audit.admin_id = auth.uid()
      AND audit.submission_id = p_submission_id
      AND audit.submission_type = 'courier'
      AND v_submission.document_path = ANY(audit.asset_paths)
  ) THEN
    RAISE EXCEPTION 'Log an access reason and view the driver license before reviewing it.';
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

CREATE OR REPLACE FUNCTION public.review_smile_id_exception(
  p_submission_id uuid,
  p_submission_type text,
  p_decision text,
  p_reason text,
  p_document_confirmed boolean DEFAULT false,
  p_verified_expires_on date DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seller public.seller_verification_submissions%ROWTYPE;
  v_courier public.courier_license_submissions%ROWTYPE;
  v_note text := NULLIF(left(btrim(COALESCE(p_reason, '')), 1000), '');
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject')
    OR v_note IS NULL OR length(v_note) < 5 THEN
    RAISE EXCEPTION 'Choose approve or reject and provide a review reason.';
  END IF;
  IF p_decision = 'approve' AND p_document_confirmed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Confirm that the document and identity were manually checked.';
  END IF;

  IF p_submission_type = 'seller' THEN
    SELECT * INTO v_seller FROM public.seller_verification_submissions
    WHERE id = p_submission_id AND verification_method = 'smile_id' AND status = 'needs_review'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reviewable seller submission not found.'; END IF;
    IF p_decision = 'approve' AND v_seller.document_type = 'drivers_license'
      AND (p_verified_expires_on IS NULL       OR p_verified_expires_on < current_date) THEN
      RAISE EXCEPTION 'Enter a driver license expiration date that has not passed.';
    END IF;
    IF (
      v_seller.exception_document_path IS NOT NULL
      OR v_seller.exception_selfie_path IS NOT NULL
      OR v_seller.exception_back_path IS NOT NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM public.identity_document_access_audit AS audit
      WHERE audit.admin_id = auth.uid()
        AND audit.submission_id = p_submission_id
        AND audit.submission_type = 'seller'
        AND audit.asset_paths && ARRAY[
          v_seller.exception_document_path,
          v_seller.exception_selfie_path,
          v_seller.exception_back_path
        ]::text[]
    ) THEN
      RAISE EXCEPTION 'Log an access reason and view available exception images before reviewing this case.';
    END IF;
    UPDATE public.seller_verification_submissions
    SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
        document_confirmed = p_decision = 'approve' AND p_document_confirmed,
        verified_expires_on = CASE
          WHEN p_decision = 'approve' AND v_seller.document_type = 'drivers_license'
            THEN p_verified_expires_on
          ELSE NULL
        END,
        reviewed_at = now(), reviewed_by = auth.uid(), review_note = v_note
    WHERE id = p_submission_id;
    PERFORM set_config('app.review_seller_identity', 'true', true);
    UPDATE public.boutiques SET seller_identity_verified = (p_decision = 'approve')
    WHERE id = v_seller.boutique_id;
  ELSIF p_submission_type = 'courier' THEN
    SELECT * INTO v_courier FROM public.courier_license_submissions
    WHERE id = p_submission_id AND verification_method = 'smile_id' AND status = 'needs_review'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reviewable courier submission not found.'; END IF;
    IF p_decision = 'approve' AND (
      p_verified_expires_on IS NULL OR p_verified_expires_on < current_date
    ) THEN
      RAISE EXCEPTION 'Enter a driver license expiration date that has not passed.';
    END IF;
    IF (
      v_courier.exception_document_path IS NOT NULL
      OR v_courier.exception_selfie_path IS NOT NULL
      OR v_courier.exception_back_path IS NOT NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM public.identity_document_access_audit AS audit
      WHERE audit.admin_id = auth.uid()
        AND audit.submission_id = p_submission_id
        AND audit.submission_type = 'courier'
        AND audit.asset_paths && ARRAY[
          v_courier.exception_document_path,
          v_courier.exception_selfie_path,
          v_courier.exception_back_path
        ]::text[]
    ) THEN
      RAISE EXCEPTION 'Log an access reason and view available exception images before reviewing this case.';
    END IF;
    UPDATE public.courier_license_submissions
    SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
        document_confirmed = p_decision = 'approve' AND p_document_confirmed,
        verified_expires_on = CASE WHEN p_decision = 'approve' THEN p_verified_expires_on ELSE NULL END,
        reviewed_at = now(), reviewed_by = auth.uid(), review_note = v_note
    WHERE id = p_submission_id;
  ELSE
    RAISE EXCEPTION 'Submission type must be seller or courier.';
  END IF;

  INSERT INTO public.admin_audit_logs(actor_id, action, details)
  VALUES (
    auth.uid(),
    'smile_id_exception_' || p_submission_type || '_' || p_decision,
    jsonb_build_object('submission_id', p_submission_id, 'reason', v_note)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.review_smile_id_exception(uuid, text, text, text, boolean, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_smile_id_exception(uuid, text, text, text, boolean, date)
  TO authenticated;
