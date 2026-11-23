ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS trade_rating_avg numeric(3, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS trade_rating_count integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.protect_trade_rating_summary_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
    AND current_setting('app.refresh_trade_rating', true) IS DISTINCT FROM 'true'
    AND NOT public.has_content_moderation_access() THEN
    NEW.trade_rating_avg := OLD.trade_rating_avg;
    NEW.trade_rating_count := OLD.trade_rating_count;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_trade_rating_summary ON public.profiles;
CREATE TRIGGER protect_trade_rating_summary
  BEFORE UPDATE OF trade_rating_avg, trade_rating_count ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_trade_rating_summary_fields();

CREATE TABLE IF NOT EXISTS public.trade_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_offer_id uuid NOT NULL REFERENCES public.trade_offers(id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reviewee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (trade_offer_id, reviewer_id),
  CHECK (reviewer_id <> reviewee_id)
);

ALTER TABLE public.trade_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Exchange participants read trade reviews"
  ON public.trade_reviews;
CREATE POLICY "Exchange participants read trade reviews"
  ON public.trade_reviews
  FOR SELECT TO authenticated
  USING (
    auth.uid() IN (reviewer_id, reviewee_id)
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin')
  );

GRANT SELECT ON public.trade_reviews TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.trade_reviews FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.refresh_trade_rating()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reviewee_id uuid;
BEGIN
  v_reviewee_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.reviewee_id ELSE NEW.reviewee_id END;
  PERFORM set_config('app.refresh_trade_rating', 'true', true);
  UPDATE public.profiles
  SET trade_rating_avg = COALESCE((
        SELECT round(avg(rating)::numeric, 2)
        FROM public.trade_reviews
        WHERE reviewee_id = v_reviewee_id
      ), 0),
      trade_rating_count = (
        SELECT count(*)::integer
        FROM public.trade_reviews
        WHERE reviewee_id = v_reviewee_id
      )
  WHERE id = v_reviewee_id;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_trade_rating() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS refresh_trade_rating_after_review ON public.trade_reviews;
CREATE TRIGGER refresh_trade_rating_after_review
  AFTER INSERT OR DELETE ON public.trade_reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.refresh_trade_rating();

CREATE OR REPLACE FUNCTION public.submit_trade_review(
  p_trade_offer_id uuid,
  p_rating integer,
  p_body text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_trade public.trade_offers%ROWTYPE;
  v_reviewee_id uuid;
  v_review_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  IF p_rating NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Rating must be between 1 and 5 stars.';
  END IF;

  SELECT * INTO v_trade
  FROM public.trade_offers
  WHERE id = p_trade_offer_id AND status = 'COMPLETED'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A completed exchange is required to leave a review.';
  END IF;
  IF auth.uid() = v_trade.initiator_id THEN
    v_reviewee_id := v_trade.recipient_id;
  ELSIF auth.uid() = v_trade.recipient_id THEN
    v_reviewee_id := v_trade.initiator_id;
  ELSE
    RAISE EXCEPTION 'Only an exchange participant can review the other participant.';
  END IF;

  INSERT INTO public.trade_reviews (
    trade_offer_id, reviewer_id, reviewee_id, rating, body
  )
  VALUES (
    v_trade.id, auth.uid(), v_reviewee_id, p_rating,
    left(btrim(COALESCE(p_body, '')), 2000)
  )
  RETURNING id INTO v_review_id;

  RETURN v_review_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_trade_review(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_trade_review(uuid, integer, text) TO authenticated;
