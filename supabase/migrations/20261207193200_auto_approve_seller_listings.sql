ALTER TABLE public.listings
  ALTER COLUMN moderation_status SET DEFAULT 'approved';

CREATE OR REPLACE FUNCTION public.auto_approve_listing_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.status := 'active';
  NEW.moderation_status := 'approved';
  NEW.moderation_note := NULL;
  NEW.moderated_by := NULL;
  NEW.moderated_at := NULL;
  NEW.moderation_hidden_until := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS auto_approve_listing_on_insert ON public.listings;
CREATE TRIGGER auto_approve_listing_on_insert
  BEFORE INSERT ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_approve_listing_on_insert();

DROP TRIGGER IF EXISTS zz_require_moderation_after_seller_listing_edit ON public.listings;
DROP TRIGGER IF EXISTS require_moderation_after_seller_listing_edit ON public.listings;
DROP FUNCTION IF EXISTS public.require_moderation_after_seller_listing_edit();

CREATE OR REPLACE FUNCTION public.guard_seller_listing_edits()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.boutiques AS boutique
    WHERE boutique.id = OLD.boutique_id
      AND boutique.seller_id = auth.uid()
  ) THEN
    RETURN NEW;
  END IF;

  IF ROW(
    NEW.title, NEW.description, NEW.price, NEW.era, NEW.category,
    NEW.condition_grade, NEW.material, NEW.images, NEW.image_metadata,
    NEW.listing_type, NEW.auction_mode, NEW.auction_duration_days,
    NEW.auction_end_at, NEW.auction_start_at, NEW.auction_start_price,
    NEW.reserve_price, NEW.increment_step, NEW.decrement_rate,
    NEW.decrement_interval_minutes, NEW.current_dutch_price,
    NEW.dutch_floor_price, NEW.barter_enabled, NEW.sku
  ) IS NOT DISTINCT FROM ROW(
    OLD.title, OLD.description, OLD.price, OLD.era, OLD.category,
    OLD.condition_grade, OLD.material, OLD.images, OLD.image_metadata,
    OLD.listing_type, OLD.auction_mode, OLD.auction_duration_days,
    OLD.auction_end_at, OLD.auction_start_at, OLD.auction_start_price,
    OLD.reserve_price, OLD.increment_step, OLD.decrement_rate,
    OLD.decrement_interval_minutes, OLD.current_dutch_price,
    OLD.dutch_floor_price, OLD.barter_enabled, OLD.sku
  ) THEN
    RETURN NEW;
  END IF;

  IF OLD.status IN ('sold', 'exchanged', 'reserved', 'pending_auction_payment')
    OR EXISTS (
      SELECT 1
      FROM public.orders AS orders
      WHERE orders.listing_id = OLD.id
        AND orders.status NOT IN ('refunded', 'payment_expired')
    ) THEN
    RAISE EXCEPTION 'This product cannot be edited while it has an active or completed order.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.bids WHERE listing_id = OLD.id) THEN
    RAISE EXCEPTION 'This auction cannot be edited after a bid has been placed.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_seller_listing_edits ON public.listings;
CREATE TRIGGER guard_seller_listing_edits
  BEFORE UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_seller_listing_edits();

UPDATE public.listings
SET moderation_status = 'approved',
    status = CASE WHEN status = 'draft' THEN 'active' ELSE status END,
    moderation_note = NULL,
    moderated_by = NULL,
    moderated_at = NULL,
    moderation_hidden_until = NULL
WHERE moderation_status = 'pending_review';
