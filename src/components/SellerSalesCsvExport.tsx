import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { downloadSecureCsv, type CsvValue } from '@/utils/exportCsv.js';

const EXPORTABLE_ORDER_STATUSES = [
  'pending_payment',
  'pending_auction_payment',
  'escrow_held',
  'in_escrow',
  'shipped',
  'delivered',
  'disputed',
  'completed',
] as const;
const PAGE_SIZE = 500;
const CSV_HEADERS = [
  'Order ID',
  'Tracking Code',
  'Item Title',
  'Sale Type',
  'Gross Amount (PHP)',
  'Escrow Fee (PHP)',
  'Net Payout (PHP)',
  'Order Status',
  'Buyer Handle',
  'Completed At',
];

type ExportOrder = {
  id: string;
  buyer_id: string;
  amount: number | string;
  status: string;
  created_at: string;
  completed_at: string | null;
  tracking_number: string | null;
  listings: { title: string; listing_type: string } | { title: string; listing_type: string }[] | null;
};
type ExportTradeItem = { id: string; trade_offer_id: string; title_snapshot: string };
type ExportTrade = {
  id: string;
  initiator_id: string;
  recipient_id: string;
  status: string;
  cash_top_up: number | string;
  completed_at: string | null;
};

function throwOnQueryError(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

async function fetchAllSellerOrders(boutiqueId: string): Promise<ExportOrder[]> {
  const orders: ExportOrder[] = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('orders')
      .select('id,buyer_id,amount,status,created_at,completed_at,tracking_number,listings(title,listing_type)')
      .eq('boutique_id', boutiqueId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    throwOnQueryError(error);
    const page = (data || []) as ExportOrder[];
    orders.push(...page);
    if (page.length < PAGE_SIZE) return orders;
  }
}

async function fetchSellerTrackingCodes(orderIds: string[]): Promise<Map<string, string>> {
  const trackingCodes = new Map<string, string>();

  for (let offset = 0; offset < orderIds.length; offset += PAGE_SIZE) {
    const orderIdBatch = orderIds.slice(offset, offset + PAGE_SIZE);
    const { data, error } = await supabase
      .from('delivery_jobs')
      .select('order_id,tracking_code')
      .in('order_id', orderIdBatch);
    throwOnQueryError(error);
    for (const job of data || []) {
      if (job.tracking_code) trackingCodes.set(job.order_id, job.tracking_code);
    }
  }

  return trackingCodes;
}

async function fetchSellerTrades(boutiqueId: string, userId: string): Promise<{
  trades: ExportTrade[];
  trackingCodes: Map<string, string>;
  itemTitles: Map<string, string>;
}> {
  const listingIds: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('listings')
      .select('id')
      .eq('boutique_id', boutiqueId)
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    throwOnQueryError(error);
    const page = data || [];
    listingIds.push(...page.map((listing) => listing.id));
    if (page.length < PAGE_SIZE) break;
  }
  if (listingIds.length === 0) return { trades: [], trackingCodes: new Map(), itemTitles: new Map() };

  const tradeItems: ExportTradeItem[] = [];
  for (let offset = 0; offset < listingIds.length; offset += PAGE_SIZE) {
    const listingIdBatch = listingIds.slice(offset, offset + PAGE_SIZE);
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('trade_items')
        .select('id,trade_offer_id,title_snapshot')
        .in('listing_id', listingIdBatch)
        .order('id', { ascending: false })
        .range(from, from + PAGE_SIZE - 1);
      throwOnQueryError(error);
      const page = (data || []) as ExportTradeItem[];
      tradeItems.push(...page);
      if (page.length < PAGE_SIZE) break;
    }
  }

  const tradeIds = [...new Set(tradeItems.map((item) => item.trade_offer_id))];
  if (tradeIds.length === 0) return { trades: [], trackingCodes: new Map(), itemTitles: new Map() };

  const trades: ExportTrade[] = [];
  for (let offset = 0; offset < tradeIds.length; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('trade_offers')
      .select('id,initiator_id,recipient_id,status,cash_top_up,completed_at')
      .in('id', tradeIds.slice(offset, offset + PAGE_SIZE));
    throwOnQueryError(error);
    trades.push(...(data || []) as ExportTrade[]);
  }

  const trackingCodes = new Map<string, string>();
  const titlesByTrade = new Map<string, string[]>();
  for (const item of tradeItems) {
    const titles = titlesByTrade.get(item.trade_offer_id) || [];
    titles.push(item.title_snapshot);
    titlesByTrade.set(item.trade_offer_id, titles);
  }
  const itemTitles = new Map(
    [...titlesByTrade].map(([tradeId, titles]) => [tradeId, [...new Set(titles)].join(' + ')]),
  );
  for (let offset = 0; offset < tradeIds.length; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('trade_shipments')
      .select('trade_offer_id,tracking_number,sender_id')
      .eq('sender_id', userId)
      .in('trade_offer_id', tradeIds.slice(offset, offset + PAGE_SIZE));
    throwOnQueryError(error);
    for (const shipment of data || []) {
      if (shipment.tracking_number) trackingCodes.set(shipment.trade_offer_id, shipment.tracking_number);
    }
  }

  return { trades, trackingCodes, itemTitles };
}

