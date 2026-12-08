import { useCallback, useEffect, useState } from 'react';
import { TrendingUp, Package, DollarSign, Eye, Gavel, Plus, ArrowRight, Clock, Truck, Share2, ArrowLeftRight, Pencil, Star, RotateCcw, XCircle, ShieldCheck } from 'lucide-react';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { supabase, type Listing, type Boutique, type Order, type Profile, type DeliveryJobEvent } from '@/lib/supabase';
import { formatPrice, formatTimeAgo, cn } from '@/lib/utils';
import { SellerLiveAuctionBiddersModal } from '@/components/SellerLiveAuctionBiddersModal';
import { SellerProfileEditor } from '@/components/SellerProfileEditor';
import { HandoffCodeQr } from '@/components/HandoffCodeQr';
import { SellerKycModal } from '@/components/SellerKycModal';
import { OrderComplaintAction } from '@/components/OrderComplaintAction';
import { SellerLocalPickupConfirmation } from '@/components/SellerLocalPickupConfirmation';
import { SellerSalesCsvExport } from '@/components/SellerSalesCsvExport';
import { BoutiqueOperatingHoursFields, DEFAULT_STORE_HOURS } from '@/components/BoutiqueOperatingHoursFields';

const SELLER_ORDER_PAGE_SIZE = 10;
const SELLER_LISTING_PAGE_SIZE = 5;

type DashboardTab = 'inventory' | 'orders' | 'settings';
type ListingStatusFilter = 'all' | 'active' | 'sold' | 'exchanged';

type SellerOrder = Order & {
  listings: Pick<Listing, 'title'> | null;
  buyer: Pick<Profile, 'display_name'> | null;
};
type SellerCourierPickupInfo = {
  pickup_code: string;
  courier_name: string;
  tracking_code: string;
  delivery_status: string;
};
type SellerCourierProgress = {
  courier_id: string;
  status: string;
  tracking_code: string;
  events: Pick<DeliveryJobEvent, 'id' | 'event_type' | 'created_at'>[];
};
type SellerManagedCourier = {
  courier_id: string;
  display_name: string;
  account_role: Profile['role'];
  account_status: Profile['account_status'];
  is_active: boolean;
  created_at: string;
  license_status: string;
  license_expires_on: string | null;
  license_valid: boolean;
};
type SellerAnalytics = {
  completed_sales: number;
  order_count: number;
  completed_order_count: number;
  completion_rate: number;
  category_sales: { category: string; completed_orders: number; completed_sales: number }[];
  inventory_status: { status: string; count: number }[];
  buyer_engagement: { total_views: number; unique_buyers: number; wishlist_saves: number };
};

