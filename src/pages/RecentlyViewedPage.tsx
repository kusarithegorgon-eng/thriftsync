import { useCallback, useEffect, useState } from 'react';
import { Clock, Trash2 } from 'lucide-react';
import { ListingCard } from '@/components/ListingCard';
import { useAuth } from '@/lib/auth';
import { useRouter } from '@/lib/router';
import { supabase, type ListingWithBoutique } from '@/lib/supabase';

type RecentlyViewedListing = ListingWithBoutique & { viewed_at: string };

export function RecentlyViewedPage() {
  const { user, loading: authLoading } = useAuth();
  const { navigate } = useRouter();
  const [listings, setListings] = useState<RecentlyViewedListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!user) {
      setListings([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const { data: history, error: historyError } = await supabase
      .from('recently_viewed_listings')
      .select('listing_id, viewed_at')
      .eq('user_id', user.id)
      .order('viewed_at', { ascending: false })
      .limit(50);

    if (historyError) {
      setError(`Could not load recently viewed products: ${historyError.message}`);
      setListings([]);
      setLoading(false);
      return;
    }

    const rows = history || [];
    if (rows.length === 0) {
      setListings([]);
      setError(null);
      setLoading(false);
      return;
    }

    const { data: products, error: productError } = await supabase
      .from('listings')
      .select('*, boutiques(id, name, slug, logo_url, seller_id, seller_rating_avg, seller_rating_count)')
      .in('id', rows.map((row) => row.listing_id));

    if (productError) {
      setError(`Could not load recently viewed products: ${productError.message}`);
      setListings([]);
      setLoading(false);
      return;
    }

    const productsById = new Map(
      ((products || []) as ListingWithBoutique[]).map((listing) => [listing.id, listing]),
    );
    setListings(rows.flatMap((row) => {
      const listing = productsById.get(row.listing_id);
      return listing ? [{ ...listing, viewed_at: row.viewed_at }] : [];
    }));
    setError(null);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (!authLoading) void loadHistory();
  }, [authLoading, loadHistory]);

  async function removeListing(listingId: string) {
    if (!user) return;
    setActionLoading(true);
    const { error: deleteError } = await supabase
      .from('recently_viewed_listings')
      .delete()
      .eq('user_id', user.id)
      .eq('listing_id', listingId);
    if (deleteError) {
      setError(`Could not remove this product from your history: ${deleteError.message}`);
    } else {
      setListings((current) => current.filter((listing) => listing.id !== listingId));
      setError(null);
    }
    setActionLoading(false);
  }

  async function clearHistory() {
    if (!user) return;
    setActionLoading(true);
    const { error: deleteError } = await supabase
      .from('recently_viewed_listings')
      .delete()
      .eq('user_id', user.id);
    if (deleteError) {
      setError(`Could not clear recently viewed history: ${deleteError.message}`);
    } else {
      setListings([]);
      setError(null);
    }
    setActionLoading(false);
  }

  if (authLoading || loading) {
    return <div className="mx-auto max-w-7xl px-4 py-16 text-center text-sm text-ink-500">Loading recently viewed products…</div>;
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-16 text-center">
        <Clock className="mx-auto mb-4 h-10 w-10 text-ink-300" />
        <h1 className="mb-2 font-serif text-2xl font-bold text-ink-900">Sign in to view your history</h1>
        <p className="mb-5 text-sm text-ink-500">Your recently viewed products are private to your account.</p>
        <button type="button" onClick={() => navigate({ name: 'auth' })} className="btn-primary">Sign In</button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-serif text-2xl font-bold text-ink-900">Recently Viewed</h1>
          <p className="mt-1 text-sm text-ink-500">Your 50 most recently viewed products on this account.</p>
        </div>
        {listings.length > 0 && (
          <button
            type="button"
            onClick={() => void clearHistory()}
            disabled={actionLoading}
            className="btn-secondary inline-flex items-center gap-2 self-start text-xs"
          >
            <Trash2 className="h-4 w-4" /> Clear history
          </button>
        )}
      </div>

      {error && <p role="alert" className="mb-4 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {listings.length === 0 ? (
        <div className="card p-10 text-center">
          <Clock className="mx-auto mb-3 h-8 w-8 text-ink-300" />
          <p className="text-sm text-ink-500">Products you view will appear here.</p>
          <button type="button" onClick={() => navigate({ name: 'browse' })} className="btn-primary mt-4">Browse Products</button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 sm:gap-6">
          {listings.map((listing) => (
            <div key={listing.id}>
              <ListingCard listing={listing} />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[10px] text-ink-400">
                  Viewed {new Date(listing.viewed_at).toLocaleDateString()}
                </span>
                <button
                  type="button"
                  onClick={() => void removeListing(listing.id)}
                  disabled={actionLoading}
                  className="text-[10px] text-ink-500 underline hover:text-terracotta-700"
                  aria-label={`Remove ${listing.title} from recently viewed`}
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
