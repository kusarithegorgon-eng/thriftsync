BEGIN;

ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS current_bid numeric;

ALTER TABLE public.bids
  ADD COLUMN id_bigserial bigserial;

DROP TRIGGER IF EXISTS mirror_auction_bid_to_live_feed ON public.bids;
DROP TRIGGER IF EXISTS mirror_public_auction_bid_feed ON public.auction_bids;

ALTER TABLE public.auction_bid_feed
  DROP CONSTRAINT IF EXISTS auction_bid_feed_bid_id_fkey;
ALTER TABLE public.auction_bid_feed
  DROP CONSTRAINT IF EXISTS auction_bid_feed_pkey;

UPDATE public.auction_bid_feed feed
SET bid_id = auction_bid.id
FROM public.auction_bids auction_bid
WHERE feed.bid_id = auction_bid.bid_id;

ALTER TABLE public.auction_bid_feed
  ADD CONSTRAINT auction_bid_feed_pkey PRIMARY KEY (bid_id);
ALTER TABLE public.auction_bid_feed
  ADD CONSTRAINT auction_bid_feed_bid_id_fkey
  FOREIGN KEY (bid_id) REFERENCES public.auction_bids(id) ON DELETE CASCADE;

ALTER TABLE public.auction_bids
  DROP CONSTRAINT IF EXISTS auction_bids_bid_id_fkey;
ALTER TABLE public.auction_bids
  DROP CONSTRAINT IF EXISTS auction_bids_bid_id_key;
ALTER TABLE public.auction_bids
  ADD COLUMN bid_id_bigint bigint;

ALTER TABLE public.bids
  DROP CONSTRAINT IF EXISTS bids_pkey;
ALTER TABLE public.bids
  RENAME COLUMN id TO legacy_id;
ALTER TABLE public.bids
  RENAME COLUMN id_bigserial TO id;

UPDATE public.auction_bids auction_bid
SET bid_id_bigint = bid.id
FROM public.bids bid
WHERE bid.legacy_id = auction_bid.bid_id;

ALTER TABLE public.auction_bids
  DROP COLUMN bid_id;
ALTER TABLE public.auction_bids
  RENAME COLUMN bid_id_bigint TO bid_id;
ALTER TABLE public.auction_bids
  ALTER COLUMN bid_id SET NOT NULL;
ALTER TABLE public.auction_bids
  ADD CONSTRAINT auction_bids_bid_id_key UNIQUE (bid_id);

ALTER TABLE public.bids
  DROP COLUMN legacy_id;
ALTER TABLE public.bids
  ADD CONSTRAINT bids_pkey PRIMARY KEY (id);
ALTER TABLE public.bids
  ALTER COLUMN created_at SET DEFAULT clock_timestamp();

ALTER TABLE public.auction_bids
  ADD CONSTRAINT auction_bids_bid_id_fkey
  FOREIGN KEY (bid_id) REFERENCES public.bids(id) ON DELETE CASCADE;

ALTER TABLE public.bids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bids FROM PUBLIC, anon;
GRANT SELECT ON public.bids TO authenticated;
DROP POLICY IF EXISTS "Public read bids" ON public.bids;
DROP POLICY IF EXISTS "Auction participants read bids" ON public.bids;
CREATE POLICY "Auction participants read bids" ON public.bids
  FOR SELECT TO authenticated
  USING (
    auth.uid() = bidder_id
    OR EXISTS (
      SELECT 1
      FROM public.listings listing
      JOIN public.boutiques boutique ON boutique.id = listing.boutique_id
      WHERE listing.id = bids.listing_id
        AND boutique.seller_id = auth.uid()
    )
  );

ALTER TABLE public.auction_bids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auction_bids FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.auction_bids TO authenticated;
DROP POLICY IF EXISTS "Auction participants read bid identities" ON public.auction_bids;
CREATE POLICY "Auction participants read bid identities" ON public.auction_bids
  FOR SELECT TO authenticated
  USING (
    auth.uid() = bidder_id
    OR EXISTS (
      SELECT 1
      FROM public.listings listing
      JOIN public.boutiques boutique ON boutique.id = listing.boutique_id
      WHERE listing.id = auction_bids.listing_id
        AND boutique.seller_id = auth.uid()
    )
  );

