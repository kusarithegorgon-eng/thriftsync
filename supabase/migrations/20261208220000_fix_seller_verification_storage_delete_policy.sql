CREATE OR REPLACE FUNCTION public.can_delete_reviewed_seller_verification_document(p_path text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.seller_verification_submissions AS submission
      JOIN public.profiles AS admin_profile ON admin_profile.id = auth.uid()
      WHERE p_path IN (
        submission.document_path,
        submission.exception_document_path,
        submission.exception_selfie_path,
        submission.exception_back_path
      )
        AND submission.status IN ('approved', 'rejected', 'failed')
        AND submission.document_deleted_at IS NULL
        AND admin_profile.role = 'admin'
    );
$$;

REVOKE ALL ON FUNCTION public.can_delete_reviewed_seller_verification_document(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_delete_reviewed_seller_verification_document(text)
  TO authenticated;

DROP POLICY IF EXISTS "Admins delete reviewed verification documents" ON storage.objects;
CREATE POLICY "Admins delete reviewed verification documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'seller-verification'
    AND public.can_delete_reviewed_seller_verification_document(name)
  );
