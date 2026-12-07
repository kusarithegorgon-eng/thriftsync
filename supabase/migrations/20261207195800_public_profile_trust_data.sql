ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text;

UPDATE public.profiles
SET username =
  left(
    COALESCE(
      NULLIF(trim(both '_' FROM regexp_replace(lower(btrim(display_name)), '[^a-z0-9]+', '_', 'g')), ''),
      'member'
    ),
    17
  )
  || '_' || substr(replace(id::text, '-', ''), 1, 12)
WHERE username IS NULL OR btrim(username) = '';

ALTER TABLE public.profiles
  ALTER COLUMN username SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_username_format_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_username_format_check
      CHECK (username ~ '^[a-z0-9][a-z0-9_]{2,29}$');
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_unique_idx
  ON public.profiles (username);

CREATE OR REPLACE FUNCTION public.assign_profile_username()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_base text;
BEGIN
  IF NEW.username IS NOT NULL AND btrim(NEW.username) <> '' THEN
    NEW.username := lower(btrim(NEW.username));
    RETURN NEW;
  END IF;

  v_base := trim(both '_' FROM regexp_replace(lower(btrim(COALESCE(NEW.display_name, ''))), '[^a-z0-9]+', '_', 'g'));
  IF v_base = '' THEN
    v_base := 'member';
  END IF;

  NEW.username := left(v_base, 17) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 12);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assign_profile_username ON public.profiles;
CREATE TRIGGER assign_profile_username
  BEFORE INSERT OR UPDATE OF username ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_profile_username();
REVOKE ALL ON FUNCTION public.assign_profile_username() FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS trade_reviews_reviewee_created_idx
  ON public.trade_reviews (reviewee_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.get_public_profile_trust(
  p_profile_id uuid,
  p_review_limit integer DEFAULT 8
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_average_rating numeric;
  v_review_count integer;
  v_completed_orders integer;
  v_completed_barters integer;
  v_reviews jsonb;
  v_limit integer := LEAST(GREATEST(COALESCE(p_review_limit, 8), 1), 20);
BEGIN
  IF p_profile_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = p_profile_id
  ) THEN
    RETURN jsonb_build_object(
      'average_rating', 0,
      'review_count', 0,
      'completed_orders', 0,
      'completed_barters', 0,
      'reviews', '[]'::jsonb
    );
  END IF;

  WITH all_reviews AS (
    SELECT
      review.id,
      'seller'::text AS review_type,
      ((review.accuracy_rating + review.communication_rating + review.punctuality_rating)::numeric / 3) AS rating,
      review.body AS comment,
      review.created_at,
      review.reviewer_id
    FROM public.seller_reviews AS review
    WHERE review.seller_id = p_profile_id

    UNION ALL

    SELECT
      review.id,
      'buyer'::text,
      review.rating::numeric,
      review.body,
      review.created_at,
      review.reviewer_id
    FROM public.buyer_reviews AS review
    WHERE review.buyer_id = p_profile_id

    UNION ALL

    SELECT
      review.id,
      'barter'::text,
      review.rating::numeric,
      review.body,
      review.created_at,
      review.reviewer_id
    FROM public.trade_reviews AS review
    WHERE review.reviewee_id = p_profile_id
  ),
  ordered_reviews AS (
    SELECT
      all_reviews.*,
      reviewer.username AS reviewer_username,
      reviewer.display_name AS reviewer_display_name,
      reviewer.avatar_url AS reviewer_avatar_url,
      row_number() OVER (ORDER BY all_reviews.created_at DESC, all_reviews.id DESC) AS review_order
    FROM all_reviews
    JOIN public.profiles AS reviewer ON reviewer.id = all_reviews.reviewer_id
  )
  SELECT
    COALESCE(round(avg(rating), 1), 0),
    count(*)::integer,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'review_type', review_type,
          'rating', rating,
          'comment', comment,
          'created_at', created_at,
          'reviewer_id', reviewer_id,
          'reviewer_username', reviewer_username,
          'reviewer_display_name', reviewer_display_name,
          'reviewer_avatar_url', reviewer_avatar_url
        )
        ORDER BY created_at DESC, id DESC
      ) FILTER (WHERE review_order <= v_limit),
      '[]'::jsonb
    )
  INTO v_average_rating, v_review_count, v_reviews
  FROM ordered_reviews;

  SELECT count(*)::integer
  INTO v_completed_orders
  FROM public.orders AS orders
  LEFT JOIN public.boutiques AS boutique ON boutique.id = orders.boutique_id
  WHERE orders.status = 'completed'
    AND (orders.buyer_id = p_profile_id OR boutique.seller_id = p_profile_id);

  SELECT count(*)::integer
  INTO v_completed_barters
  FROM public.trade_offers AS offer
  WHERE offer.status = 'COMPLETED'
    AND p_profile_id IN (offer.initiator_id, offer.recipient_id);

  RETURN jsonb_build_object(
    'average_rating', v_average_rating,
    'review_count', v_review_count,
    'completed_orders', v_completed_orders,
    'completed_barters', v_completed_barters,
    'reviews', v_reviews
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_profile_trust(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_profile_trust(uuid, integer) TO anon, authenticated;
