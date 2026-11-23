import { useEffect, useState, useCallback } from 'react';
import { Gavel, Heart, BadgeCheck, MapPin, MessageCircle, Shield, Truck, Leaf, ChevronRight, AlertCircle, TrendingDown, Zap, ArrowLeftRight } from 'lucide-react';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { useCart } from '@/lib/cart';
import { supabase, type Listing, type Boutique, type PublicBid, type ListingWithBoutique, type ImageMetadata, type BidResult, type Order, type ReportCategory } from '@/lib/supabase';
import { formatPrice, formatPriceDetailed, formatCountdown, isAuctionActive, formatTimeAgo, cn, getMinNextBid, getIncrementTierLabel, computeDutchPrice, getNextDropTime } from '@/lib/utils';
import { ListingCard } from '@/components/ListingCard';
import { ReportSubmissionModal } from '@/components/ReportSubmissionModal';

export function ListingDetailPage({ listingId }: { listingId: string }) {
  const { navigate } = useRouter();
  const { user } = useAuth();
  const { addToCart, buyNow } = useCart();

  const [listing, setListing] = useState<Listing | null>(null);
  const [boutique, setBoutique] = useState<Boutique | null>(null);
  const [bids, setBids] = useState<PublicBid[]>([]);
  const [relatedListings, setRelatedListings] = useState<ListingWithBoutique[]>([]);
  const [personalizedRecommendations, setPersonalizedRecommendations] = useState(false);
  const [recommendationError, setRecommendationError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedImage, setSelectedImage] = useState(0);
  const [bidAmount, setBidAmount] = useState('');
  const [bidError, setBidError] = useState<string | null>(null);
  const [bidSuccess, setBidSuccess] = useState(false);
  const [bidding, setBidding] = useState(false);
  const [bidLiveStatus, setBidLiveStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [bidFeedError, setBidFeedError] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState('');
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportCategory, setReportCategory] = useState<ReportCategory>('stolen_goods');
  const [userOrderForListing, setUserOrderForListing] = useState<Order | null>(null);
  const [dutchPrice, setDutchPrice] = useState<number | null>(null);
  const [nextDropIn, setNextDropIn] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  const loadAuctionBids = useCallback(async () => {
    const { data, error } = await supabase
      .from('public_auction_bids')
      .select('*')
      .eq('listing_id', listingId)
      .order('amount', { ascending: false })
      .order('created_at', { ascending: true });
    if (error) {
      setBidFeedError(`Could not refresh bids: ${error.message}`);
      return;
    }
    setBidFeedError(null);
    setBids((data as PublicBid[]) || []);
  }, [listingId]);

  const loadListing = useCallback(async () => {
    setLoading(true);
    setRecommendationError(null);
    const { data: listingData } = await supabase
      .from('listings')
      .select('*')
      .eq('id', listingId)
      .maybeSingle();

    if (!listingData) {
      setLoading(false);
      return;
    }

    setListing(listingData as Listing);

    await supabase
      .from('listings')
      .update({ views: (listingData as Listing).views + 1 })
      .eq('id', listingId);
    if (user?.id) {
      const { error: historyError } = await supabase.rpc('record_recently_viewed_listing', {
        p_listing_id: listingId,
      });
      if (historyError) {
        setRecommendationError(`Could not save your recent-view history: ${historyError.message}`);
      }
    }

    const { data: boutiqueData } = await supabase
      .from('boutiques')
      .select('*')
      .eq('id', (listingData as Listing).boutique_id)
      .maybeSingle();
    setBoutique(boutiqueData as Boutique);

    await loadAuctionBids();

    const { data: candidates, error: candidateError } = await supabase
      .from('listings')
      .select('*, boutiques(id, name, slug, logo_url, seller_id, seller_rating_avg, seller_rating_count)')
      .eq('status', 'active')
      .eq('moderation_status', 'approved')
      .neq('id', listingId)
      .order('views', { ascending: false })
      .limit(80);
    if (candidateError) {
      setRecommendationError(`Could not load item suggestions: ${candidateError.message}`);
      setRelatedListings([]);
      setLoading(false);
      return;
    }

    let buyerPreferences: {
      category: string | null;
      era: string | null;
      condition_grade: Listing['condition_grade'];
      price: number;
    }[] = [];
    if (user?.id) {
      const [{ data: wishlist, error: wishlistError }, { data: recentViews, error: recentViewsError }] = await Promise.all([
        supabase
        .from('wishlists')
        .select('listing_id')
        .eq('user_id', user.id)
        .limit(50),
        supabase
          .from('recently_viewed_listings')
          .select('listing_id')
          .eq('user_id', user.id)
          .order('viewed_at', { ascending: false })
          .limit(50),
      ]);
      if (wishlistError) {
        setRecommendationError(`Could not personalize suggestions: ${wishlistError.message}`);
      }
      if (recentViewsError) {
        setRecommendationError(`Could not load recently viewed preferences: ${recentViewsError.message}`);
      }
      const preferenceIds = [...new Set([
        ...(wishlist || []).map((item) => item.listing_id),
        ...(recentViews || []).map((item) => item.listing_id),
      ])];
      if (preferenceIds.length > 0) {
        const { data: preferenceListings, error: preferenceError } = await supabase
          .from('listings')
          .select('category, era, condition_grade, price')
          .in('id', preferenceIds);
        if (preferenceError) {
          setRecommendationError(`Could not load your product preferences: ${preferenceError.message}`);
        } else {
          buyerPreferences = preferenceListings || [];
        }
      }
    }

    const currentListing = listingData as Listing;
    const conditionOrder: NonNullable<Listing['condition_grade']>[] = ['Mint', 'Excellent', 'Good', 'Fair', 'Distressed'];
    const ranked = ((candidates || []) as ListingWithBoutique[])
      .map((candidate) => {
        let score = 0;
        if (currentListing.category && candidate.category === currentListing.category) score += 4;
        if (currentListing.era && candidate.era === currentListing.era) score += 1;
        if (currentListing.condition_grade && candidate.condition_grade) {
          const currentCondition = conditionOrder.indexOf(currentListing.condition_grade);
          const candidateCondition = conditionOrder.indexOf(candidate.condition_grade);
          const conditionDistance = Math.abs(currentCondition - candidateCondition);
          score += conditionDistance === 0 ? 2 : conditionDistance === 1 ? 1 : 0;
        }
        if (currentListing.price > 0 && candidate.price > 0) {
          const priceDifference = Math.abs(candidate.price - currentListing.price) / currentListing.price;
          score += priceDifference <= 0.15 ? 3 : priceDifference <= 0.35 ? 2 : priceDifference <= 0.6 ? 1 : 0;
        }
        if (buyerPreferences.length > 0) {
          const preferenceScore = buyerPreferences.reduce((sum, preference) => {
            let matchScore = 0;
            if (preference.category && candidate.category === preference.category) matchScore += 3;
            if (preference.era && candidate.era === preference.era) matchScore += 1;
            if (preference.condition_grade && candidate.condition_grade === preference.condition_grade) matchScore += 1;
            if (preference.price > 0 && candidate.price > 0) {
              const difference = Math.abs(candidate.price - preference.price) / preference.price;
              if (difference <= 0.25) matchScore += 1;
            }
            return sum + matchScore;
          }, 0);
          score += preferenceScore / buyerPreferences.length;
        }
        score += Math.min(candidate.views || 0, 1000) / 1000;
        return { candidate, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((entry) => entry.candidate);
    setPersonalizedRecommendations(buyerPreferences.length > 0);
    setRelatedListings(ranked);

    setLoading(false);
  }, [listingId, loadAuctionBids, user?.id]);

  useEffect(() => {
    loadListing();
  }, [loadListing]);

  const isEnglishAuction = listing?.listing_type === 'auction' && listing.auction_mode === 'ENGLISH';

  useEffect(() => {
    if (!isEnglishAuction) return;

    let active = true;
    let subscribed = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    setBidLiveStatus('connecting');
    const channel = supabase
      .channel(`auction-bid-feed-${listingId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'auction_bid_feed',
        filter: `listing_id=eq.${listingId}`,
      }, () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { void loadAuctionBids(); }, 100);
      })
      .subscribe((status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          subscribed = true;
          setBidLiveStatus('live');
          void loadAuctionBids();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          subscribed = false;
          setBidLiveStatus('offline');
        }
      });
    const fallbackRefresh = setInterval(() => {
      if (!subscribed) void loadAuctionBids();
    }, 15000);

    return () => {
      active = false;
      if (refreshTimer) clearTimeout(refreshTimer);
      clearInterval(fallbackRefresh);
      void supabase.removeChannel(channel);
    };
  }, [isEnglishAuction, listingId, loadAuctionBids]);

  useEffect(() => {
    const currentUserId = user?.id;
    if (!currentUserId || !listingId) {
      setUserOrderForListing(null);
      return;
    }

    async function loadUserOrder() {
      const { data } = await supabase
        .from('orders')
        .select('*')
        .eq('buyer_id', currentUserId)
        .eq('listing_id', listingId)
        .order('created_at', { ascending: false })
        .limit(1);

      const latestOrder = (data as Order[] | null)?.[0] ?? null;
      setUserOrderForListing(latestOrder);
    }

    loadUserOrder();
  }, [listingId, user]);

  // Countdown timer for English auctions
  useEffect(() => {
    if (listing?.auction_end_at && listing.listing_type === 'auction') {
      const update = () => setTimeLeft(formatCountdown(listing.auction_end_at!));
      update();
      const interval = setInterval(update, 1000);
      return () => clearInterval(interval);
    }
  }, [listing]);

  // Dutch auction live price decay
  useEffect(() => {
    if (!listing || listing.listing_type !== 'auction' || listing.auction_mode !== 'DUTCH') return;
    if (!listing.auction_start_price || !listing.dutch_floor_price || !listing.decrement_rate) return;

    const update = () => {
      const computed = computeDutchPrice(
        listing.auction_start_price!,
        listing.dutch_floor_price!,
        listing.decrement_rate!,
        listing.decrement_interval_minutes,
        listing.auction_start_at || listing.created_at,
      );
      setDutchPrice(computed);

      const nextDrop = getNextDropTime(
        listing.decrement_interval_minutes,
        listing.auction_start_at || listing.created_at,
      );
      if (nextDrop) {
        const diff = nextDrop.getTime() - Date.now();
        if (diff > 0) {
          const mins = Math.floor(diff / 60000);
          const secs = Math.floor((diff % 60000) / 1000);
          setNextDropIn(`${mins}m ${secs}s`);
        } else {
          setNextDropIn('Dropping now...');
        }
      }
    };

    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [listing]);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="grid lg:grid-cols-2 gap-8">
          <div className="aspect-[4/5] skeleton rounded-2xl" />
          <div className="space-y-4">
            <div className="h-6 w-1/4 skeleton rounded" />
            <div className="h-8 w-3/4 skeleton rounded" />
            <div className="h-6 w-1/3 skeleton rounded" />
            <div className="h-32 w-full skeleton rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!listing) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-20 text-center">
        <p className="text-ink-500 mb-4">This listing could not be found.</p>
        <button onClick={() => navigate({ name: 'browse' })} className="btn-primary">Back to Browse</button>
      </div>
    );
  }

  const isAuction = listing.listing_type === 'auction';
  const isDutch = isAuction && listing.auction_mode === 'DUTCH';
  const auctionActive = isAuctionActive(listing);
  const currentBid = bids.length > 0 ? Number(bids[0].amount) : Number(listing.price);
  const minNextBid = getMinNextBid(currentBid, listing.increment_step);
  const incrementLabel = getIncrementTierLabel(currentBid);

  // Image metadata with structured angle/flaw info
  const imageMeta: ImageMetadata[] = listing.image_metadata || [];
  const allImages = imageMeta.length > 0
    ? imageMeta
    : (listing.images || []).map((url, i) => ({ url, angle: i === 0 ? 'front' : 'other', is_flaw: false } as ImageMetadata));

  const flawImages = allImages.filter((img) => img.is_flaw || img.angle === 'flaw');

  const displayPrice: number = isDutch && dutchPrice !== null ? dutchPrice : (isDutch ? Number(listing.current_dutch_price ?? listing.auction_start_price ?? listing.price) : Number(listing.price));
  const fraudReportEligible = Boolean(
    userOrderForListing && ['escrow_held', 'in_escrow', 'shipped', 'delivered'].includes(userOrderForListing.status),
  );

  async function handleBid(e: React.FormEvent) {
    e.preventDefault();
    setBidError(null);
    setBidSuccess(false);

    if (!user) {
      navigate({ name: 'auth' });
      return;
    }

    const amount = parseFloat(bidAmount);
    if (isNaN(amount)) {
      setBidError('Enter a valid bid amount');
      return;
    }

    setBidding(true);

    const { data: bidRows, error } = await supabase.rpc('place_bid', {
      p_listing_id: listingId,
      p_bidder_id: user.id,
      p_bid_amount: amount,
    });
    if (error) {
      setBidError(error.message);
      await loadAuctionBids();
      setBidding(false);
      return;
    }
    const result = bidRows?.[0] as BidResult | undefined;
    if (!result?.success) {
      setBidError(result?.message || 'Bid failed.');
      await loadAuctionBids();
      setBidding(false);
      return;
    }
    setBidSuccess(true);
    setBidAmount('');

    await loadAuctionBids();
    setBidding(false);
  }

  async function handleClaimDutch() {
    if (!user) {
      navigate({ name: 'auth' });
      return;
    }

    setClaiming(true);
    setClaimError(null);

    const { data, error } = await supabase.rpc('claim_dutch_auction', {
      p_listing_id: listingId,
    });
    if (error) {
      setClaimError(error.message);
      setClaiming(false);
      return;
    }
    const result = data?.[0];
    if (result?.success) {
      navigate({ name: 'orders' });
    } else {
      setClaimError(result?.error || 'Failed to claim item');
    }
    setClaiming(false);
  }

  function handleBuyNow() {
    if (!user) {
      navigate({ name: 'auth' });
      return;
    }
    if (!listing || !boutique || listing.listing_type !== 'fixed' || listing.status !== 'active') return;
    buyNow({
      ...listing,
      boutiques: {
        id: boutique.id,
        name: boutique.name,
        slug: boutique.slug,
        logo_url: boutique.logo_url,
        seller_id: boutique.seller_id,
        seller_rating_avg: boutique.seller_rating_avg,
        seller_rating_count: boutique.seller_rating_count,
      },
    });
    navigate({ name: 'checkout' });
  }

  function handleMakeTradeOffer() {
    if (!user) {
      navigate({ name: 'auth' });
      return;
    }
    navigate({ name: 'trades', listingId: listing!.id });
  }

  function handleAddToCart() {
    if (!user) {
      navigate({ name: 'auth' });
      return;
    }
    if (!listing) return;
    addToCart({
      ...listing,
      boutiques: boutique ? {
        id: boutique.id,
        name: boutique.name,
        slug: boutique.slug,
        logo_url: boutique.logo_url,
        seller_id: boutique.seller_id,
        seller_rating_avg: boutique.seller_rating_avg,
        seller_rating_count: boutique.seller_rating_count,
      } : null,
    });
    navigate({ name: 'cart' });
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 animate-fade-in">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-xs text-ink-500 mb-6">
        <button onClick={() => navigate({ name: 'home' })} className="hover:text-ink-900">Home</button>
        <ChevronRight className="w-3 h-3" />
        <button onClick={() => navigate({ name: 'browse' })} className="hover:text-ink-900">Browse</button>
        {listing.category && (
          <>
            <ChevronRight className="w-3 h-3" />
            <button onClick={() => navigate({ name: 'browse', category: listing.category! })} className="hover:text-ink-900">{listing.category}</button>
          </>
        )}
        <ChevronRight className="w-3 h-3" />
        <span className="text-ink-700 truncate max-w-[200px]">{listing.title}</span>
      </div>

      <div className="grid lg:grid-cols-2 gap-8 lg:gap-12">
        {/* Images */}
        <div>
          <div className="aspect-[4/5] rounded-2xl overflow-hidden bg-ink-100 mb-3">
            {allImages.length > 0 ? (
              <img src={allImages[selectedImage]?.url || allImages[0].url} alt={listing.title} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-ink-300">
                <Gavel className="w-16 h-16" />
              </div>
            )}
          </div>

          {/* Angle labels on thumbnails */}
          {allImages.length > 1 && (
            <div className="flex gap-2 overflow-x-auto no-scrollbar">
              {allImages.map((img, i) => (
                <button
                  key={i}
                  onClick={() => setSelectedImage(i)}
                  className={cn(
                    'w-20 h-24 rounded-lg overflow-hidden shrink-0 border-2 transition-colors relative',
                    selectedImage === i ? 'border-ink-900' : 'border-transparent',
                  )}
                >
                  <img src={img.url} alt={img.angle} className="w-full h-full object-cover" />
                  <span className={cn(
                    'absolute bottom-0 left-0 right-0 px-1 py-0.5 text-[9px] font-medium text-center',
                    img.is_flaw ? 'bg-terracotta-500/80 text-white' : 'bg-ink-900/60 text-white',
                  )}>
                    {img.angle}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Flaw photos callout */}
          {flawImages.length > 0 && (
            <div className="mt-3 p-3 rounded-lg bg-terracotta-50 border border-terracotta-200">
              <p className="text-xs font-medium text-terracotta-700 flex items-center gap-1.5 mb-1">
                <AlertCircle className="w-3.5 h-3.5" /> Flaw / Condition Photos
              </p>
              <p className="text-xs text-terracotta-600">
                {flawImages.length} photo{flawImages.length !== 1 ? 's' : ''} documenting condition for vintage grading. {flawImages.map((f) => f.caption).filter(Boolean).join('; ')}
              </p>
            </div>
          )}
        </div>

        {/* Details */}
        <div>
          {/* Boutique link */}
          {boutique && (
            <button
              onClick={() => navigate({ name: 'boutique', slug: boutique.slug })}
              className="flex items-center gap-2 mb-4 group"
            >
              {boutique.logo_url ? (
                <img src={boutique.logo_url} alt="" className="w-8 h-8 rounded-full object-cover" />
              ) : (
                <div className="w-8 h-8 rounded-full bg-sage-500 flex items-center justify-center text-cream text-xs font-bold">
                  {boutique.name.charAt(0)}
                </div>
              )}
              <div className="text-left">
                <p className="text-sm font-medium text-ink-900 group-hover:text-terracotta-600 transition-colors">{boutique.name}</p>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gold-600 font-medium">★ {Number(boutique.seller_rating_avg).toFixed(1)}</span>
                  <span className="text-xs text-ink-400">({boutique.seller_rating_count} verified reviews)</span>
                  {boutique.barangay && (
                    <span className="text-xs text-ink-400 flex items-center gap-0.5">
                      <MapPin className="w-3 h-3" />{boutique.barangay}, Cebu
                    </span>
                  )}
                  {boutique.pickup_available && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sage-50 text-sage-700 font-medium">Pickup available</span>
                  )}
                </div>
              </div>
            </button>
          )}

          {/* Title and badges */}
          <div className="flex items-start justify-between gap-3 mb-3">
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink-900 leading-tight">{listing.title}</h1>
            <button className="p-2 rounded-lg hover:bg-ink-100 transition-colors shrink-0">
              <Heart className="w-5 h-5 text-ink-600" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-5">
            {isAuction && (
              <span className={cn(
                'badge border',
                isDutch
                  ? 'bg-ink-900 text-cream border-ink-900'
                  : 'bg-terracotta-50 text-terracotta-700 border-terracotta-200',
              )}>
                {isDutch ? <><TrendingDown className="w-3 h-3" /> Dutch Auction</> : <><Gavel className="w-3 h-3" /> Live Auction</>}
              </span>
            )}
            {listing.coa_verified && (
              <span className="badge bg-sage-50 text-sage-700 border border-sage-200">
                <BadgeCheck className="w-3 h-3" /> Certificate of Authenticity
              </span>
            )}
            {listing.condition_grade && (
              <span className="badge bg-ink-50 text-ink-700 border border-ink-200">
                {listing.condition_grade} Condition
              </span>
            )}
            {listing.sku && (
              <span className="text-xs text-ink-400 font-mono">SKU: {listing.sku}</span>
            )}
            {listing.barter_enabled && listing.status === 'active' && listing.listing_type === 'fixed' && (
              <span className="badge border border-sage-200 bg-sage-50 text-sage-700">
                <ArrowLeftRight className="h-3 w-3" /> Open to barter
              </span>
            )}
          </div>
          {listing.defect_disclosure && (
            <div className="mb-5 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-xs font-semibold text-amber-900">Seller’s defect disclosure</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-amber-900">{listing.defect_disclosure}</p>
            </div>
          )}

          {/* Price / Bid section */}
          <div className="card p-5 mb-5">
            {isAuction && !isDutch ? (
              <>
                {/* English Auction */}
                <div className="flex items-end justify-between mb-4">
                  <div>
                    <p className="text-xs text-ink-500 uppercase tracking-wide mb-1">
                      {bids.length > 0 ? 'Current Bid' : 'Starting Bid'}
                    </p>
                    <p className="font-serif text-3xl font-bold text-ink-900">{formatPrice(currentBid)}</p>
                    <p className="text-xs text-ink-500 mt-1">
                      {bids.length} bid{bids.length !== 1 ? 's' : ''}
                    </p>
                    <p aria-live="polite" className="mt-1 flex items-center gap-1.5 text-[10px] text-ink-500">
                      <span className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        bidLiveStatus === 'live' ? 'bg-sage-500' : 'bg-gold-500',
                      )} />
                      {bidLiveStatus === 'live' ? 'Live bid updates' : bidLiveStatus === 'offline' ? 'Reconnecting; auto-refreshing' : 'Connecting to live bids…'}
                    </p>
                    {bidFeedError && (
                      <p role="status" className="mt-1 max-w-xs text-[10px] text-terracotta-600">{bidFeedError}</p>
                    )}
                  </div>
                  <div className={cn('text-right', auctionActive ? '' : 'opacity-50')}>
                    <p className="text-xs text-ink-500 uppercase tracking-wide mb-1">Time Left</p>
                    <p className={cn(
                      'font-mono text-lg font-semibold',
                      auctionActive && timeLeft.includes('h') && !timeLeft.startsWith('0') ? 'text-ink-900' : auctionActive ? 'text-terracotta-600' : 'text-ink-500',
                    )}>
                      {auctionActive ? timeLeft : 'Auction Ended'}
                    </p>
                  </div>
                </div>

                {auctionActive && (
                  <form onSubmit={handleBid} className="space-y-3">
                    <div>
                      <label className="text-xs text-ink-500 mb-1 block">
                        Your maximum bid <span className="font-medium text-ink-900">({formatPriceDetailed(minNextBid)} minimum)</span>
                      </label>
                      <p className="text-[10px] text-ink-400 mb-2">
                        {incrementLabel} The system will raise your bid only as needed, up to your maximum.
                      </p>
                      <div className="flex gap-2">
                        <div className="relative flex-1">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">₱</span>
                          <input
                            type="number"
                            step="0.01"
                            min={minNextBid}
                            value={bidAmount}
                            onChange={(e) => setBidAmount(e.target.value)}
                            placeholder={minNextBid.toFixed(2)}
                            className="input-field pl-7"
                          />
                        </div>
                        <button type="submit" disabled={bidding} className="btn-terracotta px-6">
                          {bidding ? 'Saving...' : 'Set Maximum'}
                        </button>
                      </div>
                    </div>
                    {bidError && (
                      <p className="text-xs text-terracotta-600 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3" />{bidError}
                      </p>
                    )}
                    {bidSuccess && (
                      <p className="text-xs text-sage-600 flex items-center gap-1">
                        <BadgeCheck className="w-3 h-3" /> Your maximum bid is active.
                      </p>
                    )}
                  </form>
                )}

                <p className="mt-3 text-[10px] leading-relaxed text-ink-500">
                  Winning bids are binding. The winner must pay through PayMongo within 24 hours; the seller can cancel only before the first bid.
                </p>
                {listing.reserve_price && (
                  <p className="text-xs text-ink-500 mt-3">
                    {currentBid >= Number(listing.reserve_price)
                      ? 'Reserve price met'
                      : 'Reserve price not yet met'}
                  </p>
                )}
                {!auctionActive && (
                  <div className="mt-4 rounded-lg border border-ink-200 bg-ink-50 p-3">
                    <p className="text-xs text-ink-600">
                      Final results are processed automatically. If you won, you'll receive an in-app notification and your order will appear in My Orders.
                    </p>
                    <button
                      type="button"
                      onClick={() => navigate({ name: 'orders' })}
                      className="mt-2 text-xs font-medium text-terracotta-700 hover:text-terracotta-800"
                    >
                      Check My Orders for the result
                    </button>
                  </div>
                )}
              </>
            ) : isAuction && isDutch ? (
              <>
                {/* Dutch Auction */}
                <div className="flex items-end justify-between mb-4">
                  <div>
                    <p className="text-xs text-ink-500 uppercase tracking-wide mb-1 flex items-center gap-1">
                      <TrendingDown className="w-3 h-3" /> Current Price
                    </p>
                    <p className="font-serif text-3xl font-bold text-ink-900">{formatPrice(displayPrice)}</p>
                    <p className="text-xs text-ink-500 mt-1">
                      Started at {formatPrice(Number(listing.auction_start_price))}
                      {listing.dutch_floor_price && ` · Floor: ${formatPrice(Number(listing.dutch_floor_price))}`}
                    </p>
                  </div>
                  <div className={cn('text-right', auctionActive ? '' : 'opacity-50')}>
                    <p className="text-xs text-ink-500 uppercase tracking-wide mb-1">Next Price Drop</p>
                    <p className={cn('font-mono text-lg font-semibold', auctionActive ? 'text-terracotta-600' : 'text-ink-500')}>
                      {auctionActive ? nextDropIn : 'Ended'}
                    </p>
                    {auctionActive && listing.decrement_rate && (
                      <p className="text-[10px] text-ink-400 mt-0.5">
                        Drops {listing.decrement_rate}% every {listing.decrement_interval_minutes}min
                      </p>
                    )}
                  </div>
                </div>

                {auctionActive && (
                  <div className="space-y-3">
                    <button
                      onClick={handleClaimDutch}
                      disabled={claiming}
                      className="w-full btn-terracotta py-3 flex items-center justify-center gap-2"
                    >
                      <Zap className="w-4 h-4" />
                      {claiming ? 'Claiming...' : `Claim Now — ${formatPrice(displayPrice)}`}
                    </button>
                    {claimError && (
                      <p className="text-xs text-terracotta-600 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3" />{claimError}
                      </p>
                    )}
                    <p className="text-[10px] text-ink-400 text-center">
                      First to claim wins. Pay through PayMongo within 24 hours; otherwise the order expires and the seller may relist the item.
                    </p>
                  </div>
                )}
              </>
            ) : (
              listing.status === 'active' ? (
                <div className="flex items-end justify-between">
                  <div>
                    <p className="text-xs text-ink-500 uppercase tracking-wide mb-1">Price</p>
                    <p className="font-serif text-3xl font-bold text-ink-900">{formatPrice(Number(listing.price))}</p>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={handleAddToCart} className="btn-secondary">Add to Cart</button>
                    <button onClick={handleBuyNow} className="btn-primary">Buy Now</button>
                  </div>
                </div>
              ) : (
                <div>
                  <p className="text-xs text-ink-500 uppercase tracking-wide mb-1">Price</p>
                  <p className="font-serif text-3xl font-bold text-ink-900">{formatPrice(Number(listing.price))}</p>
                  <p className="mt-2 text-sm text-ink-500">
                    {listing.status === 'exchanged'
                      ? 'This item has been exchanged.'
                      : listing.status === 'reserved'
                        ? 'This item is temporarily reserved while another buyer completes checkout.'
                        : 'This item is no longer available.'}
                  </p>
                </div>
              )
            )}
            {listing.barter_enabled
              && listing.status === 'active'
              && listing.listing_type === 'fixed'
              && boutique?.seller_id !== user?.id && (
                <div className="mt-4 border-t border-ink-100 pt-4">
                  <p className="mb-2 text-xs text-ink-500">
                    Offer one of your own barter-enabled listings in exchange. No cash top-ups.
                  </p>
                  <button
                    type="button"
                    onClick={handleMakeTradeOffer}
                    className="btn-secondary inline-flex items-center gap-2"
                  >
                    <ArrowLeftRight className="h-4 w-4" /> Make a barter offer
                  </button>
                </div>
              )}
          </div>

          {/* Trust badges */}
          <div className="grid grid-cols-3 gap-2 mb-5">
            <TrustItem icon={<Shield className="w-4 h-4" />} label="Escrow" />
            <TrustItem icon={<Truck className="w-4 h-4" />} label="Cebu Delivery" />
            <TrustItem icon={<Leaf className="w-4 h-4" />} label="Carbon Offset" />
          </div>

          {/* Description */}
          <div className="mb-5">
            <h3 className="text-sm font-medium text-ink-900 mb-2">Description</h3>
            <p className="text-sm text-ink-600 leading-relaxed">{listing.description}</p>
          </div>

          <div className="mb-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setReportCategory('illegal_item');
                setShowReportModal(true);
              }}
              className="btn-secondary text-xs px-3 py-2"
            >
              Report Listing
            </button>
            <button
              type="button"
              onClick={() => {
                setReportCategory('product_fraud');
                setShowReportModal(true);
              }}
              disabled={!fraudReportEligible}
              className="btn-terracotta text-xs px-3 py-2 disabled:opacity-40"
            >
              {fraudReportEligible ? 'Report Product Fraud' : 'Fraud Report Disabled'}
            </button>
          </div>

          {/* Specs */}
          <div className="card p-4 mb-5">
            <h3 className="text-sm font-medium text-ink-900 mb-3">Item Details</h3>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <SpecRow label="Era" value={listing.era} />
              <SpecRow label="Category" value={listing.category} />
              <SpecRow label="Material" value={listing.material} />
              <SpecRow label="Condition" value={listing.condition_grade} />
              <SpecRow label="Listing Type" value={isDutch ? 'Dutch Auction' : isAuction ? 'English Auction' : 'Fixed Price'} />
              <SpecRow label="SKU" value={listing.sku} />
            </div>
          </div>

          {/* Message seller */}
          <div className="mb-5">
            <button
              onClick={() => user ? navigate({ name: 'messages', listingId: listing.id }) : navigate({ name: 'auth' })}
              className="flex items-center gap-2 text-sm text-ink-600 transition-colors hover:text-ink-900 link-underline"
            >
              <MessageCircle className="w-4 h-4" />
              Message the seller securely
            </button>
          </div>
        </div>
      </div>

      {/* Bid history */}
      {isAuction && !isDutch && bids.length > 0 && (
        <div className="mt-12">
          <h2 className="font-serif text-xl font-bold text-ink-900 mb-4">Bid History</h2>
          <div className="card divide-y divide-ink-100">
            {bids.slice(0, 10).map((bid, i) => (
              <div key={bid.id} className="flex items-center justify-between p-3">
                <div className="flex items-center gap-3">
                  <div className={cn(
                    'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold',
                    bid.is_winning ? 'bg-terracotta-500 text-white' : 'bg-ink-100 text-ink-600',
                  )}>
                    {i + 1}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-ink-900">
                      {bid.bidder_label}{bid.is_winning ? ` · ${listing.status === 'sold' ? 'Winner' : auctionActive ? 'Highest Bidder' : 'Highest Bid'}` : ''}
                    </p>
                    <p className="text-xs text-ink-400">{formatTimeAgo(bid.created_at)}</p>
                  </div>
                </div>
                <p className="font-mono text-sm font-semibold text-ink-900">{formatPrice(Number(bid.amount))}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Related listings */}
      {recommendationError && <p role="status" className="mt-8 text-xs text-ink-500">{recommendationError}</p>}
      {relatedListings.length > 0 && (
        <div className="mt-12">
          <h2 className="font-serif text-xl font-bold text-ink-900 mb-4">
            {personalizedRecommendations ? 'Similar & Recommended for You' : 'Similar Items You May Like'}
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6">
            {relatedListings.map((item) => <ListingCard key={item.id} listing={item} />)}
          </div>
        </div>
      )}

      <ReportSubmissionModal
        open={showReportModal}
        onClose={() => setShowReportModal(false)}
        listingId={listing.id}
        sellerId={boutique?.seller_id ?? ''}
        orderId={userOrderForListing?.id ?? null}
        defaultCategory={reportCategory}
        title={reportCategory === 'product_fraud' ? 'Report Product Fraud' : 'Report Listing'}
        fraudEligible={fraudReportEligible}
      />
    </div>
  );
}

function TrustItem({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="flex items-center gap-2 p-2.5 rounded-lg bg-ink-50 text-ink-600">
      {icon}
      <span className="text-xs font-medium">{label}</span>
    </div>
  );
}

function SpecRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <p className="text-xs text-ink-400">{label}</p>
      <p className="text-sm font-medium text-ink-900">{value || '—'}</p>
    </div>
  );
}
