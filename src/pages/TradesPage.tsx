import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, BadgeCheck, CheckCircle2, Clock, MessageCircle, Package, Star } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useRouter } from '@/lib/router';
import {
  supabase,
  type Listing,
  type Profile,
  type TradeOfferWithItems,
} from '@/lib/supabase';
import { formatPrice, formatTimeAgo } from '@/lib/utils';

type BarterListing = Pick<Listing, 'id' | 'title' | 'images' | 'price' | 'barter_enabled' | 'status' | 'listing_type' | 'category' | 'era' | 'condition_grade'>;
type RequestedBarterListing = BarterListing & {
  boutiques: { seller_id: string } | { seller_id: string }[] | null;
};
type BarterPreference = Pick<Listing, 'category' | 'condition_grade' | 'price'>;
type TradePartnerProfile = Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'trade_rating_avg' | 'trade_rating_count' | 'kyc_status'>;
const CONDITION_RANK: Record<NonNullable<Listing['condition_grade']>, number> = {
  Distressed: 1, Fair: 2, Good: 3, Excellent: 4, Mint: 5,
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Awaiting response',
  ACCEPTED: 'Arrange the handover',
  SHIPPED_BY_PARTY_A: 'Waiting for the other seller',
  SHIPPED_BY_PARTY_B: 'Waiting for the other seller',
  REJECTED: 'Declined or expired',
  COMPLETED: 'Exchange completed',
  DISPUTED: 'Disputed',
};

