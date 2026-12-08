ALTER TABLE public.courier_license_submissions
  DROP CONSTRAINT IF EXISTS courier_license_method_check,
  DROP CONSTRAINT IF EXISTS courier_license_source_document_check;

ALTER TABLE public.courier_license_submissions
  ADD CONSTRAINT courier_license_method_check
    CHECK (verification_method IN ('manual', 'smile_id', 'groq_vision', 'demo')),
  ADD CONSTRAINT courier_license_source_document_check
    CHECK (document_path IS NOT NULL OR verification_method IN ('smile_id', 'groq_vision', 'demo'));

CREATE UNIQUE INDEX IF NOT EXISTS courier_license_one_demo_submission_per_courier_idx
  ON public.courier_license_submissions (courier_id)
  WHERE verification_method = 'demo';

CREATE OR REPLACE FUNCTION public.simulate_courier_license_approval(p_courier_id uuid)
RETURNS TABLE(submission_id uuid, verified_expires_on date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_expires_on date := current_date + 365;
  v_review_note text := 'Development/demo test bypass. No real driver license was uploaded or verified.';
  v_submission_id uuid;
BEGIN
  IF p_courier_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = p_courier_id
      AND role = 'courier'
      AND account_status = 'active'
  ) THEN
    RAISE EXCEPTION 'An active courier account is required for the demo license simulation.';
  END IF;

  INSERT INTO public.courier_license_submissions (
    courier_id,
    document_type,
    document_path,
    status,
    document_confirmed,
    verified_expires_on,
    submitted_at,
    reviewed_at,
    reviewed_by,
    review_note,
    verification_method,
    provider_status,
    provider_reason
  )
  VALUES (
    p_courier_id,
    'drivers_license',
    NULL,
    'approved',
    true,
    v_expires_on,
    now(),
    now(),
    NULL,
    v_review_note,
    'demo',
    NULL,
    'Simulated approval for development/demo use only; no document was checked.'
  )
  ON CONFLICT (courier_id) WHERE verification_method = 'demo'
  DO UPDATE SET
    document_type = EXCLUDED.document_type,
    document_path = NULL,
    status = 'approved',
    document_confirmed = true,
    verified_expires_on = EXCLUDED.verified_expires_on,
    submitted_at = now(),
    reviewed_at = now(),
    reviewed_by = NULL,
    review_note = EXCLUDED.review_note,
    provider_status = NULL,
    provider_reason = EXCLUDED.provider_reason,
    document_deleted_at = NULL
  RETURNING id INTO v_submission_id;

  INSERT INTO public.admin_audit_logs (actor_id, action, details)
  VALUES (
    NULL,
    'courier_license_demo_approved',
    jsonb_build_object(
      'courier_id', p_courier_id,
      'submission_id', v_submission_id,
      'verification_method', 'demo',
      'simulated', true,
      'verified_expires_on', v_expires_on,
      'review_note', v_review_note
    )
  );

  RETURN QUERY SELECT v_submission_id, v_expires_on;
END;
$$;

REVOKE ALL ON FUNCTION public.simulate_courier_license_approval(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_courier_license_approval(uuid)
  TO service_role;
