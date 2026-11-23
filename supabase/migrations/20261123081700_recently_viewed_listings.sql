CREATE TABLE IF NOT EXISTS public.recently_viewed_listings (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);

CREATE INDEX IF NOT EXISTS recently_viewed_listings_user_viewed_idx
  ON public.recently_viewed_listings (user_id, viewed_at DESC);

ALTER TABLE public.recently_viewed_listings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read their recent listings"
  ON public.recently_viewed_listings;
CREATE POLICY "Users read their recent listings"
  ON public.recently_viewed_listings
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Users delete their recent listings"
  ON public.recently_viewed_listings;
CREATE POLICY "Users delete their recent listings"
  ON public.recently_viewed_listings
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());

GRANT SELECT, DELETE ON public.recently_viewed_listings TO authenticated;
REVOKE INSERT, UPDATE ON public.recently_viewed_listings FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_recently_viewed_listing(p_listing_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Sign in to save recently viewed listings.';
  END IF;

  INSERT INTO public.recently_viewed_listings (user_id, listing_id, viewed_at)
  SELECT v_user_id, l.id, now()
  FROM public.listings AS l
  WHERE l.id = p_listing_id
    AND l.moderation_status = 'approved'
    AND l.status IN ('active', 'sold', 'exchanged')
  ON CONFLICT (user_id, listing_id)
  DO UPDATE SET viewed_at = EXCLUDED.viewed_at;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This listing is not available for recent-view history.';
  END IF;

  DELETE FROM public.recently_viewed_listings AS history
  WHERE history.user_id = v_user_id
    AND history.listing_id IN (
      SELECT listing_id
      FROM public.recently_viewed_listings
      WHERE user_id = v_user_id
      ORDER BY viewed_at DESC, listing_id
      OFFSET 50
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_recently_viewed_listing(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_recently_viewed_listing(uuid)
  TO authenticated;