export function TradesPage({ requestedListingId }: { requestedListingId?: string }) {
  const { user, loading: authLoading } = useAuth();
  const { navigate } = useRouter();
  const [offers, setOffers] = useState<TradeOfferWithItems[]>([]);
  const [partnerProfiles, setPartnerProfiles] = useState<Record<string, TradePartnerProfile>>({});
  const [myListings, setMyListings] = useState<BarterListing[]>([]);
  const [recommendedListings, setRecommendedListings] = useState<Listing[]>([]);
  const [requestedListing, setRequestedListing] = useState<RequestedBarterListing | null>(null);
  const [offeredListingId, setOfferedListingId] = useState('');
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadTrades = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    const [{ data: offerData, error: offersError }, { data: boutiques, error: boutiquesError }] = await Promise.all([
      supabase
        .from('trade_offers')
        .select('*, trade_items(*, listings(id, title, images, price)), trade_shipments(*), trade_reviews(*)')
        .or(`initiator_id.eq.${user.id},recipient_id.eq.${user.id}`)
        .order('created_at', { ascending: false }),
      supabase
        .from('boutiques')
        .select('id')
        .eq('seller_id', user.id),
    ]);

    if (offersError) {
      setError(`Could not load your trade offers: ${offersError.message}`);
      setLoading(false);
      return;
    }
    if (boutiquesError) {
      setError(`Could not load your boutique listings: ${boutiquesError.message}`);
      setLoading(false);
      return;
    }

    const loadedOffers = (offerData as TradeOfferWithItems[]) || [];
    setOffers(loadedOffers);
    const partnerIds = [...new Set(loadedOffers.map((offer) => (
      offer.initiator_id === user.id ? offer.recipient_id : offer.initiator_id
    )))];
    if (partnerIds.length > 0) {
      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url, trade_rating_avg, trade_rating_count, kyc_status')
        .in('id', partnerIds);
      if (profileError) {
        setPartnerProfiles({});
        setError(`Could not load trade partner profiles: ${profileError.message}`);
      } else {
        setPartnerProfiles(Object.fromEntries(
          ((profileData || []) as TradePartnerProfile[]).map((profile) => [profile.id, profile]),
        ));
      }
    } else {
      setPartnerProfiles({});
    }

    const boutiqueIds = (boutiques || []).map((boutique) => boutique.id);
    if (boutiqueIds.length === 0) {
      setMyListings([]);
      setRecommendedListings([]);
      setLoading(false);
      return;
    }

    const { data: listingData, error: listingsError } = await supabase
      .from('listings')
      .select('id, title, images, price, barter_enabled, status, listing_type, category, era, condition_grade')
      .in('boutique_id', boutiqueIds)
      .eq('status', 'active')
      .eq('moderation_status', 'approved')
      .eq('listing_type', 'fixed')
      .eq('barter_enabled', true)
      .order('created_at', { ascending: false });

    if (listingsError) {
      setError(`Could not load your available barter listings: ${listingsError.message}`);
    } else {
      const ownedListings = (listingData as BarterListing[]) || [];
      setMyListings(ownedListings);
      if (ownedListings.length > 0) {
        let wishlistPreferences: BarterPreference[] = [];
        const { data: wishlist, error: wishlistError } = await supabase
          .from('wishlists')
          .select('listing_id')
          .eq('user_id', user.id)
          .limit(50);
        if (wishlistError) {
          setError(`Could not load your barter preferences: ${wishlistError.message}`);
        } else if (wishlist?.length) {
          const { data: preferenceListings, error: preferenceError } = await supabase
            .from('listings')
            .select('category, condition_grade, price')
            .in('id', wishlist.map((entry) => entry.listing_id));
          if (preferenceError) {
            setError(`Could not load your saved-item preferences: ${preferenceError.message}`);
          } else {
            wishlistPreferences = (preferenceListings || []) as BarterPreference[];
          }
        }

        const { data: candidateData, error: candidateError } = await supabase
          .from('listings')
          .select('*, boutiques(id, name, slug, logo_url, seller_id, seller_rating_avg, seller_rating_count)')
          .eq('status', 'active')
          .eq('moderation_status', 'approved')
          .eq('listing_type', 'fixed')
          .eq('barter_enabled', true)
          .not('boutique_id', 'in', `(${boutiqueIds.join(',')})`)
          .limit(100);
        if (candidateError) {
          setError(`Could not load barter recommendations: ${candidateError.message}`);
          setRecommendedListings([]);
        } else {
          const candidates = (candidateData || []) as Listing[];
          const scored = candidates.map((candidate) => {
            const score = Math.max(...ownedListings.map((ownListing) => {
              let match = 0;
              if (ownListing.category && candidate.category === ownListing.category) match += 5;
              if (ownListing.era && candidate.era === ownListing.era) match += 1;
              const ownCondition = ownListing.condition_grade
                ? CONDITION_RANK[ownListing.condition_grade]
                : undefined;
              const candidateCondition = candidate.condition_grade
                ? CONDITION_RANK[candidate.condition_grade]
                : undefined;
              if (ownCondition && candidateCondition) {
                const conditionGap = Math.abs(ownCondition - candidateCondition);
                match += conditionGap === 0 ? 3 : conditionGap === 1 ? 2 : conditionGap === 2 ? 1 : 0;
              }
              const priceRatio = Number(candidate.price) / Math.max(Number(ownListing.price), 1);
              if (priceRatio >= 0.8 && priceRatio <= 1.25) match += 3;
              else if (priceRatio >= 0.5 && priceRatio <= 2) match += 1;
              return match;
            }));
            const preferenceScore = wishlistPreferences.reduce((sum, preference) => {
              let preferenceMatch = 0;
              if (preference.category && candidate.category === preference.category) preferenceMatch += 3;
              const preferenceRank = preference.condition_grade
                ? CONDITION_RANK[preference.condition_grade]
                : undefined;
              const candidateRank = candidate.condition_grade
                ? CONDITION_RANK[candidate.condition_grade]
                : undefined;
              if (preferenceRank && candidateRank) {
                const conditionGap = Math.abs(preferenceRank - candidateRank);
                preferenceMatch += conditionGap === 0 ? 2 : conditionGap === 1 ? 1 : 0;
              }
              const preferencePriceRatio = Number(candidate.price) / Math.max(Number(preference.price), 1);
              if (preferencePriceRatio >= 0.8 && preferencePriceRatio <= 1.25) preferenceMatch += 2;
              return sum + preferenceMatch;
            }, 0);
            return { candidate, score: score + preferenceScore };
          });
          setRecommendedListings(scored
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 6)
            .map((entry) => entry.candidate));
        }
      } else {
        setRecommendedListings([]);
      }
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (!authLoading) void loadTrades();
  }, [authLoading, loadTrades]);

  useEffect(() => {
    let cancelled = false;
    async function loadRequestedListing() {
      if (!requestedListingId) {
        setRequestedListing(null);
        return;
      }
      const { data, error: listingError } = await supabase
        .from('listings')
        .select('id, title, images, price, barter_enabled, status, listing_type, category, era, boutiques(seller_id)')
        .eq('id', requestedListingId)
        .maybeSingle();
      if (cancelled) return;
      if (listingError) {
        setError(`Could not load the requested listing: ${listingError.message}`);
        return;
      }
      setRequestedListing((data as RequestedBarterListing | null) ?? null);
    }
    void loadRequestedListing();
    return () => { cancelled = true; };
  }, [requestedListingId]);

  const availableOffers = useMemo(
    () => myListings.filter((listing) => listing.id !== requestedListingId),
    [myListings, requestedListingId],
  );
  const incomingOffers = offers.filter((offer) => offer.recipient_id === user?.id);
  const outgoingOffers = offers.filter((offer) => offer.initiator_id === user?.id);
  const requestedListingBoutique = Array.isArray(requestedListing?.boutiques)
    ? requestedListing.boutiques[0]
    : requestedListing?.boutiques;
  const isSellerOfRequestedListing = Boolean(
    user?.id && requestedListingBoutique?.seller_id === user.id,
  );

  async function submitOffer(event: React.FormEvent) {
    event.preventDefault();
    if (!requestedListingId || !offeredListingId) {
      setError('Choose an item from your boutique to offer.');
      return;
    }
    setActionLoading('create');
    setError(null);
    setSuccess(null);
    const { error: createError } = await supabase.rpc('create_trade_offer', {
      p_requested_listing_id: requestedListingId,
      p_offered_listing_id: offeredListingId,
    });
    if (createError) {
      setError(createError.message);
    } else {
      setSuccess('Your one-to-one barter offer was sent. It expires in 72 hours if the seller does not respond.');
      setOfferedListingId('');
      await loadTrades();
    }
    setActionLoading(null);
  }

  async function respond(offerId: string, action: 'accept' | 'reject' | 'cancel') {
    setActionLoading(offerId);
    setError(null);
    setSuccess(null);
    const { data, error: responseError } = await supabase.rpc('respond_to_trade_offer', {
      p_trade_offer_id: offerId,
      p_action: action,
    });
    if (responseError) {
      setError(responseError.message);
    } else {
      const status = data as string;
      setSuccess(status === 'REJECTED' && action === 'accept'
        ? 'This offer has expired and can no longer be accepted.'
        : action === 'accept'
          ? 'Offer accepted. Both items are reserved until both sellers confirm the handover.'
          : action === 'cancel' ? 'Your offer was cancelled.' : 'The offer was declined.');
      await loadTrades();
    }
    setActionLoading(null);
  }

  async function confirmExchange(offerId: string) {
    setActionLoading(offerId);
    setError(null);
    setSuccess(null);
    const { data, error: confirmError } = await supabase.rpc('confirm_trade_exchange', {
      p_trade_offer_id: offerId,
    });
    if (confirmError) {
      setError(confirmError.message);
    } else {
      const status = data as string;
      setSuccess(status === 'COMPLETED'
        ? 'Both sellers confirmed the exchange. The listings are now marked as exchanged.'
        : 'Your receipt is confirmed. The other seller must confirm before the trade is complete.');
      await loadTrades();
    }
    setActionLoading(null);
  }

  async function submitTradeReview(offerId: string, rating: number, body: string) {
    setActionLoading(offerId);
    setError(null);
    setSuccess(null);
    const { error: reviewError } = await supabase.rpc('submit_trade_review', {
      p_trade_offer_id: offerId,
      p_rating: rating,
      p_body: body,
    });
    if (reviewError) {
      setError(reviewError.message);
    } else {
      setSuccess('Your exchange review was submitted.');
      await loadTrades();
    }
    setActionLoading(null);
  }

  async function messageTradePartner(offerId: string) {
    setActionLoading(offerId);
    setError(null);
    const { data: conversationId, error: conversationError } = await supabase.rpc('get_or_create_trade_conversation', {
      p_trade_offer_id: offerId,
    });
    if (conversationError) {
      setError(conversationError.message);
    } else if (conversationId) {
      navigate({ name: 'messages', conversationId });
    } else {
      setError('Could not open a conversation for this trade.');
    }
    setActionLoading(null);
  }

  if (!authLoading && !user) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center">
        <ArrowLeftRight className="mx-auto mb-4 h-10 w-10 text-ink-300" />
        <p className="mb-4 text-ink-500">Sign in to make or manage barter offers.</p>
        <button onClick={() => navigate({ name: 'auth' })} className="btn-primary">Sign In</button>
      </div>
    );
  }

  const requestIsAvailable = Boolean(
    requestedListing
      && requestedListing.barter_enabled
      && requestedListing.status === 'active'
    && requestedListing.listing_type === 'fixed'
    && !isSellerOfRequestedListing,
  );

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl font-bold text-ink-900">My Trades</h1>
          <p className="mt-1 text-sm text-ink-500">Exchange one barter-enabled item for another. No cash top-ups.</p>
        </div>
        <button onClick={() => navigate({ name: 'browse' })} className="btn-secondary text-sm">Browse items</button>
      </div>

      {error && <p role="alert" className="mb-4 rounded-lg border border-terracotta-200 bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {success && <p role="status" className="mb-4 rounded-lg border border-sage-200 bg-sage-50 p-3 text-sm text-sage-700">{success}</p>}

      {requestedListingId && (
        <section className="card mb-8 p-5">
          <h2 className="mb-1 text-lg font-semibold text-ink-900">Make a barter offer</h2>
          {requestedListing ? (
            <p className="mb-4 text-sm text-ink-600">
              Requested item: <span className="font-medium text-ink-900">{requestedListing.title}</span>
            </p>
          ) : (
            <p className="mb-4 text-sm text-ink-500">Loading requested item…</p>
          )}
          {isSellerOfRequestedListing && requestedListing && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-ink-50 p-3 text-xs text-ink-600">
              <span>You are the seller of this item. Self-purchasing and self-bidding are disabled.</span>
              <button
                type="button"
                onClick={() => navigate({ name: 'sell', listingId: requestedListing.id })}
                className="font-medium text-ink-800 underline"
              >
                Edit Listing
              </button>
            </div>
          )}
          {requestedListing && !requestIsAvailable && (
            <p className="text-sm text-terracotta-700">This item is no longer available for barter.</p>
          )}
          {requestIsAvailable && availableOffers.length === 0 && (
            <p className="text-sm text-ink-500">
              You need an approved, active fixed-price listing with "Accept barter offers" enabled before you can make an offer.
            </p>
          )}
          {requestIsAvailable && availableOffers.length > 0 && (
            <form onSubmit={(event) => void submitOffer(event)} className="space-y-3">
              <label className="block text-xs font-medium text-ink-600" htmlFor="offered-listing">
                Choose one of your barter-enabled items
              </label>
              <select
                id="offered-listing"
                value={offeredListingId}
                onChange={(event) => setOfferedListingId(event.target.value)}
                className="input-field"
                required
              >
                <option value="">Select an item…</option>
                {availableOffers.map((listing) => (
                  <option key={listing.id} value={listing.id}>
                    {listing.title} — {formatPrice(Number(listing.price))}
                  </option>
                ))}
              </select>
              <button type="submit" className="btn-primary" disabled={actionLoading === 'create'}>
                {actionLoading === 'create' ? 'Sending offer…' : 'Send barter offer'}
              </button>
              <p className="text-xs text-ink-400">Offers expire after 72 hours. Sending an offer does not reserve either item.</p>
            </form>
          )}
        </section>
      )}

      {loading ? (
        <div className="card p-6 text-sm text-ink-500">Loading your trades…</div>
      ) : (
        <div className="space-y-8">
          <TradeSection
            title="Offers to you"
            offers={incomingOffers}
            currentUserId={user?.id || ''}
            partnerProfiles={partnerProfiles}
            actionLoading={actionLoading}
            onRespond={respond}
            onConfirm={confirmExchange}
            onReview={submitTradeReview}
            onMessage={messageTradePartner}
            onOpenProfile={(profileId) => navigate({ name: 'profile', id: profileId, returnTo: 'trades' })}
            onOpenListing={(listingId) => navigate({ name: 'listing', id: listingId, returnTo: 'trades' })}
          />
          <TradeSection
            title="Offers you sent"
            offers={outgoingOffers}
            currentUserId={user?.id || ''}
            partnerProfiles={partnerProfiles}
            actionLoading={actionLoading}
            onRespond={respond}
            onConfirm={confirmExchange}
            onReview={submitTradeReview}
            onMessage={messageTradePartner}
            onOpenProfile={(profileId) => navigate({ name: 'profile', id: profileId, returnTo: 'trades' })}
            onOpenListing={(listingId) => navigate({ name: 'listing', id: listingId, returnTo: 'trades' })}
          />
          {recommendedListings.length > 0 && (
            <section>
              <h2 className="mb-1 text-lg font-semibold text-ink-900">Suggested barter matches</h2>
              <p className="mb-3 text-xs text-ink-500">
                Matched by category, condition, estimated value, and categories/conditions from items you have saved.
              </p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {recommendedListings.map((listing) => (
                  <article key={listing.id} className="card overflow-hidden">
                    {listing.images[0] && <img src={listing.images[0]} alt="" className="h-36 w-full object-cover" />}
                    <div className="p-3">
                      <h3 className="truncate text-sm font-medium text-ink-900">{listing.title}</h3>
                      <p className="mt-1 text-xs text-ink-500">{formatPrice(Number(listing.price))}</p>
                      <button
                        type="button"
                        onClick={() => navigate({ name: 'trades', listingId: listing.id })}
                        className="btn-secondary mt-3 w-full text-xs"
                      >
                        Make an offer
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function TradeSection({
  title,
  offers,
  currentUserId,
  partnerProfiles,
  actionLoading,
  onRespond,
  onConfirm,
  onReview,
  onMessage,
  onOpenProfile,
  onOpenListing,
}: {
  title: string;
  offers: TradeOfferWithItems[];
  currentUserId: string;
  partnerProfiles: Record<string, TradePartnerProfile>;
  actionLoading: string | null;
  onRespond: (offerId: string, action: 'accept' | 'reject' | 'cancel') => void;
  onConfirm: (offerId: string) => void;
  onReview: (offerId: string, rating: number, body: string) => void;
  onMessage: (offerId: string) => void;
  onOpenProfile: (profileId: string) => void;
  onOpenListing: (listingId: string) => void;
}) {
  const [reviewRatings, setReviewRatings] = useState<Record<string, number>>({});
  const [reviewBodies, setReviewBodies] = useState<Record<string, string>>({});
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold text-ink-900">{title}</h2>
      {offers.length === 0 ? (
        <div className="card p-5 text-sm text-ink-500">No offers yet.</div>
      ) : (
        <div className="space-y-3">
          {offers.map((offer) => {
            const isIncoming = offer.recipient_id === currentUserId;
            const partnerId = isIncoming ? offer.initiator_id : offer.recipient_id;
            const partner = partnerProfiles[partnerId];
            const partnerName = partner?.display_name || 'ThriftSync member';
            const partnerHandle = partner?.username ? `@${partner.username}` : partnerName;
            const myShipment = offer.trade_shipments?.find((shipment) => shipment.recipient_id === currentUserId);
            const myReview = offer.trade_reviews?.find((review) => review.reviewer_id === currentUserId);
            const partnerReview = offer.trade_reviews?.find((review) => review.reviewee_id === currentUserId);
            const canConfirm = ['ACCEPTED', 'SHIPPED_BY_PARTY_A', 'SHIPPED_BY_PARTY_B'].includes(offer.status)
              && myShipment?.status === 'PENDING';
            const isBusy = actionLoading === offer.id;

            return (
              <article key={offer.id} className="card p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-900">
                      <ArrowLeftRight className="h-4 w-4 text-sage-600" />
                      {STATUS_LABELS[offer.status] || offer.status}
                    </span>
                    <p className="mt-1 flex items-center gap-1 text-xs text-ink-500">
                      {isIncoming ? 'From' : 'To'}
                      <button
                        type="button"
                        onClick={() => onOpenProfile(partnerId)}
                        className="font-medium text-ink-800 hover:text-terracotta-700 hover:underline"
                      >
                        {partnerHandle}
                      </button>
                      {partner && partner.trade_rating_count > 0 ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-gold-50 px-1.5 py-0.5 text-[10px] font-medium text-gold-700">
                          <Star className="h-3 w-3 fill-gold-500 text-gold-500" />
                          {Number(partner.trade_rating_avg).toFixed(1)} ({partner.trade_rating_count})
                        </span>
                      ) : (
                        <span className="text-[10px] text-ink-400">No barter reviews</span>
                      )}
                      {partner?.kyc_status === 'verified' && (
                        <BadgeCheck className="h-3.5 w-3.5 text-sage-600" aria-label="Identity verified" />
                      )}
                    </p>
                  </div>
                  <span className="text-xs text-ink-400">
                    {offer.status === 'PENDING' ? (
                      <><Clock className="mr-1 inline h-3 w-3" />Expires {new Date(offer.expires_at).toLocaleString()}</>
                    ) : formatTimeAgo(offer.updated_at)}
                  </span>
                </div>

                <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                  {(['OFFERED', 'REQUESTED'] as const).map((side) => {
                    const item = offer.trade_items.find((tradeItem) => tradeItem.side === side);
                    const listing = item?.listings;
                    return (
                      <div key={side} className="flex items-center gap-3 rounded-lg bg-ink-50 p-3">
                        <div className="h-14 w-12 shrink-0 overflow-hidden rounded bg-ink-100">
                          {listing?.images?.[0] && listing.id ? (
                            <button
                              type="button"
                              onClick={() => onOpenListing(listing.id)}
                              aria-label={`View ${listing.title}`}
                              className="group relative block h-full w-full cursor-pointer"
                            >
                              <img
                                src={listing.images[0]}
                                alt=""
                                className="h-full w-full object-cover transition-transform group-hover:scale-110"
                              />
                              <span className="sr-only">View item details</span>
                            </button>
                          ) : (
                            <div className="flex h-full w-full items-center justify-center">
                              <Package className="h-5 w-5 text-ink-300" />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0">
                          {side === 'OFFERED' && isIncoming ? (
                            <button
                              type="button"
                              onClick={() => onOpenProfile(partnerId)}
                              className="block max-w-full truncate text-left text-[10px] font-medium uppercase tracking-wide text-terracotta-700 hover:underline"
                            >
                              {partnerHandle} offers
                            </button>
                          ) : (
                            <p className="text-[10px] uppercase tracking-wide text-ink-400">
                              {side === 'OFFERED' ? 'You offer' : isIncoming ? 'Your item' : 'Requested item'}
                            </p>
                          )}
                          <p className="truncate text-sm font-medium text-ink-900">{item?.title_snapshot || 'Listing unavailable'}</p>
                          <p className="text-xs text-ink-500">{formatPrice(Number(item?.price_snapshot || 0))}</p>
                        </div>
                      </div>
                    );
                  })}
                  <span className="hidden text-ink-400 sm:block">⇄</span>
                </div>

                <p className="mt-3 text-xs text-ink-400">Offer created {formatTimeAgo(offer.created_at)}</p>
                {['ACCEPTED', 'SHIPPED_BY_PARTY_A', 'SHIPPED_BY_PARTY_B'].includes(offer.status) && (
                  <div className="mt-3 rounded-lg border border-gold-200 bg-gold-50 p-3 text-xs text-gold-800">
                    Both items are reserved while this accepted exchange is in progress. Agree on a safe pickup or delivery with the other seller; each side must confirm receipt here to finish.
                  </div>
                )}
                {offer.status === 'COMPLETED' && (
                  <div className="mt-4 rounded-lg border border-ink-100 bg-ink-50 p-3">
                    {myReview ? (
                      <p className="text-xs text-sage-700">
                        You rated your exchange partner {myReview.rating}/5.
                      </p>
                    ) : (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          onReview(
                            offer.id,
                            reviewRatings[offer.id] || 5,
                            reviewBodies[offer.id] || '',
                          );
                        }}
                        className="space-y-2"
                      >
                        <label className="block text-xs font-medium text-ink-800">Rate your exchange partner</label>
                        <div className="flex" role="group" aria-label="Exchange partner rating">
                          {[1, 2, 3, 4, 5].map((rating) => (
                            <button
                              key={rating}
                              type="button"
                              onClick={() => setReviewRatings((current) => ({ ...current, [offer.id]: rating }))}
                              aria-label={`${rating} stars`}
                              className="p-0.5"
                            >
                              <Star className={`h-4 w-4 ${rating <= (reviewRatings[offer.id] || 5) ? 'fill-gold-500 text-gold-500' : 'text-ink-200'}`} />
                            </button>
                          ))}
                        </div>
                        <textarea
                          value={reviewBodies[offer.id] || ''}
                          onChange={(event) => setReviewBodies((current) => ({ ...current, [offer.id]: event.target.value }))}
                          maxLength={2000}
                          placeholder="Optional feedback about the exchange"
                          className="input-field min-h-[64px] resize-y text-xs"
                        />
                        <button
                          type="submit"
                          disabled={isBusy}
                          className="btn-secondary text-xs"
                        >
                          {isBusy ? 'Submitting…' : 'Submit exchange review'}
                        </button>
                      </form>
                    )}
                    {partnerReview && (
                      <p className="mt-2 text-xs text-ink-600">
                        Your partner rated this exchange {partnerReview.rating}/5.
                      </p>
                    )}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {isIncoming && offer.status === 'PENDING' && (
                    <>
                      <button
                        type="button"
                        onClick={() => onRespond(offer.id, 'accept')}
                        disabled={isBusy}
                        className="btn-primary inline-flex items-center gap-1.5 text-sm"
                      >
                        <CheckCircle2 className="h-4 w-4" /> Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => onRespond(offer.id, 'reject')}
                        disabled={isBusy}
                        className="btn-secondary text-sm"
                      >
                        Decline
                      </button>
                    </>
                  )}
                  {!isIncoming && offer.status === 'PENDING' && (
                    <button
                      type="button"
                      onClick={() => onRespond(offer.id, 'cancel')}
                      disabled={isBusy}
                      className="btn-secondary text-sm"
                    >
                      Cancel offer
                    </button>
                  )}
                  {canConfirm && (
                    <button
                      type="button"
                      onClick={() => onConfirm(offer.id)}
                      disabled={isBusy}
                      className="btn-primary inline-flex items-center gap-1.5 text-sm"
                    >
                      <Package className="h-4 w-4" />
                      {isBusy ? 'Confirming…' : 'Confirm item received'}
                    </button>
                  )}
                  {['ACCEPTED', 'SHIPPED_BY_PARTY_A', 'SHIPPED_BY_PARTY_B'].includes(offer.status) && (
                    <button
                      type="button"
                      onClick={() => onMessage(offer.id)}
                      disabled={isBusy}
                      className="btn-secondary inline-flex items-center gap-1.5 text-sm"
                    >
                      <MessageCircle className="h-4 w-4" /> Message other seller
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