ALTER TABLE public.auction_bid_feed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auction_bid_feed FROM PUBLIC;
GRANT SELECT ON public.auction_bid_feed TO anon, authenticated;
DROP POLICY IF EXISTS "Read visible anonymous auction bid feed" ON public.auction_bid_feed;
CREATE POLICY "Read visible anonymous auction bid feed" ON public.auction_bid_feed
  FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.listings listing
      WHERE listing.id = auction_bid_feed.listing_id
        AND listing.moderation_status = 'approved'
        AND listing.status IN ('active', 'sold')
    )
  );

ALTER TABLE public.auction_proxy_bids
  ADD COLUMN IF NOT EXISTS tie_break_bid_id bigint;

UPDATE public.auction_proxy_bids proxy_bid
SET tie_break_bid_id = COALESCE(
  (
    SELECT min(bid.id)
    FROM public.bids bid
    WHERE bid.listing_id = proxy_bid.listing_id
      AND bid.bidder_id = proxy_bid.bidder_id
  ),
  nextval(pg_get_serial_sequence('public.bids', 'id'))
)
WHERE tie_break_bid_id IS NULL;

ALTER TABLE public.auction_proxy_bids
  ALTER COLUMN tie_break_bid_id SET NOT NULL;

UPDATE public.bids bid
SET is_winning = false
WHERE bid.is_winning = true
  AND EXISTS (
    SELECT 1
    FROM public.bids other_bid
    WHERE other_bid.listing_id = bid.listing_id
      AND other_bid.is_winning = true
      AND (
        other_bid.amount > bid.amount
        OR (
          other_bid.amount = bid.amount
          AND other_bid.created_at < bid.created_at
        )
        OR (
          other_bid.amount = bid.amount
          AND other_bid.created_at = bid.created_at
          AND other_bid.id < bid.id
        )
      )
  );

UPDATE public.listings listing
SET current_bid = COALESCE(
  (
    SELECT bid.amount
    FROM public.bids bid
    WHERE bid.listing_id = listing.id
      AND bid.is_winning = true
    ORDER BY bid.amount DESC, bid.created_at ASC, bid.id ASC
    LIMIT 1
  ),
  listing.price
)
WHERE listing.listing_type = 'auction';

CREATE OR REPLACE FUNCTION public.mirror_auction_bid()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.auction_bids (bid_id, listing_id, bidder_id, amount, is_winning, created_at)
  VALUES (NEW.id, NEW.listing_id, NEW.bidder_id, NEW.amount, COALESCE(NEW.is_winning, false), NEW.created_at)
  ON CONFLICT (bid_id) DO UPDATE SET
    amount = EXCLUDED.amount,
    is_winning = EXCLUDED.is_winning;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mirror_auction_bid_to_live_feed
  AFTER INSERT OR UPDATE OF amount, is_winning ON public.bids
  FOR EACH ROW EXECUTE FUNCTION public.mirror_auction_bid();

CREATE OR REPLACE FUNCTION public.mirror_public_auction_bid_feed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.auction_bid_feed (
    bid_id, listing_id, bidder_label, amount, is_winning, created_at
  )
  VALUES (
    NEW.id,
    NEW.listing_id,
    'Bidder-' || upper(substr(replace(NEW.public_bidder_id::text, '-', ''), 1, 6)),
    NEW.amount,
    NEW.is_winning,
    NEW.created_at
  )
  ON CONFLICT (bid_id) DO UPDATE
  SET listing_id = EXCLUDED.listing_id,
      bidder_label = EXCLUDED.bidder_label,
      amount = EXCLUDED.amount,
      is_winning = EXCLUDED.is_winning,
      created_at = EXCLUDED.created_at;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mirror_public_auction_bid_feed
  AFTER INSERT OR UPDATE OF amount, is_winning ON public.auction_bids
  FOR EACH ROW EXECUTE FUNCTION public.mirror_public_auction_bid_feed();

