import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowLeftRight, BadgeCheck, MapPin, Package, Star, Store } from 'lucide-react';
import { useRouter } from '@/lib/router';
import { supabase, type Boutique, type Listing, type Profile } from '@/lib/supabase';
import { formatPrice, formatTimeAgo } from '@/lib/utils';

type PublicProfile = Pick<
  Profile,
  'id' | 'username' | 'display_name' | 'avatar_url' | 'bio' | 'created_at'
  | 'buyer_rating_avg' | 'buyer_rating_count' | 'trade_rating_avg' | 'trade_rating_count' | 'kyc_status'
>;
type PublicBoutique = Pick<
  Boutique,
  'id' | 'slug' | 'name' | 'seller_rating_avg' | 'seller_rating_count' | 'seller_identity_verified' | 'barangay'
>;
type PublicListing = Pick<Listing, 'id' | 'title' | 'price' | 'images' | 'category' | 'created_at'>;
type PublicProfileReview = {
  id: string;
  review_type: 'seller' | 'buyer' | 'barter';
  rating: number;
  comment: string | null;
  created_at: string;
  reviewer_id: string;
  reviewer_username: string;
  reviewer_display_name: string;
  reviewer_avatar_url: string | null;
};
type PublicProfileTrust = {
  average_rating: number;
  review_count: number;
  completed_orders: number;
  completed_barters: number;
  reviews: PublicProfileReview[];
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'TS';
}

function reviewTypeLabel(type: PublicProfileReview['review_type']): string {
  if (type === 'seller') return 'Seller review';
  if (type === 'buyer') return 'Buyer review';
  return 'Barter review';
}

