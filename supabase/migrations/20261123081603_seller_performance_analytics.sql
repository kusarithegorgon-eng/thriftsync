CREATE OR REPLACE FUNCTION public.seller_dashboard_summary()
RETURNS TABLE(gross_sales numeric, order_count bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to view seller totals.';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(sum(o.amount) FILTER (WHERE o.status = 'completed'), 0)::numeric,
    count(o.id)::bigint
  FROM public.orders AS o
  JOIN public.boutiques AS b ON b.id = o.boutique_id
  WHERE b.seller_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.seller_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_dashboard_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.seller_dashboard_analytics()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seller_id uuid := auth.uid();
  v_completed_sales numeric;
  v_order_count bigint;
  v_completed_order_count bigint;
  v_eligible_order_count bigint;
  v_completion_rate numeric;
  v_category_sales jsonb;
  v_inventory_status jsonb;
  v_total_views bigint;
  v_unique_buyers bigint;
  v_wishlist_saves bigint;
BEGIN
  IF v_seller_id IS NULL THEN
    RAISE EXCEPTION 'Sign in to view seller analytics.';
  END IF;

  SELECT
    COALESCE(sum(o.amount) FILTER (WHERE o.status = 'completed'), 0),
    count(o.id),
    count(o.id) FILTER (WHERE o.status = 'completed'),
    count(o.id) FILTER (
      WHERE o.status NOT IN ('cancelled', 'payment_expired', 'pending_payment')
    )
  INTO
    v_completed_sales, v_order_count, v_completed_order_count, v_eligible_order_count
  FROM public.orders AS o
  JOIN public.boutiques AS b ON b.id = o.boutique_id
  WHERE b.seller_id = v_seller_id;

  v_completion_rate := CASE
    WHEN v_eligible_order_count = 0 THEN 0
    ELSE round(v_completed_order_count::numeric * 100 / v_eligible_order_count, 1)
  END;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'category', category_name,
      'completed_orders', completed_orders,
      'completed_sales', completed_sales
    )
    ORDER BY completed_sales DESC, completed_orders DESC, category_name
  ), '[]'::jsonb)
  INTO v_category_sales
  FROM (
    SELECT
      COALESCE(NULLIF(btrim(l.category), ''), 'Uncategorized') AS category_name,
      count(o.id)::bigint AS completed_orders,
      COALESCE(sum(o.amount), 0)::numeric AS completed_sales
    FROM public.orders AS o
    JOIN public.boutiques AS b ON b.id = o.boutique_id
    JOIN public.listings AS l ON l.id = o.listing_id
    WHERE b.seller_id = v_seller_id AND o.status = 'completed'
    GROUP BY COALESCE(NULLIF(btrim(l.category), ''), 'Uncategorized')
    ORDER BY completed_sales DESC, completed_orders DESC, category_name
    LIMIT 5
  ) AS category_rows;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object('status', status, 'count', listing_count)
    ORDER BY status
  ), '[]'::jsonb)
  INTO v_inventory_status
  FROM (
    SELECT l.status, count(*)::bigint AS listing_count
    FROM public.listings AS l
    JOIN public.boutiques AS b ON b.id = l.boutique_id
    WHERE b.seller_id = v_seller_id
    GROUP BY l.status
  ) AS inventory_rows;

  SELECT COALESCE(sum(l.views), 0)
  INTO v_total_views
  FROM public.listings AS l
  JOIN public.boutiques AS b ON b.id = l.boutique_id
  WHERE b.seller_id = v_seller_id;

  SELECT count(DISTINCT o.buyer_id)
  INTO v_unique_buyers
  FROM public.orders AS o
  JOIN public.boutiques AS b ON b.id = o.boutique_id
  WHERE b.seller_id = v_seller_id AND o.status = 'completed';

  SELECT count(*)::bigint
  INTO v_wishlist_saves
  FROM public.wishlists AS w
  JOIN public.listings AS l ON l.id = w.listing_id
  JOIN public.boutiques AS b ON b.id = l.boutique_id
  WHERE b.seller_id = v_seller_id;

  RETURN jsonb_build_object(
    'completed_sales', v_completed_sales,
    'order_count', v_order_count,
    'completed_order_count', v_completed_order_count,
    'completion_rate', v_completion_rate,
    'category_sales', v_category_sales,
    'inventory_status', v_inventory_status,
    'buyer_engagement', jsonb_build_object(
      'total_views', v_total_views,
      'unique_buyers', v_unique_buyers,
      'wishlist_saves', v_wishlist_saves
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.seller_dashboard_analytics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seller_dashboard_analytics() TO authenticated;
