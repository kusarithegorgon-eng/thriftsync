CREATE TABLE IF NOT EXISTS public.auction_proxy_bids (
  listing_id uuid NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  bidder_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  maximum_amount numeric NOT NULL CHECK (maximum_amount > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, bidder_id)
);

ALTER TABLE public.auction_proxy_bids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auction_proxy_bids FROM PUBLIC, anon, authenticated;

INSERT INTO public.auction_proxy_bids (
  listing_id, bidder_id, maximum_amount, created_at
)
SELECT listing_id, bidder_id, max(amount), min(created_at)
FROM public.bids
GROUP BY listing_id, bidder_id
ON CONFLICT (listing_id, bidder_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.place_bid(
  p_listing_id uuid,
  p_bidder_id uuid,
  p_bid_amount numeric
)
RETURNS TABLE(success boolean, min_next_bid numeric, message text, new_current_bid numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_listing public.listings%ROWTYPE;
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
  v_new_bid_id uuid;
  v_seller_id uuid;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> p_bidder_id THEN
    RETURN QUERY SELECT false, NULL::numeric, 'You can only bid from your own account.', NULL::numeric;
    RETURN;
  END IF;

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
  FOR UPDATE;
  IF NOT FOUND OR v_listing.listing_type <> 'auction' OR v_listing.auction_mode <> 'ENGLISH' THEN
    RETURN QUERY SELECT false, NULL::numeric, 'This is not an ascending-bid auction.', NULL::numeric;
    RETURN;
  END IF;
  IF v_listing.status <> 'active' OR v_listing.moderation_status <> 'approved'
    OR v_listing.auction_end_at IS NULL OR v_listing.auction_end_at <= now() THEN
    RETURN QUERY SELECT false, NULL::numeric, 'This auction has ended or is not available.', NULL::numeric;
    RETURN;
  END IF;
  IF p_bid_amount IS NULL OR p_bid_amount <= 0 THEN
    RETURN QUERY SELECT false, NULL::numeric, 'Enter a valid maximum bid.', NULL::numeric;
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.boutiques
    WHERE id = v_listing.boutique_id AND seller_id = auth.uid()
  ) THEN
    RETURN QUERY SELECT false, NULL::numeric, 'You cannot bid on your own listing.', NULL::numeric;
    RETURN;
  END IF;

  v_current_bid := v_listing.price;
  SELECT bidder_id, amount
  INTO v_old_leader_id, v_current_bid
  FROM public.bids
  WHERE listing_id = p_listing_id AND is_winning
  ORDER BY amount DESC, created_at ASC, id ASC
  LIMIT 1;
  IF NOT FOUND THEN
    SELECT COALESCE(MAX(amount), v_listing.price)
    INTO v_current_bid
    FROM public.bids
    WHERE listing_id = p_listing_id;
  END IF;

  SELECT validation.min_increment
  INTO v_min_increment
  FROM public.validate_bid_increment(
    v_current_bid, v_current_bid + 1000000000, v_listing.increment_step
  ) AS validation;
  v_min_required := v_current_bid + v_min_increment;
  IF p_bid_amount < v_min_required THEN
    RETURN QUERY SELECT false,
      v_min_required,
      'Maximum bid must be at least ₱' || to_char(v_min_required, 'FM999999990.00'),
      v_current_bid;
    RETURN;
  END IF;

  SELECT maximum_amount INTO v_existing_max
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id AND bidder_id = auth.uid();
  IF FOUND AND p_bid_amount <= v_existing_max THEN
    RETURN QUERY SELECT false,
      GREATEST(v_min_required, v_existing_max + v_min_increment),
      'Your maximum bid must be higher than your current maximum.',
      v_current_bid;
    RETURN;
  END IF;

  INSERT INTO public.auction_proxy_bids (
    listing_id, bidder_id, maximum_amount, updated_at
  )
  VALUES (p_listing_id, auth.uid(), p_bid_amount, now())
  ON CONFLICT (listing_id, bidder_id) DO UPDATE
  SET maximum_amount = EXCLUDED.maximum_amount,
      updated_at = now();

  SELECT bidder_id, maximum_amount
  INTO v_top_bidder_id, v_top_maximum
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id
  ORDER BY maximum_amount DESC, created_at ASC, bidder_id ASC
  LIMIT 1;

  SELECT maximum_amount INTO v_second_maximum
  FROM public.auction_proxy_bids
  WHERE listing_id = p_listing_id AND bidder_id <> v_top_bidder_id
  ORDER BY maximum_amount DESC, created_at ASC, bidder_id ASC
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

  IF v_old_leader_id IS DISTINCT FROM v_top_bidder_id
    OR v_new_current_bid IS DISTINCT FROM v_current_bid THEN
    UPDATE public.bids
    SET is_winning = false
    WHERE listing_id = p_listing_id AND is_winning;

    INSERT INTO public.bids (listing_id, bidder_id, amount, is_winning)
    VALUES (p_listing_id, v_top_bidder_id, v_new_current_bid, true)
    RETURNING id INTO v_new_bid_id;

    SELECT seller_id INTO v_seller_id
    FROM public.boutiques
    WHERE id = v_listing.boutique_id;
    PERFORM public.create_marketplace_notification(
      v_seller_id,
      'new_bid',
      'listing',
      p_listing_id,
      'new-bid:' || v_new_bid_id,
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
        'outbid:' || v_new_bid_id,
        'You have been outbid',
        'A higher maximum bid now leads ' || v_listing.title || '. Place a new maximum bid if you want to compete.'
      );
    END IF;
  END IF;

  SELECT min_increment INTO v_next_min_increment
  FROM public.validate_bid_increment(
    v_new_current_bid, v_new_current_bid + 1000000000, v_listing.increment_step
  );

  RETURN QUERY SELECT
    true,
    v_new_current_bid + v_next_min_increment,
    'Maximum bid saved. The system will bid only as much as needed, up to your maximum.',
    v_new_current_bid;
END;
$$;

REVOKE ALL ON FUNCTION public.place_bid(uuid, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.place_bid(uuid, uuid, numeric) TO authenticated;