export function ProfilePage({ profileId, returnTo }: { profileId: string; returnTo?: 'trades' }) {
  const { navigate } = useRouter();
  const [member, setMember] = useState<PublicProfile | null>(null);
  const [boutiques, setBoutiques] = useState<PublicBoutique[]>([]);
  const [activeListings, setActiveListings] = useState<PublicListing[]>([]);
  const [trust, setTrust] = useState<PublicProfileTrust | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadProfile() {
      setLoading(true);
      setError(null);
      setMember(null);
      setBoutiques([]);
      setActiveListings([]);
      setTrust(null);
      setTrustError(null);

      const [profileResult, boutiqueResult, trustResult] = await Promise.all([
        supabase
          .from('profiles')
          .select('id, username, display_name, avatar_url, bio, created_at, buyer_rating_avg, buyer_rating_count, trade_rating_avg, trade_rating_count, kyc_status')
          .eq('id', profileId)
          .maybeSingle(),
        supabase
          .from('boutiques')
          .select('id, slug, name, seller_rating_avg, seller_rating_count, seller_identity_verified, barangay')
          .eq('seller_id', profileId)
          .order('created_at', { ascending: true }),
        supabase.rpc('get_public_profile_trust', {
          p_profile_id: profileId,
          p_review_limit: 8,
        }),
      ]);
      if (!active) return;

      if (profileResult.error) {
        setError(`Could not load this profile: ${profileResult.error.message}`);
        setLoading(false);
        return;
      }
      if (!profileResult.data) {
        setError('This profile is unavailable.');
        setLoading(false);
        return;
      }

      setMember(profileResult.data as PublicProfile);
      const loadedBoutiques = (boutiqueResult.data || []) as PublicBoutique[];
      if (boutiqueResult.error) {
        setError(`Profile loaded, but storefronts could not be loaded: ${boutiqueResult.error.message}`);
      } else {
        setBoutiques(loadedBoutiques);
      }

      if (trustResult.error) {
        setTrustError(trustResult.error.message);
        setError((current) => current
          ? `${current} Public reviews could not be loaded: ${trustResult.error.message}`
          : `Public reviews could not be loaded: ${trustResult.error.message}`);
      } else if (trustResult.data) {
        setTrust(trustResult.data as PublicProfileTrust);
      }

      const boutiqueIds = loadedBoutiques.map((boutique) => boutique.id);
      if (boutiqueIds.length > 0) {
        const { data: listingData, error: listingError } = await supabase
          .from('listings')
          .select('id, title, price, images, category, created_at')
          .in('boutique_id', boutiqueIds)
          .eq('status', 'active')
          .eq('moderation_status', 'approved')
          .order('created_at', { ascending: false })
          .limit(12);
        if (!active) return;
        if (listingError) {
          setError((current) => current
            ? `${current} Active listings could not be loaded: ${listingError.message}`
            : `Active listings could not be loaded: ${listingError.message}`);
        } else {
          setActiveListings((listingData || []) as PublicListing[]);
        }
      }

      setLoading(false);
    }

    void loadProfile();
    return () => { active = false; };
  }, [profileId]);

  const publicLocation = boutiques.find((boutique) => boutique.barangay)?.barangay;
  const isVerified = member?.kyc_status === 'verified'
    || boutiques.some((boutique) => boutique.seller_identity_verified);
  const sellerReviewCount = boutiques.reduce((sum, boutique) => sum + boutique.seller_rating_count, 0);
  const sellerRatingAverage = sellerReviewCount > 0
    ? boutiques.reduce((sum, boutique) => sum + boutique.seller_rating_avg * boutique.seller_rating_count, 0) / sellerReviewCount
    : null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <button
        onClick={() => navigate(returnTo === 'trades' ? { name: 'trades' } : { name: 'browse' })}
        className="mb-5 inline-flex items-center gap-2 text-sm text-ink-500 hover:text-ink-900"
      >
        <ArrowLeft className="h-4 w-4" /> {returnTo === 'trades' ? 'Back to Barter' : 'Back'}
      </button>
      {error && <p role="alert" className="mb-4 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {loading ? (
        <div className="card p-8 text-center text-sm text-ink-500">Loading public profile…</div>
      ) : !member ? (
        <div className="card p-8 text-center text-sm text-ink-500">This profile is unavailable.</div>
      ) : (
        <div className="space-y-6">
          <section className="card p-5 sm:p-7">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
              {member.avatar_url ? (
                <img
                  src={member.avatar_url}
                  alt={`${member.display_name || 'Member'} profile`}
                  className="h-20 w-20 shrink-0 rounded-full object-cover"
                />
              ) : (
                <div
                  role="img"
                  aria-label={`${member.display_name || 'Member'} initials`}
                  className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-sage-100 font-serif text-2xl font-semibold text-sage-800"
                >
                  {initials(member.display_name || '')}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-serif text-2xl font-bold text-ink-900">
                    {member.display_name || 'ThriftSync member'}
                  </h1>
                  {isVerified && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-sage-50 px-2 py-1 text-[10px] font-medium text-sage-700">
                      <BadgeCheck className="h-3.5 w-3.5" /> Identity verified
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-ink-500">@{member.username}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-500">
                  <span>Member since {new Date(member.created_at).toLocaleDateString()}</span>
                  {publicLocation && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" /> {publicLocation}, Cebu
                    </span>
                  )}
                </div>
                {member.bio && <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-600">{member.bio}</p>}
              </div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-gold-50 p-3">
                <p className="text-xl font-semibold text-ink-900">
                  {trust && trust.review_count > 0 ? `${Number(trust.average_rating).toFixed(1)} / 5.0` : '—'}
                </p>
                <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-600">
                  <Star className="h-3.5 w-3.5 fill-gold-500 text-gold-500" /> Average rating
                </p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-xl font-semibold text-ink-900">{trust ? trust.review_count : '—'}</p>
                <p className="mt-1 text-[11px] text-ink-600">Reviews</p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-xl font-semibold text-ink-900">{trust ? trust.completed_barters : '—'}</p>
                <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-600">
                  <ArrowLeftRight className="h-3.5 w-3.5" /> Completed barters
                </p>
              </div>
              <div className="rounded-xl bg-ink-50 p-3">
                <p className="text-xl font-semibold text-ink-900">{trust ? trust.completed_orders : '—'}</p>
                <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-600">
                  <Package className="h-3.5 w-3.5" /> Completed orders
                </p>
              </div>
            </div>
          </section>

          <section className="card p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-ink-900">Review score</h2>
                <p className="mt-1 text-xs text-ink-500">Ratings from completed orders and exchanges.</p>
              </div>
              {trust && trust.review_count > 0 && (
                <p className="inline-flex items-center gap-1 rounded-full bg-gold-50 px-3 py-1.5 text-sm font-semibold text-gold-800">
                  <Star className="h-4 w-4 fill-gold-500 text-gold-500" />
                  {Number(trust.average_rating).toFixed(1)} / 5.0
                </p>
              )}
            </div>
            <div className="mb-5 grid gap-2 sm:grid-cols-3">
              <RatingBreakdown label="Seller" average={sellerRatingAverage} count={sellerReviewCount} />
              <RatingBreakdown label="Buyer" average={member.buyer_rating_avg} count={member.buyer_rating_count} />
              <RatingBreakdown label="Barter" average={member.trade_rating_avg} count={member.trade_rating_count} />
            </div>
            {trustError ? (
              <p className="rounded-lg bg-terracotta-50 p-4 text-sm text-terracotta-700">
                Review information is unavailable right now.
              </p>
            ) : trust && trust.review_count === 0 ? (
              <p className="rounded-lg bg-ink-50 p-4 text-sm text-ink-500">No reviews yet — new community member.</p>
            ) : trust && trust.reviews.length === 0 ? (
              <p className="rounded-lg bg-ink-50 p-4 text-sm text-ink-500">No recent reviews are available.</p>
            ) : trust ? (
              <div className="space-y-3">
                {trust.reviews.map((review) => (
                  <article key={review.id} className="rounded-xl border border-ink-100 p-4">
                    <div className="flex items-start gap-3">
                      {review.reviewer_avatar_url ? (
                        <img
                          src={review.reviewer_avatar_url}
                          alt={`${review.reviewer_display_name || 'Reviewer'} profile`}
                          className="h-9 w-9 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div
                          role="img"
                          aria-label={`${review.reviewer_display_name || 'Reviewer'} initials`}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-100 text-[11px] font-semibold text-ink-600"
                        >
                          {initials(review.reviewer_display_name || '')}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-medium text-ink-900">{review.reviewer_display_name || 'ThriftSync member'}</span>
                          <span className="text-xs text-ink-400">@{review.reviewer_username}</span>
                          <span className="rounded-full bg-ink-50 px-2 py-0.5 text-[10px] text-ink-500">{reviewTypeLabel(review.review_type)}</span>
                        </div>
                        <p className="mt-1 flex items-center gap-1 text-xs text-gold-700">
                          <Star className="h-3.5 w-3.5 fill-gold-500 text-gold-500" />
                          {Number(review.rating).toFixed(1)} / 5.0
                          <span className="ml-1 text-ink-400">· {new Date(review.created_at).toLocaleDateString()}</span>
                        </p>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-600">
                          {review.comment?.trim() || 'Rating only.'}
                        </p>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : <p className="rounded-lg bg-ink-50 p-4 text-sm text-ink-500">Loading review information…</p>}
          </section>

          {boutiques.length > 0 && (
            <section className="card p-5 sm:p-6">
              <h2 className="mb-3 text-lg font-semibold text-ink-900">Storefronts</h2>
              <div className="space-y-2">
                {boutiques.map((boutique) => (
                  <button
                    key={boutique.id}
                    type="button"
                    onClick={() => navigate({ name: 'boutique', slug: boutique.slug })}
                    className="flex w-full items-center gap-3 rounded-xl bg-ink-50 p-4 text-left hover:bg-ink-100"
                  >
                    <Store className="h-5 w-5 shrink-0 text-sage-700" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-900">{boutique.name}</span>
                    {boutique.seller_rating_count > 0 && (
                      <span className="inline-flex items-center gap-1 text-xs text-ink-600">
                        <Star className="h-3.5 w-3.5 fill-gold-500 text-gold-500" />
                        {Number(boutique.seller_rating_avg).toFixed(1)} ({boutique.seller_rating_count})
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-ink-900">Active listings</h2>
                <p className="mt-1 text-xs text-ink-500">Browse this member’s currently available closet.</p>
              </div>
              {activeListings.length > 0 && <span className="text-xs text-ink-400">{activeListings.length} shown</span>}
            </div>
            {activeListings.length === 0 ? (
              <div className="card p-6 text-center text-sm text-ink-500">No active listings right now.</div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {activeListings.map((listing) => (
                  <button
                    key={listing.id}
                    type="button"
                    onClick={() => navigate({
                      name: 'listing',
                      id: listing.id,
                      ...(returnTo ? { returnTo } : {}),
                    })}
                    className="card group overflow-hidden text-left transition-shadow hover:shadow-md"
                  >
                    <div className="relative aspect-[4/3] overflow-hidden bg-ink-100">
                      {listing.images[0] ? (
                        <img
                          src={listing.images[0]}
                          alt=""
                          className="h-full w-full object-cover transition-transform group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-ink-300">
                          <Package className="h-8 w-8" />
                        </div>
                      )}
                    </div>
                    <div className="p-3">
                      {listing.category && <p className="text-[10px] uppercase tracking-wide text-ink-400">{listing.category}</p>}
                      <p className="mt-1 truncate text-sm font-medium text-ink-900">{listing.title}</p>
                      <p className="mt-1 text-sm font-semibold text-ink-700">{formatPrice(Number(listing.price))}</p>
                      <p className="mt-2 text-[10px] text-ink-400 group-hover:text-terracotta-600">View listing · {formatTimeAgo(listing.created_at)}</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function RatingBreakdown({ label, average, count }: { label: string; average: number | null; count: number }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg bg-ink-50 px-3 py-2 text-xs">
      <span className="text-ink-600">{label}</span>
      <span className="inline-flex items-center gap-1 font-medium text-ink-800">
        <Star className="h-3 w-3 fill-gold-500 text-gold-500" />
        {count > 0 && average !== null ? Number(average).toFixed(1) : '—'}
        <span className="font-normal text-ink-400">({count})</span>
      </span>
    </div>
  );
}