export function DashboardPage() {
  const { navigate } = useRouter();
  const { user, profile, loading: authLoading } = useAuth();
  const [boutique, setBoutique] = useState<Boutique | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>('inventory');
  const [listingStatusFilter, setListingStatusFilter] = useState<ListingStatusFilter>('all');
  const [listingPage, setListingPage] = useState(0);
  const [orders, setOrders] = useState<SellerOrder[]>([]);
  const [orderCount, setOrderCount] = useState(0);
  const [orderPage, setOrderPage] = useState(0);
  const [orderStatusFilter, setOrderStatusFilter] = useState('all');
  const [orderLoading, setOrderLoading] = useState(false);
  const [orderLoadError, setOrderLoadError] = useState<string | null>(null);
  const [gmvTotal, setGmvTotal] = useState(0);
  const [sellerAnalytics, setSellerAnalytics] = useState<SellerAnalytics | null>(null);
  const [salesSummaryError, setSalesSummaryError] = useState<string | null>(null);
  const [reviewedBuyerOrderIds, setReviewedBuyerOrderIds] = useState<string[]>([]);
  const [buyerReviewRatings, setBuyerReviewRatings] = useState<Record<string, number>>({});
  const [buyerReviewBodies, setBuyerReviewBodies] = useState<Record<string, string>>({});
  const [buyerReviewErrors, setBuyerReviewErrors] = useState<Record<string, string>>({});
  const [buyerReviewSubmittingId, setBuyerReviewSubmittingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [trackingNumbers, setTrackingNumbers] = useState<Record<string, string>>({});
  const [orderActionLoading, setOrderActionLoading] = useState<string | null>(null);
  const [orderActionErrors, setOrderActionErrors] = useState<Record<string, string>>({});
  const [courierPickupInfos, setCourierPickupInfos] = useState<Record<string, SellerCourierPickupInfo>>({});
  const [courierDeliveryProgress, setCourierDeliveryProgress] = useState<Record<string, SellerCourierProgress>>({});
  const [courierInfoError, setCourierInfoError] = useState<string | null>(null);
  const [sellerCouriers, setSellerCouriers] = useState<SellerManagedCourier[]>([]);
  const [courierManagementLoading, setCourierManagementLoading] = useState(false);
  const [courierManagementError, setCourierManagementError] = useState<string | null>(null);
  const [courierManagementMessage, setCourierManagementMessage] = useState<string | null>(null);
  const [courierInviteLoading, setCourierInviteLoading] = useState(false);
  const [courierInviteName, setCourierInviteName] = useState('');
  const [courierInviteEmail, setCourierInviteEmail] = useState('');
  const [selectedCourierIds, setSelectedCourierIds] = useState<Record<string, string>>({});
  const [courierAssignmentRefresh, setCourierAssignmentRefresh] = useState(0);
  const [selectedAuction, setSelectedAuction] = useState<Listing | null>(null);
  const [barterUpdatingId, setBarterUpdatingId] = useState<string | null>(null);
  const [barterErrors, setBarterErrors] = useState<Record<string, string>>({});
  const [auctionActionErrors, setAuctionActionErrors] = useState<Record<string, string>>({});
  const [moderationUpdates, setModerationUpdates] = useState<Record<string, {
    action: string; notes: string | null; hide_until: string | null;
  }>>({});
  const [moderationNoticeError, setModerationNoticeError] = useState<string | null>(null);
  const [editingSellerProfile, setEditingSellerProfile] = useState(false);
  const [sellerKycModalOpen, setSellerKycModalOpen] = useState(false);
  const [boutiqueOperatingHours, setBoutiqueOperatingHours] = useState<Record<string, string>>(DEFAULT_STORE_HOURS);
  const [hoursSaving, setHoursSaving] = useState(false);
  const [hoursError, setHoursError] = useState<string | null>(null);
  const [hoursSaved, setHoursSaved] = useState(false);

  useEffect(() => {
    if (boutique) {
      setBoutiqueOperatingHours({
        ...DEFAULT_STORE_HOURS,
        ...(boutique.operating_hours || {}),
      });
    }
  }, [boutique]);

  async function saveOperatingHours() {
    if (!boutique) return;
    setHoursSaving(true);
    setHoursError(null);
    setHoursSaved(false);
    const { error } = await supabase
      .from('boutiques')
      .update({ operating_hours: boutiqueOperatingHours })
      .eq('id', boutique.id);
    if (error) {
      setHoursError(error.message);
    } else {
      setBoutique({ ...boutique, operating_hours: boutiqueOperatingHours });
      setHoursSaved(true);
    }
    setHoursSaving(false);
  }

  const loadSellerCouriers = useCallback(async () => {
    if (!user) {
      setSellerCouriers([]);
      setCourierManagementLoading(false);
      return;
    }

    setCourierManagementLoading(true);
    const { data, error } = await supabase.rpc('seller_list_couriers');
    if (error) {
      setCourierManagementError(`Could not load your drivers: ${error.message}`);
    } else {
      setSellerCouriers((data as SellerManagedCourier[]) || []);
      setCourierManagementError(null);
    }
    setCourierManagementLoading(false);
  }, [user]);

  useEffect(() => {
    if (boutique) void loadSellerCouriers();
  }, [boutique, loadSellerCouriers]);

  useEffect(() => {
    async function load() {
      if (!user) {
        setLoading(false);
        return;
      }

      const { data: boutiqueData } = await supabase
        .from('boutiques')
        .select('*')
        .eq('seller_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      setBoutique(boutiqueData as Boutique);

      if (boutiqueData) {
        const { data: listingData } = await supabase
          .from('listings')
          .select('*')
          .eq('boutique_id', (boutiqueData as Boutique).id)
          .order('created_at', { ascending: false });
        const sellerListings = (listingData as Listing[]) || [];
        setListings(sellerListings);
        const listingIds = sellerListings.map((listing) => listing.id);
        if (listingIds.length > 0) {
          const { data: actionData, error: actionError } = await supabase
            .from('moderation_actions')
            .select('listing_id, action, notes, hide_until')
            .in('listing_id', listingIds)
            .in('action', ['warning', 'correction_request', 'temporary_hide', 'restore', 'temporary_hide_expired'])
            .order('created_at', { ascending: false });
          if (actionError) {
            setModerationNoticeError(`Could not load moderator updates: ${actionError.message}`);
          } else {
            const latestUpdates: Record<string, { action: string; notes: string | null; hide_until: string | null }> = {};
            (actionData || []).forEach((action) => {
              if (action.listing_id && !latestUpdates[action.listing_id]) {
                latestUpdates[action.listing_id] = {
                  action: action.action,
                  notes: action.notes,
                  hide_until: action.hide_until,
                };
              }
            });
            setModerationUpdates(latestUpdates);
            setModerationNoticeError(null);
          }
        } else {
          setModerationUpdates({});
        }

        const { data: analyticsData, error: summaryError } = await supabase.rpc('seller_dashboard_analytics');
        if (summaryError) {
          setSalesSummaryError(`Could not load seller analytics: ${summaryError.message}`);
          setSellerAnalytics(null);
        } else {
          const analytics = analyticsData as SellerAnalytics;
          setSellerAnalytics(analytics);
          setGmvTotal(Number(analytics.completed_sales || 0));
        }
      }

      setLoading(false);
    }
    if (!authLoading) load();
  }, [user, authLoading]);

  useEffect(() => {
    let active = true;
    async function loadSellerOrders() {
      if (!boutique) return;
      setOrderLoading(true);
      setOrderLoadError(null);
      let query = supabase
        .from('orders')
        .select('*, listings(title), buyer:profiles!orders_buyer_id_fkey(display_name)', { count: 'exact' })
        .eq('boutique_id', boutique.id)
        .order('created_at', { ascending: false })
        .range(orderPage * SELLER_ORDER_PAGE_SIZE, (orderPage + 1) * SELLER_ORDER_PAGE_SIZE - 1);
      if (orderStatusFilter !== 'all') query = query.eq('status', orderStatusFilter);
      const { data, error, count } = await query;
      if (!active) return;
      if (error) {
        setOrderLoadError(`Could not load seller transaction history: ${error.message}`);
        setOrders([]);
        setOrderCount(0);
        setOrderLoading(false);
        return;
      }

      const loadedOrders = (data as SellerOrder[]) || [];
      setOrders(loadedOrders);
      setCourierPickupInfos({});
      setCourierDeliveryProgress({});
      setCourierInfoError(null);
      const allCourierOrders = loadedOrders.filter((order) => order.delivery_method === 'courier');
      if (allCourierOrders.length > 0) {
        const { data: jobData, error: jobError } = await supabase
          .from('delivery_jobs')
          .select('id, order_id, courier_id, status, tracking_code')
          .in('order_id', allCourierOrders.map((order) => order.id));
        if (!active) return;
        if (jobError) {
          setCourierInfoError(`Could not load courier progress: ${jobError.message}`);
        } else {
          const jobs = (jobData || []) as {
            id: string; order_id: string; courier_id: string; status: string; tracking_code: string;
          }[];
          const { data: eventData, error: eventError } = jobs.length > 0
            ? await supabase
              .from('delivery_job_events')
              .select('id, delivery_job_id, event_type, created_at')
              .in('delivery_job_id', jobs.map((job) => job.id))
              .order('created_at', { ascending: true })
            : { data: [], error: null };
          if (!active) return;
          if (eventError) {
            setCourierInfoError(`Could not load courier event history: ${eventError.message}`);
          }
          const eventsByJob = new Map<string, SellerCourierProgress['events']>();
          (eventData || []).forEach((event) => {
            const events = eventsByJob.get(event.delivery_job_id) || [];
            events.push(event as SellerCourierProgress['events'][number]);
            eventsByJob.set(event.delivery_job_id, events);
          });
          const progress: Record<string, SellerCourierProgress> = {};
          jobs.forEach((job) => {
            progress[job.order_id] = {
              courier_id: job.courier_id,
              status: job.status,
              tracking_code: job.tracking_code,
              events: eventsByJob.get(job.id) || [],
            };
          });
          setCourierDeliveryProgress(progress);
        }
      }
      const courierOrders = loadedOrders.filter((order) =>
        order.delivery_method === 'courier' && order.status === 'escrow_held');
      if (courierOrders.length > 0) {
        const pickupResults = await Promise.all(courierOrders.map(async (order) => {
          const result = await supabase.rpc('get_seller_delivery_pickup_code', { p_order_id: order.id });
          return { orderId: order.id, ...result };
        }));
        if (!active) return;
        const pickupInfos: Record<string, SellerCourierPickupInfo> = {};
        for (const result of pickupResults) {
          if (result.error) {
            setCourierInfoError(`Could not load courier pickup details: ${result.error.message}`);
            break;
          }
          const info = (result.data as SellerCourierPickupInfo[] | null)?.[0];
          if (info) pickupInfos[result.orderId] = info;
        }
        setCourierPickupInfos(pickupInfos);
      }
      setOrderCount(count || 0);
      if (loadedOrders.length > 0) {
        const { data: reviewData, error: reviewError } = await supabase
          .from('buyer_reviews')
          .select('order_id')
          .in('order_id', loadedOrders.map((order) => order.id));
        if (!active) return;
        if (reviewError) {
          setOrderLoadError(`Could not load buyer feedback status: ${reviewError.message}`);
        } else {
          setReviewedBuyerOrderIds((reviewData || []).map((review) => review.order_id));
        }
      } else {
        setReviewedBuyerOrderIds([]);
      }
      setOrderLoading(false);
    }
    void loadSellerOrders();
    return () => { active = false; };
  }, [boutique, courierAssignmentRefresh, orderPage, orderStatusFilter]);

  async function inviteCourier(event: React.FormEvent) {
    event.preventDefault();
    setCourierInviteLoading(true);
    setCourierManagementError(null);
    setCourierManagementMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke('invite-courier', {
        body: { displayName: courierInviteName, email: courierInviteEmail },
      });
      if (error) throw new Error(error.message);
      setCourierManagementMessage(data?.message || 'Driver invitation sent.');
      setCourierInviteName('');
      setCourierInviteEmail('');
      await loadSellerCouriers();
    } catch (error) {
      setCourierManagementError(error instanceof Error ? error.message : 'Could not invite this driver.');
    } finally {
      setCourierInviteLoading(false);
    }
  }

  async function linkExistingCourier() {
    setCourierInviteLoading(true);
    setCourierManagementError(null);
    setCourierManagementMessage(null);
    try {
      const { error } = await supabase.rpc('seller_link_existing_courier', {
        p_email: courierInviteEmail,
      });
      if (error) throw new Error(error.message);
      setCourierManagementMessage('Existing driver account linked to your boutique.');
      setCourierInviteEmail('');
      await loadSellerCouriers();
    } catch (error) {
      setCourierManagementError(error instanceof Error ? error.message : 'Could not link this courier account.');
    } finally {
      setCourierInviteLoading(false);
    }
  }

  async function toggleCourierActive(courier: SellerManagedCourier) {
    setCourierManagementError(null);
    setCourierManagementMessage(null);
    const { error } = await supabase.rpc('seller_set_courier_active', {
      p_courier_id: courier.courier_id,
      p_is_active: !courier.is_active,
    });
    if (error) {
      setCourierManagementError(error.message);
    } else {
      setCourierManagementMessage(courier.is_active ? 'Driver paused.' : 'Driver reactivated.');
      await loadSellerCouriers();
    }
  }

  async function assignSellerCourier(order: SellerOrder) {
    const courierId = selectedCourierIds[order.id] || courierDeliveryProgress[order.id]?.courier_id;
    if (!courierId) {
      setOrderActionErrors((current) => ({ ...current, [order.id]: 'Choose one of your active drivers.' }));
      return;
    }
    setOrderActionLoading(order.id);
    setOrderActionErrors((current) => ({ ...current, [order.id]: '' }));
    try {
      const { error } = await supabase.rpc('seller_assign_delivery_courier', {
        p_order_id: order.id,
        p_courier_id: courierId,
      });
      if (error) throw new Error(error.message);
      setCourierAssignmentRefresh((current) => current + 1);
    } catch (error) {
      setOrderActionErrors((current) => ({
        ...current,
        [order.id]: error instanceof Error ? error.message : 'Could not assign this driver.',
      }));
    } finally {
      setOrderActionLoading(null);
    }
  }

  async function markOrderShipped(order: SellerOrder) {
    const trackingNumber = trackingNumbers[order.id]?.trim();
    if (!trackingNumber) {
      setOrderActionErrors((current) => ({ ...current, [order.id]: 'Enter a tracking number.' }));
      return;
    }
    setOrderActionLoading(order.id);
    setOrderActionErrors((current) => ({ ...current, [order.id]: '' }));
    try {
      const { error } = await supabase.rpc('mark_order_shipped', {
        p_order_id: order.id,
        p_tracking_number: trackingNumber,
      });
      if (error) throw error;
      setOrders((current) => current.map((item) => item.id === order.id
        ? { ...item, status: 'shipped', tracking_number: trackingNumber }
        : item));
    } catch (error) {
      setOrderActionErrors((current) => ({
        ...current,
        [order.id]: error instanceof Error ? error.message : 'Could not update this order.',
      }));
    } finally {
      setOrderActionLoading(null);
    }
  }

  async function cancelCashOnDeliveryOrder(order: SellerOrder) {
    if (!window.confirm('Cancel this unshipped cash-on-delivery order and return the item to inventory?')) return;
    setOrderActionLoading(order.id);
    setOrderActionErrors((current) => ({ ...current, [order.id]: '' }));
    try {
      const { data, error } = await supabase.rpc('cancel_cash_on_delivery_order', {
        p_order_id: order.id,
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) throw new Error(result?.message || 'Could not cancel this order.');
      setOrders((current) => current.map((item) => item.id === order.id
        ? { ...item, status: 'cancelled' }
        : item));
      setListings((current) => current.map((listing) => listing.id === order.listing_id
        ? { ...listing, status: listing.moderation_status === 'approved' ? 'active' : 'draft' }
        : listing));
    } catch (error) {
      setOrderActionErrors((current) => ({
        ...current,
        [order.id]: error instanceof Error ? error.message : 'Could not cancel this order.',
      }));
    } finally {
      setOrderActionLoading(null);
    }
  }

  async function confirmOrderReturnReceived(order: SellerOrder) {
    if (!window.confirm('Confirm that the refunded item has physically been returned and is ready to be assessed?')) return;
    setOrderActionLoading(order.id);
    setOrderActionErrors((current) => ({ ...current, [order.id]: '' }));
    try {
      const { data, error } = await supabase.rpc('confirm_order_return_received', {
        p_order_id: order.id,
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) throw new Error(result?.message || 'Could not record this return.');
      setOrders((current) => current.map((item) => item.id === order.id
        ? { ...item, inventory_returned_at: new Date().toISOString(), inventory_returned_by: user?.id || null }
        : item));
      setListings((current) => current.map((listing) => listing.id === order.listing_id
        ? { ...listing, status: result.listing_status }
        : listing));
    } catch (error) {
      setOrderActionErrors((current) => ({
        ...current,
        [order.id]: error instanceof Error ? error.message : 'Could not record this return.',
      }));
    } finally {
      setOrderActionLoading(null);
    }
  }

  async function submitBuyerReview(order: SellerOrder) {
    setBuyerReviewSubmittingId(order.id);
    setBuyerReviewErrors((current) => ({ ...current, [order.id]: '' }));
    try {
      const { error } = await supabase.rpc('submit_buyer_review', {
        p_order_id: order.id,
        p_rating: buyerReviewRatings[order.id] || 5,
        p_body: buyerReviewBodies[order.id] || '',
      });
      if (error) throw error;
      setReviewedBuyerOrderIds((current) => [...current, order.id]);
    } catch (error) {
      setBuyerReviewErrors((current) => ({
        ...current,
        [order.id]: error instanceof Error ? error.message : 'Could not submit buyer feedback.',
      }));
    } finally {
      setBuyerReviewSubmittingId(null);
    }
  }

  async function toggleBarterAvailability(listing: Listing) {
    setBarterUpdatingId(listing.id);
    setBarterErrors((current) => ({ ...current, [listing.id]: '' }));
    try {
      const { error } = await supabase
        .from('listings')
        .update({ barter_enabled: !listing.barter_enabled })
        .eq('id', listing.id);
      if (error) throw error;
      setListings((current) => current.map((item) => item.id === listing.id
        ? { ...item, barter_enabled: !item.barter_enabled }
        : item));
    } catch (error) {
      setBarterErrors((current) => ({
        ...current,
        [listing.id]: error instanceof Error ? error.message : 'Could not update barter availability.',
      }));
    } finally {
      setBarterUpdatingId(null);
    }
  }

  async function cancelAuctionListing(listing: Listing) {
    setAuctionActionErrors((current) => ({ ...current, [listing.id]: '' }));
    try {
      const { data, error } = await supabase.rpc('cancel_auction_listing', {
        p_listing_id: listing.id,
      });
      if (error) throw error;
      const result = data?.[0];
      if (!result?.success) throw new Error(result?.message || 'Could not cancel this auction.');
      setListings((current) => current.map((item) => item.id === listing.id
        ? { ...item, status: 'draft' }
        : item));
    } catch (error) {
      setAuctionActionErrors((current) => ({
        ...current,
        [listing.id]: error instanceof Error ? error.message : 'Could not cancel this auction.',
      }));
    }
  }

  function shareListing(listing: Listing, platform: 'facebook' | 'x') {
    if (!boutique) return;
    const listingUrl = `${window.location.origin}${window.location.pathname}#/listing/${encodeURIComponent(listing.id)}`;
    const encodedUrl = encodeURIComponent(listingUrl);
    const shareUrl = platform === 'facebook'
      ? `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`
      : `https://twitter.com/intent/tweet?text=${encodeURIComponent(`${listing.title} from ${boutique.name}`)}&url=${encodedUrl}`;

    window.open(shareUrl, '_blank', 'noopener,noreferrer');
  }

  if (!authLoading && !user) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <p className="text-ink-500 mb-4">Sign in to access your seller dashboard.</p>
        <button onClick={() => navigate({ name: 'auth' })} className="btn-primary">Sign In</button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="h-8 w-48 skeleton rounded mb-6" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-24 skeleton rounded-xl" />)}
        </div>
        <div className="h-64 skeleton rounded-2xl" />
      </div>
    );
  }

  if (!boutique) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <Package className="w-12 h-12 text-ink-300 mx-auto mb-4" />
        <h1 className="font-serif text-xl font-bold text-ink-900 mb-2">No boutique yet</h1>
        <p className="text-sm text-ink-500 mb-6">Create your storefront to start selling on ThriftSync.</p>
        <button onClick={() => navigate({ name: 'sell' })} className="btn-primary inline-flex items-center gap-2">
          Open a Boutique <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    );
  }

  const activeListings = listings.filter((l) => l.status === 'active');
  const filteredListings = listingStatusFilter === 'all'
    ? listings
    : listings.filter((listing) => listing.status === listingStatusFilter);
  const listingPageCount = Math.max(1, Math.ceil(filteredListings.length / SELLER_LISTING_PAGE_SIZE));
  const currentListingPage = Math.min(listingPage, listingPageCount - 1);
  const visibleListings = filteredListings.slice(
    currentListingPage * SELLER_LISTING_PAGE_SIZE,
    (currentListingPage + 1) * SELLER_LISTING_PAGE_SIZE,
  );
  const totalViews = listings.reduce((sum, l) => sum + (l.views || 0), 0);
  const gmv = gmvTotal;
  const completionRate = Number(sellerAnalytics?.completion_rate || 0).toFixed(1);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="font-serif text-2xl font-bold text-ink-900">{boutique.name}</h1>
          <p className="text-sm text-ink-500">{boutique.tagline || 'Seller Dashboard'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => setSellerKycModalOpen(true)}
            className="btn-secondary flex items-center gap-2"
          >
            <ShieldCheck className="h-4 w-4" />
            {profile?.kyc_status === 'verified' ? 'Identity verified' : 'Verify identity'}
          </button>
          <button
            type="button"
            onClick={() => setEditingSellerProfile(true)}
            className="btn-secondary flex items-center gap-2"
          >
            <Pencil className="h-4 w-4" /> Edit seller profile
          </button>
          <button onClick={() => navigate({ name: 'sell' })} className="btn-primary flex items-center gap-2">
            <Plus className="w-4 h-4" /> New Listing
          </button>
        </div>
      </div>

      {sellerKycModalOpen && <SellerKycModal onClose={() => setSellerKycModalOpen(false)} />}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard icon={<DollarSign className="w-5 h-5" />} label="Completed Sales" value={formatPrice(gmv)} color="sage" />
        <StatCard icon={<Package className="w-5 h-5" />} label="Active Listings" value={String(activeListings.length)} color="ink" />
        <StatCard icon={<Eye className="w-5 h-5" />} label="Total Views" value={String(totalViews)} color="gold" />
        <StatCard icon={<TrendingUp className="w-5 h-5" />} label="Completion Rate" value={`${completionRate}%`} color="terracotta" />
      </div>

      <div className="mb-6 flex flex-wrap gap-2 border-b border-ink-100" role="tablist" aria-label="Seller dashboard sections">
        {([
          ['inventory', 'Inventory & Analytics'],
          ['orders', 'Orders & Couriers'],
          ['settings', 'Boutique Hours & Settings'],
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`dashboard-tab-${tab}`}
            aria-controls={`dashboard-panel-${tab}`}
            aria-selected={dashboardTab === tab}
            onClick={() => setDashboardTab(tab)}
            className={cn(
              'border-b-2 px-3 py-2 text-sm font-medium',
              dashboardTab === tab
                ? 'border-terracotta-600 text-terracotta-700'
                : 'border-transparent text-ink-500 hover:text-ink-800',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {dashboardTab === 'settings' && (
      <section
        id="dashboard-panel-settings"
        role="tabpanel"
        aria-labelledby="dashboard-tab-settings"
        className="card mb-6 p-4"
      >
        <div className="mb-3">
          <h2 className="text-sm font-medium text-ink-900">Boutique operating hours</h2>
          <p className="mt-1 text-xs text-ink-500">Manage weekly hours separately from your product listings. Thrift Crawl visitors use these to plan arrival times.</p>
        </div>
        <BoutiqueOperatingHoursFields
          hours={boutiqueOperatingHours}
          onChange={(hours) => {
            setHoursSaved(false);
            setBoutiqueOperatingHours(hours);
          }}
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          {hoursError ? <p role="alert" className="text-xs text-terracotta-600">{hoursError}</p> : hoursSaved ? <p className="text-xs text-sage-700">Hours saved.</p> : <span />}
          <button type="button" onClick={() => void saveOperatingHours()} disabled={hoursSaving} className="btn-secondary shrink-0 text-xs">
            {hoursSaving ? 'Saving…' : 'Save hours'}
          </button>
        </div>
      </section>
      )}

      {dashboardTab === 'inventory' && (
      <>
      {salesSummaryError && (
        <p role="alert" className="mb-4 rounded-lg bg-terracotta-50 p-3 text-xs text-terracotta-700">
          {salesSummaryError}
        </p>
      )}
      <div
        id="dashboard-panel-inventory"
        role="tabpanel"
        aria-labelledby="dashboard-tab-inventory"
        className="mb-6"
      >
        <div className="mb-6 grid gap-4 lg:grid-cols-3">
          <section className="card p-4">
            <h2 className="text-sm font-medium text-ink-900">Popular categories</h2>
            <p className="mb-3 mt-1 text-[10px] text-ink-500">Completed sales by listing category</p>
            {sellerAnalytics?.category_sales.length ? (
              <ul className="space-y-2">
                {sellerAnalytics.category_sales.map((category) => (
                  <li key={category.category} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-ink-700">{category.category} · {category.completed_orders} orders</span>
                    <span className="shrink-0 font-medium text-ink-900">{formatPrice(category.completed_sales)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-ink-500">Completed sales will appear here.</p>}
          </section>
          <section className="card p-4">
            <h2 className="text-sm font-medium text-ink-900">Inventory status</h2>
            <p className="mb-3 mt-1 text-[10px] text-ink-500">Current listing counts</p>
            {sellerAnalytics?.inventory_status.length ? (
              <ul className="space-y-2">
                {sellerAnalytics.inventory_status.map((entry) => (
                  <li key={entry.status} className="flex items-center justify-between gap-2 text-xs">
                    <span className="capitalize text-ink-700">{entry.status.replace(/_/g, ' ')}</span>
                    <span className="font-medium text-ink-900">{entry.count}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-ink-500">No listings yet.</p>}
          </section>
          <section className="card p-4">
            <h2 className="text-sm font-medium text-ink-900">Buyer engagement</h2>
            <p className="mb-3 mt-1 text-[10px] text-ink-500">All-time activity across your listings</p>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between gap-2"><dt className="text-ink-700">Product views</dt><dd className="font-medium text-ink-900">{sellerAnalytics?.buyer_engagement.total_views ?? totalViews}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-700">Completed buyers</dt><dd className="font-medium text-ink-900">{sellerAnalytics?.buyer_engagement.unique_buyers ?? 0}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-ink-700">Wishlist saves</dt><dd className="font-medium text-ink-900">{sellerAnalytics?.buyer_engagement.wishlist_saves ?? 0}</dd></div>
              <div className="mt-2 border-t border-ink-100 pt-2 text-ink-500">
                {sellerAnalytics?.completed_order_count ?? 0} completed of {sellerAnalytics?.order_count ?? 0} orders
              </div>
            </dl>
          </section>
        </div>

        <div className="card overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-ink-100 p-4 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-sm font-medium text-ink-900">Your Listings</h2>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Filter listings by status">
                {([
                  ['all', 'All'],
                  ['active', 'Active'],
                  ['sold', 'Sold'],
                  ['exchanged', 'Exchanged'],
                ] as const).map(([status, label]) => {
                  const count = status === 'all'
                    ? listings.length
                    : listings.filter((listing) => listing.status === status).length;
                  return (
                    <button
                      key={status}
                      type="button"
                      aria-pressed={listingStatusFilter === status}
                      onClick={() => {
                        setListingStatusFilter(status);
                        setListingPage(0);
                      }}
                      className={cn(
                        'rounded-full border px-3 py-1 text-xs font-medium',
                        listingStatusFilter === status
                          ? 'border-terracotta-200 bg-terracotta-50 text-terracotta-700'
                          : 'border-ink-200 text-ink-600 hover:bg-ink-50',
                      )}
                    >
                      {label} <span className="ml-1 text-[10px]">{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="divide-y divide-ink-100">
              {listings.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm text-ink-500 mb-3">No listings yet</p>
                  <button onClick={() => navigate({ name: 'sell' })} className="btn-secondary">Create your first listing</button>
                </div>
              ) : filteredListings.length === 0 ? (
                <p className="p-8 text-center text-sm text-ink-500">
                  No {listingStatusFilter} listings.
                </p>
              ) : (
                <>
                {moderationNoticeError && (
                  <p role="alert" className="px-3 py-2 text-xs text-terracotta-700">
                    {moderationNoticeError}
                  </p>
                )}
                {visibleListings.map((listing) => (
                  <div key={listing.id} className="p-3 flex items-center gap-3 hover:bg-ink-50 transition-colors">
                    <div className="w-12 h-14 rounded-lg overflow-hidden bg-ink-100 shrink-0">
                      {listing.images && listing.images[0] && (
                        <img src={listing.images[0]} alt="" className="w-full h-full object-cover" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <button
                        onClick={() => navigate({ name: 'listing', id: listing.id })}
                        className="text-sm font-medium text-ink-900 hover:text-terracotta-600 transition-colors text-left line-clamp-1"
                      >
                        {listing.title}
                      </button>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className={cn(
                          'badge text-[10px]',
                          listing.status === 'active' ? 'bg-sage-50 text-sage-700' : 'bg-ink-100 text-ink-500'
                        )}>
                          {listing.status}
                        </span>
                        {listing.listing_type === 'auction' && (
                          <span className="badge bg-terracotta-50 text-terracotta-600 text-[10px]">
                            <Gavel className="w-2.5 h-2.5" /> Auction
                          </span>
                        )}
                        <span className="text-[10px] text-ink-400 flex items-center gap-0.5">
                          <Eye className="w-2.5 h-2.5" />{listing.views}
                        </span>
                      </div>
                      {listing.moderation_note && (
                        <p className="mt-1 line-clamp-2 text-[10px] text-terracotta-700">
                          Moderator update: {listing.moderation_note}
                        </p>
                      )}
                      {moderationUpdates[listing.id] && (
                        <p className="mt-1 line-clamp-2 text-[10px] text-terracotta-700">
                          {moderationUpdates[listing.id].action.replace(/_/g, ' ')}
                          {moderationUpdates[listing.id].notes && `: ${moderationUpdates[listing.id].notes}`}
                          {moderationUpdates[listing.id].hide_until
                            && ` · Until ${new Date(moderationUpdates[listing.id].hide_until!).toLocaleString()}`}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-2">
                      <p className="text-sm font-semibold text-ink-900">{formatPrice(Number(listing.price))}</p>
                      {!['sold', 'exchanged', 'reserved', 'pending_auction_payment'].includes(listing.status) && (
                        <button
                          type="button"
                          onClick={() => navigate({ name: 'sell', listingId: listing.id })}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
                        >
                          <Pencil className="h-3 w-3" /> Edit listing
                        </button>
                      )}
                      {listing.status === 'active' && (
                        <div className="flex items-center gap-1">
                          {listing.listing_type === 'auction' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setSelectedAuction(listing)}
                                aria-label={`View live bidders for ${listing.title}`}
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-terracotta-700 hover:bg-terracotta-50"
                              >
                                <Gavel className="h-3 w-3" /> Live bidders
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const message = listing.auction_mode === 'ENGLISH'
                                    ? 'Cancel this English auction? This is only allowed before the first bid.'
                                    : 'Cancel this Dutch auction before a buyer claims it?';
                                  if (window.confirm(message)) {
                                    void cancelAuctionListing(listing);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-ink-600 hover:bg-ink-100"
                              >
                                Cancel auction
                              </button>
                            </>
                          )}
                          {listing.listing_type === 'fixed' && (
                            <button
                              type="button"
                              onClick={() => void toggleBarterAvailability(listing)}
                              disabled={barterUpdatingId === listing.id}
                              aria-label={`${listing.barter_enabled ? 'Disable' : 'Enable'} barter for ${listing.title}`}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium hover:bg-sage-50',
                                listing.barter_enabled ? 'text-sage-700' : 'text-ink-600',
                              )}
                            >
                              <ArrowLeftRight className="h-3 w-3" />
                              {barterUpdatingId === listing.id ? 'Saving…' : listing.barter_enabled ? 'Barter on' : 'Enable barter'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => shareListing(listing, 'facebook')}
                            title="Share on Facebook"
                            aria-label={`Share ${listing.title} on Facebook`}
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
                          >
                            <Share2 className="h-3 w-3" /> Facebook
                          </button>
                          <button
                            type="button"
                            onClick={() => shareListing(listing, 'x')}
                            title="Share on X"
                            aria-label={`Share ${listing.title} on X`}
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
                          >
                            <Share2 className="h-3 w-3" /> X
                          </button>
                        </div>
                      )}
                      {barterErrors[listing.id] && (
                        <p role="alert" className="max-w-40 text-right text-[10px] text-terracotta-600">
                          {barterErrors[listing.id]}
                        </p>
                      )}
                      {auctionActionErrors[listing.id] && (
                        <p role="alert" className="max-w-40 text-right text-[10px] text-terracotta-600">
                          {auctionActionErrors[listing.id]}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
                </>
              )}
            </div>
            {filteredListings.length > SELLER_LISTING_PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-ink-100 p-3">
                <button
                  type="button"
                  onClick={() => setListingPage(Math.max(0, currentListingPage - 1))}
                  disabled={currentListingPage === 0}
                  className="btn-secondary px-2 py-1 text-xs disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="text-xs text-ink-500">
                  Page {currentListingPage + 1} of {listingPageCount}
                </span>
                <button
                  type="button"
                  onClick={() => setListingPage(Math.min(listingPageCount - 1, currentListingPage + 1))}
                  disabled={currentListingPage + 1 >= listingPageCount}
                  className="btn-secondary px-2 py-1 text-xs disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>
      </>
      )}

      {dashboardTab === 'orders' && (
      <div id="dashboard-panel-orders" role="tabpanel" aria-labelledby="dashboard-tab-orders">
        <div className="grid items-start gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            {/* Seller transaction history */}
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 p-4">
              <div>
                <h2 className="text-sm font-medium text-ink-900">Transaction History</h2>
                <p className="text-xs text-ink-500">{orderCount} total orders</p>
              </div>
              <div className="flex items-center gap-2">
                {boutique && <SellerSalesCsvExport boutiqueId={boutique.id} refreshKey={orderCount} />}
                <select
                  aria-label="Filter seller transactions by status"
                  value={orderStatusFilter}
                  onChange={(event) => {
                    setOrderStatusFilter(event.target.value);
                    setOrderPage(0);
                  }}
                  className="input-field w-auto py-1.5 text-xs"
                >
                  <option value="all">All statuses</option>
                  {['pending_payment', 'payment_expired', 'escrow_held', 'shipped', 'delivered', 'completed', 'disputed', 'refunded', 'cancelled'].map((status) => (
                    <option key={status} value={status}>{status.replace(/_/g, ' ')}</option>
                  ))}
                </select>
              </div>
            </div>
            {orderLoadError && <p role="alert" className="border-b border-terracotta-100 bg-terracotta-50 p-3 text-xs text-terracotta-700">{orderLoadError}</p>}
            {courierInfoError && <p role="alert" className="border-b border-terracotta-100 bg-terracotta-50 p-3 text-xs text-terracotta-700">{courierInfoError}</p>}
            <div className="divide-y divide-ink-100">
              {orderLoading ? (
                <div className="p-6 text-center text-xs text-ink-500">Loading transactions…</div>
              ) : orders.length === 0 ? (
                <div className="p-6 text-center">
                  <Clock className="w-8 h-8 text-ink-300 mx-auto mb-2" />
                  <p className="text-xs text-ink-500">{orderCount === 0 ? 'No orders match this filter.' : 'No more transactions on this page.'}</p>
                </div>
              ) : (
                orders.map((order) => (
                  <div key={order.id} className="p-3">
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-sm font-medium text-ink-900">{formatPrice(Number(order.amount))}</p>
                      <span className={cn(
                        'badge text-[10px]',
                        order.status === 'escrow_held' ? 'bg-gold-50 text-gold-700' :
                        order.status === 'completed' ? 'bg-sage-50 text-sage-700' :
                        'bg-ink-50 text-ink-600'
                      )}>
                        {order.status.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="text-xs text-ink-600 truncate">
                      {order.listings?.title || 'Item'}
                    </p>
                    <p className="text-xs text-ink-600 truncate">
                      Buyer: {order.buyer?.display_name || `Buyer ${order.buyer_id.slice(0, 8)}`}
                    </p>
                    {order.payment_is_simulated && (
                      <p className="mt-1 text-[10px] font-medium text-gold-700">
                        GCash demo — no payment collected
                      </p>
                    )}
                    {order.payment_method === 'cash_on_delivery' && (
                      <p className="mt-1 text-[10px] font-medium text-blue-700">
                        {order.delivery_method === 'courier'
                          ? `The assigned courier collects ${formatPrice(Number(order.amount))} from the buyer.`
                          : order.pickup_cash_collected_at
                            ? `Cash collection recorded ${new Date(order.pickup_cash_collected_at).toLocaleString()}.`
                            : `Collect ${formatPrice(Number(order.amount))} when the buyer receives the item.`}
                      </p>
                    )}
                    {order.status === 'escrow_held' && order.payment_method === 'cash_on_delivery' && (
                      <div className="mt-2">
                        {orderActionErrors[order.id] && (
                          <p role="alert" className="mb-1 text-xs text-terracotta-600">{orderActionErrors[order.id]}</p>
                        )}
                        <button
                          type="button"
                          onClick={() => void cancelCashOnDeliveryOrder(order)}
                          disabled={orderActionLoading === order.id}
                          className="inline-flex items-center gap-1 text-xs text-terracotta-700 hover:text-terracotta-900"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {orderActionLoading === order.id ? 'Cancelling…' : 'Cancel unshipped order'}
                        </button>
                      </div>
                    )}
                    {order.status === 'refunded' && !order.inventory_returned_at && (
                      <div className="mt-2">
                        {orderActionErrors[order.id] && (
                          <p role="alert" className="mb-1 text-xs text-terracotta-600">{orderActionErrors[order.id]}</p>
                        )}
                        <button
                          type="button"
                          onClick={() => void confirmOrderReturnReceived(order)}
                          disabled={orderActionLoading === order.id}
                          className="inline-flex items-center gap-1 text-xs text-sage-700 hover:text-sage-900"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {orderActionLoading === order.id ? 'Recording…' : 'Confirm item returned'}
                        </button>
                      </div>
                    )}
                    {order.inventory_returned_at && (
                      <p className="mt-1 text-[10px] text-sage-700">
                        Returned {new Date(order.inventory_returned_at).toLocaleDateString()} · listing {order.listing_id.slice(0, 8)}
                      </p>
                    )}
                    <OrderComplaintAction orderId={order.id} />
                    <p className="text-xs text-ink-400">{formatTimeAgo(order.created_at)}</p>
                    {order.delivery_method === 'locker' && !['completed', 'refunded'].includes(order.status) && (
                      <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
                        This order uses a retired pickup method. Contact the buyer to arrange courier delivery or local pickup.
                      </p>
                    )}
                    {order.delivery_method === 'courier' && (
                      <div className="mt-3 rounded-lg border border-sage-200 bg-sage-50 p-3">
                        <p className="text-xs font-medium text-sage-900">
                          Delivery progress: {courierDeliveryProgress[order.id]?.status.replace(/_/g, ' ') || 'waiting for driver assignment'}
                        </p>
                        {order.status === 'escrow_held'
                          && (!courierDeliveryProgress[order.id]
                            || ['assigned', 'accepted', 'cancelled'].includes(courierDeliveryProgress[order.id].status)) && (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              void assignSellerCourier(order);
                            }}
                            className="mt-2 flex flex-col gap-2 sm:flex-row"
                          >
                            <select
                              aria-label={`Driver for ${order.listings?.title || 'order'}`}
                              value={selectedCourierIds[order.id] || courierDeliveryProgress[order.id]?.courier_id || ''}
                              onChange={(event) => setSelectedCourierIds((current) => ({
                                ...current,
                                [order.id]: event.target.value,
                              }))}
                              required
                              className="input-field min-w-0 flex-1 text-xs"
                            >
                              <option value="">Choose one of your drivers</option>
                              {sellerCouriers
                                .filter((courier) => courier.account_role === 'courier'
                                  && courier.account_status === 'active'
                                  && courier.is_active
                                  && courier.license_valid)
                                .map((courier) => (
                                  <option key={courier.courier_id} value={courier.courier_id}>
                                    {courier.display_name}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="submit"
                              disabled={orderActionLoading === order.id || !sellerCouriers.some((courier) =>
                                courier.account_role === 'courier'
                                && courier.account_status === 'active'
                                && courier.is_active
                                && courier.license_valid)}
                              className="btn-primary shrink-0 text-xs"
                            >
                              {orderActionLoading === order.id
                                ? 'Assigning…'
                                : courierDeliveryProgress[order.id] ? 'Change driver' : 'Assign driver'}
                            </button>
                          </form>
                        )}
                        {order.status === 'escrow_held' && !courierDeliveryProgress[order.id]
                          && !sellerCouriers.some((courier) => courier.account_role === 'courier'
                            && courier.account_status === 'active'
                            && courier.is_active) && (
                          <p className="mt-2 text-xs text-sage-800">Invite or link an active driver above to assign this delivery.</p>
                        )}
                        {orderActionErrors[order.id] && (
                          <p role="alert" className="mt-2 text-xs text-terracotta-700">{orderActionErrors[order.id]}</p>
                        )}
                        {courierDeliveryProgress[order.id]?.tracking_code && (
                          <p className="mt-1 font-mono text-[10px] text-sage-700">
                            Tracking: {courierDeliveryProgress[order.id].tracking_code}
                          </p>
                        )}
                        {courierDeliveryProgress[order.id]?.events.length > 0 && (
                          <ol className="mt-2 space-y-1 border-t border-sage-200 pt-2">
                            {courierDeliveryProgress[order.id].events.map((event) => (
                              <li key={event.id} className="text-[10px] text-sage-800">
                                {event.event_type.replace(/_/g, ' ')} · {new Date(event.created_at).toLocaleString()}
                              </li>
                            ))}
                          </ol>
                        )}
                        {courierPickupInfos[order.id] ? (
                          <div className="mt-2 border-t border-sage-200 pt-2">
                            <p className="text-xs font-medium text-sage-900">
                              Driver assigned: {courierPickupInfos[order.id].courier_name}
                            </p>
                            <p className="mt-1 text-xs text-sage-800">
                              Give the courier this pickup code in person when handing over the parcel:
                              <span className="ml-1 font-mono font-bold tracking-wider">{courierPickupInfos[order.id].pickup_code}</span>
                            </p>
                            <HandoffCodeQr code={courierPickupInfos[order.id].pickup_code} label="Seller pickup code" />
                          </div>
                        ) : order.status === 'escrow_held' && !courierDeliveryProgress[order.id] ? (
                          <p className="mt-2 text-xs text-sage-800">Waiting for you to assign one of your active drivers.</p>
                        ) : null}
                      </div>
                    )}
                    {order.status === 'escrow_held' && order.delivery_method === 'pickup' && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void markOrderShipped(order);
                        }}
                        className="mt-3 space-y-2"
                      >
                        <div className="flex gap-2">
                          <input
                            value={trackingNumbers[order.id] || ''}
                            onChange={(event) => setTrackingNumbers((current) => ({ ...current, [order.id]: event.target.value }))}
                            placeholder="Tracking number"
                            aria-label="Shipment tracking number"
                            maxLength={200}
                            required
                            className="input-field min-w-0 flex-1 text-xs"
                          />
                          <button
                            type="submit"
                            disabled={orderActionLoading === order.id}
                            className="btn-secondary shrink-0 px-2 text-xs inline-flex items-center gap-1"
                          >
                            <Truck className="w-3.5 h-3.5" />
                            {orderActionLoading === order.id ? 'Saving…' : 'Mark shipped'}
                          </button>
                        </div>
                        {orderActionErrors[order.id] && (
                          <p role="alert" className="text-xs text-terracotta-600">{orderActionErrors[order.id]}</p>
                        )}
                      </form>
                    )}
                    {order.status === 'shipped' && order.delivery_method === 'pickup' && (
                      <SellerLocalPickupConfirmation
                        orderId={order.id}
                        paymentMethod={order.payment_method}
                        amount={order.amount}
                        onConfirmed={() => setOrders((current) => current.map((item) => item.id === order.id
                          ? { ...item, status: 'delivered' }
                          : item))}
                      />
                    )}
                    {order.status === 'completed' && (
                      <div className="mt-3 border-t border-ink-100 pt-3">
                        {reviewedBuyerOrderIds.includes(order.id) ? (
                          <p className="text-xs text-sage-700">Buyer feedback submitted for this completed order.</p>
                        ) : (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              void submitBuyerReview(order);
                            }}
                            className="space-y-2"
                          >
                            <div>
                              <p className="text-xs font-medium text-ink-800">Rate this buyer</p>
                              <p className="text-[10px] text-ink-500">Only available after a completed order.</p>
                            </div>
                            <div className="flex" role="group" aria-label="Buyer rating">
                              {[1, 2, 3, 4, 5].map((rating) => (
                                <button
                                  key={rating}
                                  type="button"
                                  onClick={() => setBuyerReviewRatings((current) => ({ ...current, [order.id]: rating }))}
                                  aria-label={`${rating} stars for buyer`}
                                  className="p-0.5"
                                >
                                  <Star className={`h-4 w-4 ${rating <= (buyerReviewRatings[order.id] || 5) ? 'fill-gold-500 text-gold-500' : 'text-ink-200'}`} />
                                </button>
                              ))}
                            </div>
                            <textarea
                              value={buyerReviewBodies[order.id] || ''}
                              onChange={(event) => setBuyerReviewBodies((current) => ({ ...current, [order.id]: event.target.value }))}
                              maxLength={2000}
                              placeholder="Optional feedback about the transaction"
                              className="input-field min-h-16 resize-y text-xs"
                            />
                            {buyerReviewErrors[order.id] && <p role="alert" className="text-xs text-terracotta-600">{buyerReviewErrors[order.id]}</p>}
                            <button type="submit" disabled={buyerReviewSubmittingId === order.id} className="btn-secondary text-xs">
                              {buyerReviewSubmittingId === order.id ? 'Submitting…' : 'Submit buyer rating'}
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
            {orderCount > SELLER_ORDER_PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-ink-100 p-3">
                <button
                  type="button"
                  onClick={() => setOrderPage((page) => Math.max(0, page - 1))}
                  disabled={orderPage === 0 || orderLoading}
                  className="btn-secondary px-2 py-1 text-xs disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="text-xs text-ink-500">Page {orderPage + 1} of {Math.ceil(orderCount / SELLER_ORDER_PAGE_SIZE)}</span>
                <button
                  type="button"
                  onClick={() => setOrderPage((page) => page + 1)}
                  disabled={(orderPage + 1) * SELLER_ORDER_PAGE_SIZE >= orderCount || orderLoading}
                  className="btn-secondary px-2 py-1 text-xs disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            )}
          </div>
          </div>
          {boutique && (
            <section className="card p-4">
              <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium text-ink-900">Your Delivery Drivers</h2>
                  <p className="mt-1 text-xs text-ink-500">
                    Drivers need an approved, unexpired license before they can be activated or assigned.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadSellerCouriers()}
                  disabled={courierManagementLoading}
                  className="btn-secondary px-2 py-1 text-[10px]"
                >
                  Refresh
                </button>
              </div>
              <form onSubmit={(event) => void inviteCourier(event)} className="grid gap-2">
                <input
                  value={courierInviteName}
                  onChange={(event) => setCourierInviteName(event.target.value)}
                  placeholder="Driver's name"
                  aria-label="Driver name"
                  minLength={2}
                  maxLength={80}
                  required
                  className="input-field text-xs"
                />
                <input
                  type="email"
                  value={courierInviteEmail}
                  onChange={(event) => setCourierInviteEmail(event.target.value)}
                  placeholder="Driver's email"
                  aria-label="Driver email"
                  maxLength={254}
                  required
                  className="input-field text-xs"
                />
                <button
                  type="submit"
                  disabled={courierInviteLoading || courierManagementLoading}
                  className="btn-primary text-xs"
                >
                  {courierInviteLoading ? 'Sending invite…' : 'Invite a new driver'}
                </button>
                <button
                  type="button"
                  onClick={() => void linkExistingCourier()}
                  disabled={courierInviteLoading || courierManagementLoading || !courierInviteEmail.trim()}
                  className="btn-secondary text-xs"
                >
                  Link existing courier by email
                </button>
              </form>
              {courierManagementError && (
                <p role="alert" className="mt-3 rounded-lg bg-terracotta-50 p-2 text-xs text-terracotta-700">
                  {courierManagementError}
                </p>
              )}
              {courierManagementMessage && (
                <p role="status" className="mt-3 rounded-lg bg-sage-50 p-2 text-xs text-sage-700">
                  {courierManagementMessage}
                </p>
              )}
              <div className="mt-3 divide-y divide-ink-100 rounded-lg border border-ink-100">
                {courierManagementLoading ? (
                  <p className="p-3 text-xs text-ink-500">Loading drivers…</p>
                ) : sellerCouriers.length === 0 ? (
                  <p className="p-3 text-xs text-ink-500">No drivers are linked to your boutique yet.</p>
                ) : sellerCouriers.map((courier) => (
                  <div key={courier.courier_id} className="flex items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-ink-800">{courier.display_name || 'Unnamed driver'}</p>
                      <p className="text-[10px] text-ink-500">
                        {courier.account_role === 'courier' && courier.account_status === 'active'
                          ? !courier.license_valid
                            ? courier.license_status === 'pending'
                              ? 'Driver license pending administrator review'
                              : courier.license_status === 'approved' && courier.license_expires_on
                                ? `Driver license expired ${new Date(`${courier.license_expires_on}T00:00:00`).toLocaleDateString()}`
                                : 'Driver license verification required'
                            : courier.is_active ? 'Verified and ready for assignments' : 'Verified but paused'
                          : 'Account unavailable'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleCourierActive(courier)}
                      disabled={courier.account_role !== 'courier'
                        || courier.account_status !== 'active'
                        || (!courier.license_valid && !courier.is_active)}
                      className="btn-secondary shrink-0 px-2 py-1 text-[10px]"
                    >
                      {courier.is_active ? 'Pause' : 'Reactivate'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
      )}
      {editingSellerProfile && user && profile && boutique.seller_id === user.id && (
        <SellerProfileEditor
          userId={user.id}
          profile={profile}
          boutique={boutique}
          onClose={() => setEditingSellerProfile(false)}
          onBoutiqueSaved={setBoutique}
        />
      )}
      {selectedAuction && (
        <SellerLiveAuctionBiddersModal
          open={Boolean(selectedAuction)}
          listingId={selectedAuction.id}
          listingTitle={selectedAuction.title}
          onClose={() => setSelectedAuction(null)}
        />
      )}
    </div>
  );
}

function StatCard({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: string; color: 'sage' | 'ink' | 'gold' | 'terracotta' }) {
  const colors = {
    sage: 'bg-sage-50 text-sage-700',
    ink: 'bg-ink-100 text-ink-700',
    gold: 'bg-gold-50 text-gold-700',
    terracotta: 'bg-terracotta-50 text-terracotta-700',
  };
  return (
    <div className="card p-4">
      <div className={cn('w-10 h-10 rounded-lg flex items-center justify-center mb-3', colors[color])}>
        {icon}
      </div>
      <p className="font-serif text-xl font-bold text-ink-900">{value}</p>
      <p className="text-xs text-ink-500">{label}</p>
    </div>
  );
}