function formatPhp(amount: number): string {
  if (!Number.isFinite(amount)) throw new Error('A transaction has an invalid amount.');
  return `₱${amount.toFixed(2)}`;
}

export function SellerSalesCsvExport({
  boutiqueId,
  refreshKey,
}: {
  boutiqueId: string;
  refreshKey: number;
}) {
  const { user } = useAuth();
  const [eligibleOrderCount, setEligibleOrderCount] = useState<number | null>(null);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setEligibleOrderCount(null);
    setAvailabilityError(null);
    void (async () => {
      try {
        const { count, error } = await supabase
          .from('orders')
          .select('id', { count: 'exact', head: true })
          .eq('boutique_id', boutiqueId)
          .in('status', [...EXPORTABLE_ORDER_STATUSES]);
        if (cancelled) return;
        if (error) {
          setAvailabilityError(`Could not check export availability: ${error.message}`);
          setEligibleOrderCount(0);
          return;
        }
        setEligibleOrderCount(count || 0);
      } catch (error) {
        if (cancelled) return;
        setAvailabilityError(`Could not check export availability: ${error instanceof Error ? error.message : 'Unexpected error.'}`);
        setEligibleOrderCount(0);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boutiqueId, refreshKey]);

  async function exportSales(): Promise<void> {
    if (!user || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const orders = await fetchAllSellerOrders(boutiqueId);
      const orderTracking = await fetchSellerTrackingCodes(orders.map((order) => order.id));
      const { trades, trackingCodes: tradeTracking, itemTitles } = await fetchSellerTrades(boutiqueId, user.id);
      if (orders.length === 0 && trades.length === 0) {
        throw new Error('No seller transactions were found. Refresh the dashboard and try again.');
      }

      const buyerHandles = new Map<string, string>();
      const buyerHandle = (id: string): string => {
        if (!buyerHandles.has(id)) buyerHandles.set(id, `Buyer-${String(buyerHandles.size + 1).padStart(3, '0')}`);
        return buyerHandles.get(id)!;
      };
      const orderRows: CsvValue[][] = orders.map((order) => {
        const listing = Array.isArray(order.listings) ? order.listings[0] : order.listings;
        const gross = Number(order.amount);
        const listingType = listing?.listing_type.toLowerCase();
        return [
          order.id,
          orderTracking.get(order.id) || order.tracking_number || '',
          listing?.title || '',
          listingType === 'auction' ? 'Auction' : 'Direct',
          formatPhp(gross),
          formatPhp(0),
          formatPhp(gross),
          order.status,
          buyerHandle(order.buyer_id),
          order.status === 'completed' ? order.completed_at || '' : '',
        ];
      });
      const tradeRows: CsvValue[][] = trades
        .filter((trade) => trade.status !== 'REJECTED')
        .map((trade) => {
          const counterpartId = trade.initiator_id === user.id ? trade.recipient_id : trade.initiator_id;
          const gross = trade.recipient_id === user.id ? Number(trade.cash_top_up) : 0;
          return [
            `TRADE-${trade.id}`,
            tradeTracking.get(trade.id) || '',
            itemTitles.get(trade.id) || 'Barter trade',
            'Barter',
            formatPhp(gross),
            formatPhp(0),
            formatPhp(gross),
            trade.status,
            buyerHandle(counterpartId),
            trade.status === 'COMPLETED' ? trade.completed_at || '' : '',
          ];
        });

      downloadSecureCsv('seller-sales', CSV_HEADERS, [...orderRows, ...tradeRows]);
    } catch (error) {
      setExportError(`Could not export seller transactions: ${error instanceof Error ? error.message : 'Unexpected error.'}`);
    } finally {
      setExporting(false);
    }
  }

  const disabled = !user || exporting || eligibleOrderCount === null || eligibleOrderCount === 0;
  const disabledReason = availabilityError
    || (eligibleOrderCount === 0 ? 'Export is available after you have at least one active or completed order.' : '');

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => void exportSales()}
        disabled={disabled}
        title={disabledReason || 'No fee or payout is recorded; net payout equals gross amount.'}
        aria-label="Export Sales CSV. No fee or payout is recorded; net payout equals gross amount."
        className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 px-2.5 py-1.5 text-xs font-medium text-ink-700 hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        {exporting ? 'Exporting…' : 'Export Sales CSV'}
      </button>
      {availabilityError && <span role="alert" className="max-w-48 text-[10px] text-terracotta-600">{availabilityError}</span>}
      {exportError && <span role="alert" className="max-w-48 text-[10px] text-terracotta-600">{exportError}</span>}
    </div>
  );
}
