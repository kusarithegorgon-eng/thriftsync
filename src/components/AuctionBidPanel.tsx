import { useEffect, useState } from 'react';
import { AlertCircle, BadgeCheck, Gavel } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useRouter } from '@/lib/router';
import { supabase, type BidResult, type Listing, type PublicBid } from '@/lib/supabase';
import { cn, formatCountdown, formatPrice, formatPriceDetailed, getIncrementTierLabel, getMinIncrement, getMinNextBid } from '@/lib/utils';

type AuctionBidPanelProps = {
  listing: Listing;
  bids: PublicBid[];
  bidFeedError: string | null;
  onBidsRefresh: () => Promise<void>;
  onFeedError: (message: string | null) => void;
  onListingUpdate: (patch: Partial<Listing>) => void;
  sellerId: string | null;
};

export function AuctionBidPanel({
  listing,
  bids,
  bidFeedError,
  onBidsRefresh,
  onFeedError,
  onListingUpdate,
  sellerId,
}: AuctionBidPanelProps) {
  const { user } = useAuth();
  const { navigate } = useRouter();
  const [bidAmount, setBidAmount] = useState('');
  const [bidError, setBidError] = useState<string | null>(null);
  const [outbidMessage, setOutbidMessage] = useState<string | null>(null);
  const [bidSuccess, setBidSuccess] = useState(false);
  const [bidding, setBidding] = useState(false);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [timeLeft, setTimeLeft] = useState('');
  const [now, setNow] = useState(Date.now());

  const currentBid = Number(
    listing.current_bid ?? (bids.length > 0 ? bids[0].amount : listing.price),
  );
  const minNextBid = getMinNextBid(currentBid, listing.increment_step);
  const incrementLabel = getIncrementTierLabel(currentBid);
  const auctionActive = listing.status === 'active'
    && Boolean(listing.auction_end_at)
    && new Date(listing.auction_end_at!).getTime() > now;
  const isSeller = sellerId === user?.id;

  useEffect(() => {
    const updateCountdown = () => {
      setNow(Date.now());
      setTimeLeft(listing.auction_end_at ? formatCountdown(listing.auction_end_at) : 'Ended');
    };
    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [listing.auction_end_at]);

  useEffect(() => {
    let active = true;
    let subscribed = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    setLiveStatus('connecting');

    const channel = supabase
      .channel(`auction-bid-panel-${listing.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'listings',
        filter: `id=eq.${listing.id}`,
      }, (payload) => {
        onListingUpdate(payload.new as Partial<Listing>);
      })
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'auction_bid_feed',
        filter: `listing_id=eq.${listing.id}`,
      }, () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { void onBidsRefresh(); }, 100);
      })
      .subscribe((status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          subscribed = true;
          setLiveStatus('live');
          onFeedError(null);
          void onBidsRefresh();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          subscribed = false;
          setLiveStatus('offline');
          onFeedError('Live bid updates are unavailable. The bid feed will refresh automatically.');
        }
      });

    const fallbackRefresh = setInterval(() => {
      if (!subscribed) void onBidsRefresh();
    }, 15000);

    return () => {
      active = false;
      if (refreshTimer) clearTimeout(refreshTimer);
      clearInterval(fallbackRefresh);
      void supabase.removeChannel(channel);
    };
  }, [listing.id, onBidsRefresh, onFeedError, onListingUpdate]);

  async function handleBid(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bidding) return;
    setBidError(null);
    setOutbidMessage(null);
    setBidSuccess(false);

    if (!user) {
      navigate({ name: 'auth' });
      return;
    }

    const amount = Number.parseFloat(bidAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setBidError('Enter a valid bid amount');
      return;
    }

    setBidding(true);
    const bidBeforeSubmit = currentBid;
    const { data, error } = await supabase.rpc('place_bid', {
      p_listing_id: listing.id,
      p_bidder_id: user.id,
      p_bid_amount: amount,
    });

    if (error) {
      setBidError(error.message);
      await onBidsRefresh();
      setBidding(false);
      return;
    }

    const result = (Array.isArray(data) ? data[0] : data) as BidResult | null;
    if (!result?.success) {
      const latestBid = Number(result?.current_bid);
      if (Number.isFinite(latestBid) && latestBid > bidBeforeSubmit) {
        const nextBid = latestBid + getMinIncrement(latestBid, listing.increment_step);
        setOutbidMessage(`Outbid just now! Current highest bid is ${formatPrice(latestBid)}.`);
        setBidAmount(nextBid.toFixed(2));
        onListingUpdate({ current_bid: latestBid });
      } else {
        setBidError(result?.error || 'Bid failed.');
      }
      await onBidsRefresh();
      setBidding(false);
      return;
    }

    if (typeof result.current_bid === 'number') {
      onListingUpdate({ current_bid: result.current_bid });
    }
    if (result.auction_end_at) {
      onListingUpdate({ auction_end_at: result.auction_end_at });
    }
    setBidSuccess(true);
    setBidAmount('');
    await onBidsRefresh();
    setBidding(false);
  }

  return (
    <div>
      <div className="mb-4 flex items-end justify-between">
        <div>
          <p className="mb-1 flex items-center gap-1 text-xs uppercase tracking-wide text-ink-500">
            <Gavel className="h-3 w-3" />{bids.length > 0 ? 'Current Bid' : 'Starting Bid'}
          </p>
          <p className="font-serif text-3xl font-bold text-ink-900">{formatPrice(currentBid)}</p>
          <p className="mt-1 text-xs text-ink-500">{bids.length} bid{bids.length !== 1 ? 's' : ''}</p>
          <p aria-live="polite" className="mt-1 flex items-center gap-1.5 text-[10px] text-ink-500">
            <span className={cn(
              'h-1.5 w-1.5 rounded-full',
              liveStatus === 'live' ? 'bg-sage-500' : 'bg-gold-500',
            )} />
            {liveStatus === 'live' ? 'Live bid updates' : liveStatus === 'offline' ? 'Reconnecting; auto-refreshing' : 'Connecting to live bids…'}
          </p>
          {bidFeedError && (
            <p role="status" className="mt-1 max-w-xs text-[10px] text-terracotta-600">{bidFeedError}</p>
          )}
        </div>
        <div className={cn('text-right', auctionActive ? '' : 'opacity-50')}>
          <p className="mb-1 text-xs uppercase tracking-wide text-ink-500">Time Left</p>
          <p className={cn(
            'font-mono text-lg font-semibold',
            auctionActive && timeLeft.includes('h') && !timeLeft.startsWith('0')
              ? 'text-ink-900'
              : auctionActive ? 'text-terracotta-600' : 'text-ink-500',
          )}>
            {auctionActive ? timeLeft : 'Auction Ended'}
          </p>
        </div>
      </div>

      {auctionActive && (
        isSeller ? (
          <p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">You cannot bid on your own listing.</p>
        ) : (
          <form onSubmit={handleBid} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-ink-500">
                Your maximum bid <span className="font-medium text-ink-900">({formatPriceDetailed(minNextBid)} minimum)</span>
              </label>
              <p className="mb-2 text-[10px] text-ink-400">
                {incrementLabel} The system will raise your bid only as needed, up to your maximum.
              </p>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-400">₱</span>
                  <input
                    type="number"
                    step="0.01"
                    min={minNextBid}
                    value={bidAmount}
                    onChange={(event) => setBidAmount(event.target.value)}
                    placeholder={minNextBid.toFixed(2)}
                    className="input-field pl-7"
                  />
                </div>
                <button type="submit" disabled={bidding} className="btn-terracotta px-6 disabled:cursor-not-allowed disabled:opacity-60">
                  {bidding ? 'Saving...' : 'Set Maximum'}
                </button>
              </div>
            </div>
            {outbidMessage && (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                {outbidMessage}
              </p>
            )}
            {bidError && (
              <p role="alert" className="flex items-center gap-1 text-xs text-terracotta-600">
                <AlertCircle className="h-3 w-3" />{bidError}
              </p>
            )}
            {bidSuccess && (
              <p role="status" className="flex items-center gap-1 text-xs text-sage-600">
                <BadgeCheck className="h-3 w-3" /> Your maximum bid is active.
              </p>
            )}
          </form>
        )
      )}
    </div>
  );
}
