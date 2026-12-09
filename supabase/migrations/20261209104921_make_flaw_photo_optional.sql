CREATE OR REPLACE FUNCTION public.validate_listing_completeness()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_required_angles text[] := ARRAY['front', 'back'];
  v_angle text;
  v_check_photos boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NULLIF(btrim(NEW.title), '') IS NULL
    OR NULLIF(btrim(COALESCE(NEW.description, '')), '') IS NULL
    OR NEW.price IS NULL OR NEW.price <= 0
    OR NULLIF(btrim(COALESCE(NEW.category, '')), '') IS NULL
    OR NEW.condition_grade IS NULL
    OR NEW.seller_photo_attested_at IS NULL
    OR char_length(btrim(COALESCE(NEW.defect_disclosure, ''))) < 5
    OR char_length(NEW.defect_disclosure) > 2000 THEN
    RAISE EXCEPTION 'Complete the title, description, category, price, condition, and defect disclosure before submitting this listing.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_check_photos := true;
  ELSE
    v_check_photos := NEW.images IS DISTINCT FROM OLD.images
      OR NEW.image_metadata IS DISTINCT FROM OLD.image_metadata;
  END IF;

  IF v_check_photos THEN
    IF cardinality(NEW.images) < 2 OR jsonb_typeof(NEW.image_metadata) <> 'array' THEN
      RAISE EXCEPTION 'Upload front and back product photos with their angle metadata.';
    END IF;

    FOREACH v_angle IN ARRAY v_required_angles LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(NEW.image_metadata) AS images(image_row)
        WHERE image_row->>'angle' = v_angle
          AND image_row->>'url' = ANY(NEW.images)
      ) THEN
        RAISE EXCEPTION 'Product photos must include matching front and back angles.';
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;
