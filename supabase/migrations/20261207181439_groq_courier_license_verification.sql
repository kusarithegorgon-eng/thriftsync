ALTER TABLE public.courier_license_submissions
  DROP CONSTRAINT IF EXISTS courier_license_method_check;

ALTER TABLE public.courier_license_submissions
  ADD CONSTRAINT courier_license_method_check
  CHECK (verification_method IN ('manual', 'smile_id', 'groq_vision'));

