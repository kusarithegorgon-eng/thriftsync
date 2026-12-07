import { useState } from 'react';
import { Download } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { downloadSecureCsv, type CsvValue } from '@/utils/exportCsv.js';

const PAGE_SIZE = 500;
const LEDGER_HEADERS = [
  'Order ID',
  'Tracking Code',
  'Gross Total (PHP)',
  'Escrow Status',
  'Dispute Flagged',
  'Created At',
  'Settled At',
];
const KYC_HEADERS = [
  'User ID (Short Hash)',
  'Role',
  'KYC Status',
  'Detected ID Type',
  'Verification Method',
  'Verified At',
];

type ExportReport = 'ledger' | 'kyc';
type LedgerRecord = {
  order_id: string;
  tracking_code: string | null;
  gross_total: number | string;
  escrow_status: string;
  dispute_flagged: boolean;
  created_at: string;
  settled_at: string | null;
};
type SellerKycRecord = {
  seller_id: string;
  kyc_status: string;
  kyc_id_type: string | null;
  created_at: string;
};
type CourierKycRecord = {
  courier_id: string;
  status: string;
  document_type: string;
  verified_id_type: string | null;
  verification_method: string;
  submitted_at: string;
  reviewed_at: string | null;
};

function throwOnQueryError(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

function formatPhp(value: number | string): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error('The ledger contains an invalid amount.');
  return `₱${amount.toFixed(2)}`;
}

async function fetchKycRows<T>(table: string, columns: string, orderColumn: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderColumn, { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    throwOnQueryError(error);
    const page = (data || []) as T[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

function getHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function createShortUserHashes(userIds: string[]): Promise<Map<string, string>> {
  const salt = getHex(crypto.getRandomValues(new Uint8Array(16)));
  const hashes = new Map<string, string>();
  for (const userId of new Set(userIds)) {
    const input = new TextEncoder().encode(`${salt}:${userId}`);
    const digest = await crypto.subtle.digest('SHA-256', input);
    hashes.set(userId, getHex(new Uint8Array(digest)).slice(0, 12));
  }
  return hashes;
}

async function exportLedger(): Promise<void> {
  const records: LedgerRecord[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .rpc('export_admin_escrow_ledger')
      .order('created_at', { ascending: false })
      .order('order_id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    throwOnQueryError(error);
    const page = (data || []) as LedgerRecord[];
    records.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  const rows: CsvValue[][] = records.map((record) => [
    record.order_id,
    record.tracking_code || '',
    formatPhp(record.gross_total),
    record.escrow_status,
    record.dispute_flagged ? 'Yes' : 'No',
    record.created_at,
    record.settled_at || '',
  ]);
  downloadSecureCsv('admin-escrow-gmv-ledger', LEDGER_HEADERS, rows);
}

async function exportKycAudit(): Promise<void> {
  const [sellerRecords, courierRecords] = await Promise.all([
    fetchKycRows<SellerKycRecord>(
      'seller_kyc_audit_logs',
      'seller_id,kyc_status,kyc_id_type,created_at',
      'created_at',
    ),
    fetchKycRows<CourierKycRecord>(
      'courier_license_submissions',
      'courier_id,status,document_type,verified_id_type,verification_method,submitted_at,reviewed_at',
      'submitted_at',
    ),
  ]);
  const userHashes = await createShortUserHashes([
    ...sellerRecords.map((record) => record.seller_id),
    ...courierRecords.map((record) => record.courier_id),
  ]);
  const rows: CsvValue[][] = [
    ...sellerRecords.map((record) => [
      userHashes.get(record.seller_id) || '',
      'Seller',
      record.kyc_status,
      record.kyc_id_type || '',
      'Automated Vision',
      record.kyc_status === 'verified' ? record.created_at : '',
    ]),
    ...courierRecords.map((record) => [
      userHashes.get(record.courier_id) || '',
      'Courier',
      record.status === 'approved' ? 'verified' : record.status === 'needs_review' ? 'manual_review' : record.status,
      record.verified_id_type || record.document_type || '',
      record.verification_method === 'groq_vision'
        ? 'Automated Image Check'
        : record.verification_method === 'smile_id'
          ? 'Automated Check'
          : 'Manual Review',
      record.status === 'approved' ? record.reviewed_at || '' : '',
    ]),
  ];
  downloadSecureCsv('admin-kyc-verification-audit', KYC_HEADERS, rows);
}

export function AdminAuditCsvExport() {
  const [report, setReport] = useState<ExportReport>('ledger');
  const [exporting, setExporting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function exportReport(): Promise<void> {
    if (exporting) return;
    setExporting(true);
    setErrorMessage(null);
    try {
      if (report === 'ledger') await exportLedger();
      else await exportKycAudit();
    } catch (error) {
      setErrorMessage(`Could not export the audit report: ${error instanceof Error ? error.message : 'Unexpected error.'}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="card mt-6 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h3 className="text-sm font-semibold text-ink-900">Escrow &amp; KYC Oversight</h3>
          <p className="mt-1 max-w-2xl text-xs text-ink-500">
            Export minimized audit data only. Settled At reflects order completion; the platform does not currently record seller payout settlements.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="admin-audit-report">Audit report</label>
          <select
            id="admin-audit-report"
            value={report}
            onChange={(event) => setReport(event.target.value as ExportReport)}
            disabled={exporting}
            className="input-field w-auto py-1.5 text-xs"
          >
            <option value="ledger">Escrow &amp; GMV Ledger</option>
            <option value="kyc">KYC Verification Audit Log</option>
          </select>
          <button
            type="button"
            onClick={() => void exportReport()}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 px-3 py-2 text-xs font-medium text-ink-700 hover:bg-ink-50 disabled:cursor-wait disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            {exporting ? 'Exporting…' : 'Export Audit CSV'}
          </button>
        </div>
      </div>
      {errorMessage && <p role="alert" className="mt-3 text-xs text-terracotta-600">{errorMessage}</p>}
    </section>
  );
}
