ALTER TABLE public.boutiques
  ADD COLUMN IF NOT EXISTS seller_identity_verified boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.seller_verification_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id uuid NOT NULL REFERENCES public.boutiques(id) ON DELETE CASCADE,
  seller_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  document_type text NOT NULL CHECK (document_type IN ('national_id', 'passport', 'drivers_license')),
  document_path text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  review_note text,
  document_deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS seller_verification_status_submitted_idx
  ON public.seller_verification_submissions (status, submitted_at DESC);

ALTER TABLE public.seller_verification_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Sellers and admins read verification status"
  ON public.seller_verification_submissions;
CREATE POLICY "Sellers and admins read verification status"
  ON public.seller_verification_submissions
  FOR SELECT TO authenticated
  USING (
    seller_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'admin'
    )
  );

GRANT SELECT ON public.seller_verification_submissions TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.seller_verification_submissions
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_upload_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_path ~ (
      '^' || auth.uid()::text
      || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|pdf)$'
    )
    AND EXISTS (
      SELECT 1 FROM public.boutiques
      WHERE seller_id = auth.uid()
        AND NOT seller_identity_verified
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE seller_id = auth.uid() AND status = 'pending'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE document_path = p_path
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND account_status = 'active'
    );
$$;

CREATE OR REPLACE FUNCTION public.can_read_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role = 'admin'
    )
    AND EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE document_path = p_path AND document_deleted_at IS NULL
    );
$$;

CREATE OR REPLACE FUNCTION public.can_delete_unlinked_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND split_part(p_path, '/', 1) = auth.uid()::text
    AND NOT EXISTS (
      SELECT 1 FROM public.seller_verification_submissions
      WHERE document_path = p_path
    );
$$;

REVOKE ALL ON FUNCTION public.can_upload_seller_verification_document(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_read_seller_verification_document(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_delete_unlinked_seller_verification_document(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_seller_verification_document(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_seller_verification_document(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_delete_unlinked_seller_verification_document(text) TO authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'seller-verification',
  'seller-verification',
  false,
  8388608,
  ARRAY['image/jpeg', 'image/png', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 8388608,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'application/pdf'];

DROP POLICY IF EXISTS "Sellers upload their verification documents" ON storage.objects;
CREATE POLICY "Sellers upload their verification documents" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'seller-verification'
    AND public.can_upload_seller_verification_document(name)
  );

DROP POLICY IF EXISTS "Admins read verification documents" ON storage.objects;
CREATE POLICY "Admins read verification documents" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'seller-verification'
    AND public.can_read_seller_verification_document(name)
  );

DROP POLICY IF EXISTS "Sellers delete unlinked verification documents" ON storage.objects;
CREATE POLICY "Sellers delete unlinked verification documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'seller-verification'
    AND public.can_delete_unlinked_seller_verification_document(name)
  );

DROP POLICY IF EXISTS "Admins delete reviewed verification documents" ON storage.objects;
CREATE POLICY "Admins delete reviewed verification documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'seller-verification'
    AND EXISTS (
      SELECT 1
      FROM public.seller_verification_submissions AS submission
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE submission.document_path = storage.objects.name
        AND submission.status <> 'pending'
        AND submission.document_deleted_at IS NULL
        AND admin_profile.role = 'admin'
    )
  );

CREATE OR REPLACE FUNCTION public.guard_seller_identity_verification_flag()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.seller_identity_verified IS DISTINCT FROM OLD.seller_identity_verified
    AND current_setting('app.review_seller_identity', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Seller verification status can only be changed through administrator review.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_seller_identity_verification_flag ON public.boutiques;
CREATE TRIGGER guard_seller_identity_verification_flag
  BEFORE UPDATE OF seller_identity_verified ON public.boutiques
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_seller_identity_verification_flag();

CREATE OR REPLACE FUNCTION public.submit_seller_identity_verification(
  p_boutique_id uuid,
  p_document_type text,
  p_document_path text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to submit seller verification.';
  END IF;
  IF p_document_type IS NULL
    OR p_document_type NOT IN ('national_id', 'passport', 'drivers_license') THEN
    RAISE EXCEPTION 'Choose a supported identity document type.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.boutiques
    WHERE id = p_boutique_id
      AND seller_id = auth.uid()
      AND NOT seller_identity_verified
  ) THEN
    RAISE EXCEPTION 'Only the owner of an unverified boutique can submit identity documents.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Only active seller accounts can submit identity documents.';
  END IF;
  IF NOT public.can_upload_seller_verification_document(p_document_path)
    OR NOT EXISTS (
      SELECT 1 FROM storage.objects
      WHERE bucket_id = 'seller-verification' AND name = p_document_path
    ) THEN
    RAISE EXCEPTION 'Upload a valid private identity document before submitting.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.seller_verification_submissions
    WHERE boutique_id = p_boutique_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A seller verification submission is already under review.';
  END IF;

  INSERT INTO public.seller_verification_submissions (
    boutique_id, seller_id, document_type, document_path
  )
  VALUES (p_boutique_id, auth.uid(), p_document_type, p_document_path)
  RETURNING id INTO v_submission_id;

  RETURN v_submission_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_seller_identity_verification(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_seller_identity_verification(uuid, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.review_seller_identity_verification(
  p_submission_id uuid,
  p_decision text,
  p_review_note text DEFAULT NULL
)
RETURNS TABLE(success boolean, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission public.seller_verification_submissions%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'System administrator access is required.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Choose approve or reject.';
  END IF;

  SELECT * INTO v_submission
  FROM public.seller_verification_submissions
  WHERE id = p_submission_id
  FOR UPDATE;
  IF NOT FOUND OR v_submission.status <> 'pending' THEN
    RAISE EXCEPTION 'Pending seller verification submission not found.';
  END IF;

  UPDATE public.seller_verification_submissions
  SET status = CASE WHEN p_decision = 'approve' THEN 'approved' ELSE 'rejected' END,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      review_note = left(btrim(COALESCE(p_review_note, '')), 2000)
  WHERE id = v_submission.id;

  PERFORM set_config('app.review_seller_identity', 'true', true);
  UPDATE public.boutiques
  SET seller_identity_verified = (p_decision = 'approve')
  WHERE id = v_submission.boutique_id;

  RETURN QUERY SELECT true,
    CASE WHEN p_decision = 'approve'
      THEN 'Seller identity verification approved.'
      ELSE 'Seller identity verification rejected.' END::text;
END;
$$;

REVOKE ALL ON FUNCTION public.review_seller_identity_verification(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_seller_identity_verification(uuid, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_seller_verification_document_deleted(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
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
    AND status <> 'pending'
    AND document_deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an undeleted, reviewed identity document can be marked deleted.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_seller_verification_document_deleted(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_seller_verification_document_deleted(uuid)
  TO authenticated;
