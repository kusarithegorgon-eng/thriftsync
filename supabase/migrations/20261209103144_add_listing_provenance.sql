ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS provenance_url text;