INSERT INTO public.auction_bid_feed (
  bid_id, listing_id, bidder_label, amount, is_winning, created_at
)
SELECT
  auction_bid.id,
  auction_bid.listing_id,
  'Bidder-' || upper(substr(replace(auction_bid.public_bidder_id::text, '-', ''), 1, 6)),
  auction_bid.amount,
  auction_bid.is_winning,
  auction_bid.created_at
FROM public.auction_bids auction_bid
ON CONFLICT (bid_id) DO UPDATE
SET listing_id = EXCLUDED.listing_id,
    bidder_label = EXCLUDED.bidder_label,
    amount = EXCLUDED.amount,
    is_winning = EXCLUDED.is_winning,
    created_at = EXCLUDED.created_at;

DROP FUNCTION IF EXISTS public.place_bid(uuid, uuid, numeric);

CREATE FUNCTION public.place_bid(
  p_listing_id uuid,
  p_bidder_id uuid,
  p_bid_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_listing public.listings%ROWTYPE;
  v_now timestamptz;
  v_current_bid numeric;
  v_min_increment numeric;
  v_min_required numeric;
  v_existing_max numeric;
  v_top_bidder_id uuid;
  v_top_maximum numeric;
  v_second_maximum numeric;
  v_old_leader_id uuid;
  v_new_current_bid numeric;
  v_next_min_increment numeric;
  v_bid_id bigint;
  v_seller_id uuid;
  v_winner_changed boolean;
  v_auction_end_at timestamptz;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_bidder_id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'You can only bid from your own account.',
      'current_bid', NULL
    );
  END IF;

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
  FOR UPDATE;

  v_now := clock_timestamp();
  IF NOT FOUND OR v_listing.listing_type <> 'auction' OR v_listing.auction_mode <> 'ENGLISH' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'This is not an ascending-bid auction.',
      'current_bid', NULL
    );
  END IF;
  IF v_listing.status <> 'active' OR v_listing.moderation_status <> 'approved'
    OR v_listing.auction_end_at IS NULL OR v_listing.auction_end_at <= v_now THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'This auction has ended or is not available.',
      'current_bid', COALESCE(v_listing.current_bid, v_listing.price)
    );
  END IF;
  IF p_bid_amount IS NULL OR p_bid_amount <= 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Enter a valid maximum bid.',
      'current_bid', COALESCE(v_listing.current_bid, v_listing.price)
    );
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.boutiques
    WHERE id = v_listing.boutique_id AND seller_id = auth.uid()
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'You cannot bid on your own listing.',
      'current_bid', COALESCE(v_listing.current_bid, v_listing.price)
    );
  END IF;

  v_current_bid := COALESCE(v_listing.current_bid, v_listing.price);
  SELECT bidder_id, amount
  INTO v_old_leader_id, v_current_bid
  FROM public.bids
  WHERE listing_id = p_listing_id AND is_winning = true
  ORDER BY amount DESC, created_at ASC, id ASC
  LIMIT 1;
  IF NOT FOUND THEN
    v_current_bid := COALESCE(v_listing.current_bid, v_listing.price);
  END IF;

  SELECT validation.min_increment
  INTO v_min_increment
  FROM public.validate_bid_increment(
    v_current_bid, v_current_bid + 1000000000, v_listing.increment_step
  ) AS validation;
  v_min_required := v_current_bid + v_min_increment;
  IF p_bid_amount < v_min_required THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Maximum bid must be at least ₱' || to_char(v_min_required, 'FM999999990.00'),
      'current_bid', v_current_bid,
      'min_next_bid', v_min_required
    );
  END IF;

  SELECT maximum_amount INTO v_existing_max
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id AND bidder_id = auth.uid();
  IF FOUND AND p_bid_amount <= v_existing_max THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Your maximum bid must be higher than your current maximum.',
      'current_bid', v_current_bid,
      'min_next_bid', GREATEST(v_min_required, v_existing_max + v_min_increment)
    );
  END IF;

  v_bid_id := nextval(pg_get_serial_sequence('public.bids', 'id'));
  INSERT INTO public.auction_proxy_bids (
    listing_id, bidder_id, maximum_amount, tie_break_bid_id, updated_at
  )
  VALUES (p_listing_id, auth.uid(), p_bid_amount, v_bid_id, v_now)
  ON CONFLICT (listing_id, bidder_id) DO UPDATE
  SET maximum_amount = EXCLUDED.maximum_amount,
      tie_break_bid_id = EXCLUDED.tie_break_bid_id,
      updated_at = EXCLUDED.updated_at;

  SELECT bidder_id, maximum_amount
  INTO v_top_bidder_id, v_top_maximum
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id
  ORDER BY maximum_amount DESC, tie_break_bid_id ASC
  LIMIT 1;

  SELECT maximum_amount INTO v_second_maximum
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id AND bidder_id <> v_top_bidder_id
  ORDER BY maximum_amount DESC, tie_break_bid_id ASC
  LIMIT 1;

  IF v_old_leader_id IS NULL AND v_second_maximum IS NULL THEN
    v_new_current_bid := LEAST(v_top_maximum, v_current_bid + v_min_increment);
  ELSIF v_second_maximum IS NULL THEN
    v_new_current_bid := v_current_bid;
  ELSE
    SELECT min_increment INTO v_min_increment
    FROM public.validate_bid_increment(
      GREATEST(v_current_bid, v_second_maximum),
      GREATEST(v_current_bid, v_second_maximum) + 1000000000,
      v_listing.increment_step
    );
    v_new_current_bid := GREATEST(
      v_current_bid,
      LEAST(v_top_maximum, GREATEST(v_current_bid, v_second_maximum) + v_min_increment)
    );
  END IF;

  v_winner_changed := v_old_leader_id IS DISTINCT FROM v_top_bidder_id
    OR v_new_current_bid IS DISTINCT FROM v_current_bid;

  IF v_winner_changed THEN
    UPDATE public.bids
    SET is_winning = false
    WHERE listing_id = p_listing_id AND is_winning;
  END IF;

  INSERT INTO public.bids (id, listing_id, bidder_id, amount, is_winning)
  VALUES (
    v_bid_id,
    p_listing_id,
    auth.uid(),
    v_new_current_bid,
    v_winner_changed
  );

  IF v_winner_changed THEN
    SELECT seller_id INTO v_seller_id
    FROM public.boutiques
    WHERE id = v_listing.boutique_id;
    PERFORM public.create_marketplace_notification(
      v_seller_id,
      'new_bid',
      'listing',
      p_listing_id,
      'new-bid:' || v_bid_id,
      'New auction bid',
      'A new bid of ₱' || to_char(v_new_current_bid, 'FM999999990.00')
        || ' was placed on ' || v_listing.title || '.'
    );

    IF v_old_leader_id IS NOT NULL AND v_old_leader_id <> v_top_bidder_id THEN
      PERFORM public.create_marketplace_notification(
        v_old_leader_id,
        'outbid',
        'listing',
        p_listing_id,
        'outbid:' || v_bid_id,
        'You have been outbid',
        'A higher maximum bid now leads ' || v_listing.title
          || '. Place a new maximum bid if you want to compete.'
      );
    END IF;
  END IF;

  SELECT min_increment INTO v_next_min_increment
  FROM public.validate_bid_increment(
    v_new_current_bid,
    v_new_current_bid + 1000000000,
    v_listing.increment_step
  );

  v_auction_end_at := v_listing.auction_end_at;
  IF v_top_bidder_id = auth.uid()
    AND v_listing.auction_end_at <= v_now + interval '60 seconds' THEN
    v_auction_end_at := v_listing.auction_end_at + interval '60 seconds';
  END IF;

  UPDATE public.listings
  SET current_bid = v_new_current_bid,
      auction_end_at = v_auction_end_at
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'error', NULL,
    'current_bid', v_new_current_bid,
    'min_next_bid', v_new_current_bid + v_next_min_increment,
    'auction_end_at', v_auction_end_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.place_bid(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.place_bid(uuid, uuid, numeric) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'listings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.listings;
    END IF;
  END IF;
END;
$$;

COMMIT;
