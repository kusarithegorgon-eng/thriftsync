ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS kyc_status text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS kyc_id_type text,
  ADD COLUMN IF NOT EXISTS kyc_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS kyc_audit_reason text;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_kyc_status_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_kyc_status_check
  CHECK (kyc_status IN ('unverified', 'pending', 'verified', 'manual_review', 'rejected'));

CREATE TABLE IF NOT EXISTS public.seller_kyc_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  kyc_status text NOT NULL CHECK (
    kyc_status IN ('unverified', 'pending', 'verified', 'manual_review', 'rejected')
  ),
  kyc_id_type text,
  kyc_audit_reason text NOT NULL CHECK (length(kyc_audit_reason) <= 240),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS seller_kyc_audit_logs_seller_created_idx
  ON public.seller_kyc_audit_logs (seller_id, created_at DESC);

ALTER TABLE public.seller_kyc_audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read seller KYC audit logs"
  ON public.seller_kyc_audit_logs;
CREATE POLICY "Admins read seller KYC audit logs"
  ON public.seller_kyc_audit_logs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'admin'
    )
  );
REVOKE ALL ON public.seller_kyc_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.seller_kyc_audit_logs FROM service_role;
GRANT SELECT ON public.seller_kyc_audit_logs TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_profile_kyc_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_setting('app.record_seller_kyc', true) IS DISTINCT FROM 'true'
      AND (
        NEW.kyc_status IS DISTINCT FROM 'unverified'
        OR NEW.kyc_id_type IS NOT NULL
        OR NEW.kyc_verified_at IS NOT NULL
        OR NEW.kyc_audit_reason IS NOT NULL
      ) THEN
      RAISE EXCEPTION 'Seller KYC fields can only be set by the verification service.';
    END IF;
    RETURN NEW;
  END IF;
  IF (
    NEW.kyc_status IS DISTINCT FROM OLD.kyc_status
    OR NEW.kyc_id_type IS DISTINCT FROM OLD.kyc_id_type
    OR NEW.kyc_verified_at IS DISTINCT FROM OLD.kyc_verified_at
    OR NEW.kyc_audit_reason IS DISTINCT FROM OLD.kyc_audit_reason
  ) AND current_setting('app.record_seller_kyc', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Seller KYC fields can only be changed by the verification service.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_kyc_fields ON public.profiles;
DROP TRIGGER IF EXISTS guard_profile_kyc_fields_insert ON public.profiles;
CREATE TRIGGER guard_profile_kyc_fields_insert
  BEFORE INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_kyc_fields();
CREATE TRIGGER guard_profile_kyc_fields
  BEFORE UPDATE OF kyc_status, kyc_id_type, kyc_verified_at, kyc_audit_reason
  ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_kyc_fields();

CREATE OR REPLACE FUNCTION public.record_seller_kyc_status(
  p_seller_id uuid,
  p_status text,
  p_id_type text,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reason text := NULLIF(btrim(p_reason), '');
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Verification service access is required.';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('pending', 'verified', 'manual_review', 'rejected') THEN
    RAISE EXCEPTION 'Unsupported seller KYC status.';
  END IF;
  IF p_id_type IS NOT NULL AND p_id_type NOT IN (
    'PhilSys National ID', 'Driver License', 'UMID', 'Passport',
    'Postal ID', 'PRC ID', 'Other Philippine government ID'
  ) THEN
    RAISE EXCEPTION 'Unsupported Philippine identity document type.';
  END IF;
  IF v_reason IS NULL OR length(v_reason) > 240 OR v_reason NOT IN (
    'Automated identity review is in progress.',
    'Automated identity checks passed.',
    'Document is not a recognized Philippine government ID.',
    'The ID type could not be confirmed automatically and requires exception review.',
    'The ID appears to be expired.',
    'Document is blurry, glary, cropped, or could not be confirmed as a clear original image.',
    'The ID requires an exception review before verification can be completed.',
    'The name on the ID did not match the registered profile name.',
    'The automated check confidence was too low to verify this ID.',
    'Uploaded image could not be inspected. Please upload a supported image and try again.',
    'Upload a JPG, PNG, or WebP image no larger than 8 MB.',
    'Automated verification could not be completed; an exception review is required.',
    'Image deletion could not be confirmed; an exception review is required.'
  ) THEN
    RAISE EXCEPTION 'A brief non-sensitive KYC status reason is required.';
  END IF;

  PERFORM set_config('app.record_seller_kyc', 'true', true);
  UPDATE public.profiles
  SET kyc_status = p_status,
      kyc_id_type = p_id_type,
      kyc_verified_at = CASE WHEN p_status = 'verified' THEN now() ELSE NULL END,
      kyc_audit_reason = v_reason
  WHERE id = p_seller_id
    AND role IN ('buyer', 'seller')
    AND account_status = 'active'
    AND (
      (p_status = 'pending' AND kyc_status IN ('unverified', 'rejected'))
      OR (p_status <> 'pending' AND kyc_status = 'pending')
    )
    AND EXISTS (
      SELECT 1 FROM public.boutiques WHERE seller_id = p_seller_id
    );

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seller profile is not eligible for this KYC status transition.';
  END IF;

  INSERT INTO public.seller_kyc_audit_logs (
    seller_id, kyc_status, kyc_id_type, kyc_audit_reason
  )
  VALUES (p_seller_id, p_status, p_id_type, v_reason);
END;
$$;

REVOKE ALL ON FUNCTION public.record_seller_kyc_status(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_seller_kyc_status(uuid, text, text, text)
  TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'kyc-temp',
  'kyc-temp',
  false,
  8388608,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 8388608,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "Sellers upload their verification documents" ON storage.objects;
DROP POLICY IF EXISTS "Admins read verification documents" ON storage.objects;
DROP POLICY IF EXISTS "Sellers delete unlinked verification documents" ON storage.objects;
DROP POLICY IF EXISTS "kyc_temp_seller_upload_own_folder" ON storage.objects;
CREATE POLICY "kyc_temp_seller_upload_own_folder"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'kyc-temp'
    AND split_part(name, '/', 1) = auth.uid()::text
    AND split_part(name, '/', 2) ~
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$'
    AND array_length(string_to_array(name, '/'), 1) = 2
  );

DROP POLICY IF EXISTS "kyc_temp_seller_delete_own_upload" ON storage.objects;
CREATE POLICY "kyc_temp_seller_delete_own_upload"
  ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'kyc-temp'
    AND split_part(name, '/', 1) = auth.uid()::text
  );

DROP POLICY IF EXISTS "Sellers and admins read verification status"
  ON public.seller_verification_submissions;
REVOKE ALL ON public.seller_verification_submissions FROM PUBLIC, anon, authenticated;

SELECT set_config('app.record_seller_kyc', 'true', false);

WITH latest_legacy_submission AS (
  SELECT DISTINCT ON (seller_id)
    seller_id,
    status,
    document_type,
    submitted_at,
    reviewed_at
  FROM public.seller_verification_submissions
  ORDER BY seller_id, submitted_at DESC
)
UPDATE public.profiles AS profile
SET kyc_status = CASE
      WHEN legacy.status = 'approved' OR boutique.seller_identity_verified THEN 'verified'
      WHEN legacy.status IN ('pending', 'needs_review') THEN 'manual_review'
      WHEN legacy.status IN ('rejected', 'failed') THEN 'rejected'
      ELSE profile.kyc_status
    END,
    kyc_id_type = CASE legacy.document_type
      WHEN 'national_id' THEN 'PhilSys National ID'
      WHEN 'drivers_license' THEN 'Driver License'
      WHEN 'passport' THEN 'Passport'
      ELSE profile.kyc_id_type
    END,
    kyc_verified_at = CASE
      WHEN legacy.status = 'approved' OR boutique.seller_identity_verified
        THEN COALESCE(legacy.reviewed_at, profile.kyc_verified_at, now())
      ELSE profile.kyc_verified_at
    END,
    kyc_audit_reason = CASE
      WHEN legacy.status = 'approved' OR boutique.seller_identity_verified
        THEN 'Legacy identity check was previously approved.'
      WHEN legacy.status IN ('pending', 'needs_review')
        THEN 'Legacy identity check requires a fresh automated review.'
      WHEN legacy.status IN ('rejected', 'failed')
        THEN 'Legacy identity check was not approved.'
      ELSE profile.kyc_audit_reason
    END
FROM latest_legacy_submission AS legacy
LEFT JOIN LATERAL (
  SELECT bool_or(seller_identity_verified) AS seller_identity_verified
  FROM public.boutiques
  WHERE seller_id = legacy.seller_id
) AS boutique ON true
WHERE profile.id = legacy.seller_id;

SELECT set_config('app.record_seller_kyc', 'false', false);
