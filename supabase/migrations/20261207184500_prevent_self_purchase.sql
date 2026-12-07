CREATE OR REPLACE FUNCTION public.guard_order_against_listing_owner_purchase()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seller_id uuid;
BEGIN
  SELECT boutique.seller_id
  INTO v_seller_id
  FROM public.listings AS listing
  JOIN public.boutiques AS boutique ON boutique.id = listing.boutique_id
  WHERE listing.id = NEW.listing_id
    AND listing.boutique_id = NEW.boutique_id
  FOR KEY SHARE OF boutique;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The order listing and boutique do not match.';
  END IF;
  IF NEW.buyer_id = v_seller_id OR auth.uid() = v_seller_id THEN
    RAISE EXCEPTION 'Sellers cannot purchase their own listings.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_order_against_listing_owner_purchase ON public.orders;
CREATE TRIGGER guard_order_against_listing_owner_purchase
  BEFORE INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_order_against_listing_owner_purchase();

DROP POLICY IF EXISTS "Buyers create orders" ON public.orders;
CREATE POLICY "Buyers create orders" ON public.orders
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = buyer_id
    AND EXISTS (
      SELECT 1
      FROM public.listings AS listing
      JOIN public.boutiques AS boutique ON boutique.id = listing.boutique_id
      WHERE listing.id = orders.listing_id
        AND listing.boutique_id = orders.boutique_id
        AND buyer_id <> boutique.seller_id
        AND auth.uid() <> boutique.seller_id
    )
  );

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
  IF EXISTS (
    SELECT 1 FROM public.boutiques
    WHERE id = v_listing.boutique_id AND seller_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Sellers cannot bid on their own listings.';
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

DROP POLICY IF EXISTS "trade_participants_insert_offers" ON public.trade_offers;
CREATE POLICY "trade_participants_insert_offers" ON public.trade_offers
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = initiator_id AND initiator_id <> recipient_id);

DROP POLICY IF EXISTS "trade_initiator_insert_items" ON public.trade_items;
CREATE POLICY "trade_initiator_insert_items" ON public.trade_items
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.trade_offers AS offer
      JOIN public.listings AS listing ON listing.id = trade_items.listing_id
      JOIN public.boutiques AS boutique ON boutique.id = listing.boutique_id
      WHERE offer.id = trade_items.trade_offer_id
        AND offer.initiator_id = auth.uid()
        AND offer.status IN ('PENDING', 'COUNTERED')
        AND (
          (trade_items.side = 'OFFERED' AND boutique.seller_id = offer.initiator_id)
          OR (
            trade_items.side = 'REQUESTED'
            AND boutique.seller_id = offer.recipient_id
            AND boutique.seller_id <> offer.initiator_id
          )
        )
    )
  );

CREATE OR REPLACE FUNCTION public.guard_trade_item_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_initiator_id uuid;
  v_recipient_id uuid;
  v_listing_seller_id uuid;
BEGIN
  SELECT initiator_id, recipient_id
  INTO v_initiator_id, v_recipient_id
  FROM public.trade_offers
  WHERE id = NEW.trade_offer_id;
  IF NOT FOUND OR v_initiator_id = v_recipient_id THEN
    RAISE EXCEPTION 'Invalid barter participants.';
  END IF;

  SELECT boutique.seller_id
  INTO v_listing_seller_id
  FROM public.listings AS listing
  JOIN public.boutiques AS boutique ON boutique.id = listing.boutique_id
  WHERE listing.id = NEW.listing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The barter listing was not found.';
  END IF;

  IF (NEW.side = 'OFFERED' AND v_listing_seller_id <> v_initiator_id)
    OR (NEW.side = 'REQUESTED' AND (
      v_listing_seller_id <> v_recipient_id
      OR v_listing_seller_id = v_initiator_id
    )) THEN
    RAISE EXCEPTION 'Sellers cannot barter for their own listings.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_trade_item_ownership ON public.trade_items;
CREATE TRIGGER guard_trade_item_ownership
  BEFORE INSERT OR UPDATE OF trade_offer_id, listing_id, side ON public.trade_items
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_trade_item_ownership();
