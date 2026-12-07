import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type KycAuditLog = {
  id: string;
  seller_id: string;
  kyc_status: 'verified' | 'manual_review';
  kyc_id_type: string | null;
  kyc_audit_reason: string;
  created_at: string;
};
type SellerProfile = {
  id: string;
  display_name: string;
  kyc_status: string;
};
type KycQueueItem = KycAuditLog & { seller_name: string };

export function AdminKycQueue({ refreshKey }: { refreshKey: number }) {
  const [verifiedLogs, setVerifiedLogs] = useState<KycQueueItem[]>([]);
  const [exceptions, setExceptions] = useState<KycQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    const { data: logs, error: logsError } = await supabase
      .from('seller_kyc_audit_logs')
      .select('id, seller_id, kyc_status, kyc_id_type, kyc_audit_reason, created_at')
      .in('kyc_status', ['verified', 'manual_review'])
      .order('created_at', { ascending: false })
      .limit(100);
    if (logsError) {
      setError(`Could not load seller KYC audit logs: ${logsError.message}`);
      setVerifiedLogs([]);
      setExceptions([]);
      setLoading(false);
      return;
    }

    const auditRows = (logs || []) as KycAuditLog[];
    const sellerIds = [...new Set(auditRows.map((row) => row.seller_id))];
    if (sellerIds.length === 0) {
      setVerifiedLogs([]);
      setExceptions([]);
      setError(null);
      setLoading(false);
      return;
    }

    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('id, display_name, kyc_status')
      .in('id', sellerIds);
    if (profilesError) {
      setError(`Could not load seller names and current KYC states: ${profilesError.message}`);
      setVerifiedLogs([]);
      setExceptions([]);
      setLoading(false);
      return;
    }

    const profileById = new Map(
      ((profiles || []) as SellerProfile[]).map((profile) => [profile.id, profile]),
    );
    const latestBySeller = new Map<string, KycAuditLog>();
    auditRows.forEach((row) => {
      if (!latestBySeller.has(row.seller_id)) latestBySeller.set(row.seller_id, row);
    });

    const currentRows = [...latestBySeller.values()].flatMap((row) => {
      const profile = profileById.get(row.seller_id);
      if (!profile || profile.kyc_status !== row.kyc_status) return [];
      return [{ ...row, seller_name: profile.display_name || 'Seller' }];
    });
    setVerifiedLogs(currentRows.filter((row) => row.kyc_status === 'verified'));
    setExceptions(currentRows.filter((row) => row.kyc_status === 'manual_review'));
    setError(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue, refreshKey]);

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold text-ink-900">Seller KYC audit</h2>
          <p className="mt-1 text-xs text-ink-500">Automated outcomes and non-sensitive exceptions only. Raw ID images are never available in this queue.</p>
        </div>
        <button type="button" onClick={() => void loadQueue()} disabled={loading} className="btn-secondary inline-flex items-center gap-2 text-sm">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {loading ? (
        <p className="py-12 text-center text-sm text-ink-500">Loading KYC audit…</p>
      ) : (
        <div className="space-y-6">
          <section aria-labelledby="seller-kyc-exceptions">
            <h3 id="seller-kyc-exceptions" className="mb-2 text-sm font-semibold text-ink-900">Exception queue</h3>
            {exceptions.length === 0 ? (
              <div className="card p-4 text-sm text-ink-500">No seller identity checks require exception review.</div>
            ) : (
              <div className="space-y-2">
                {exceptions.map((item) => (
                  <article key={item.id} className="card flex flex-wrap items-start justify-between gap-3 p-4">
                    <div>
                      <p className="font-medium text-ink-900">{item.seller_name}</p>
                      <p className="mt-1 text-xs text-amber-800">Under exception review · {item.kyc_id_type || 'ID type not confirmed'}</p>
                      <p className="mt-1 text-xs text-ink-600">{item.kyc_audit_reason}</p>
                    </div>
                    <p className="text-xs text-ink-500">{new Date(item.created_at).toLocaleString()}</p>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="seller-kyc-verified">
            <h3 id="seller-kyc-verified" className="mb-2 text-sm font-semibold text-ink-900">Verified sellers</h3>
            {verifiedLogs.length === 0 ? (
              <div className="card p-4 text-sm text-ink-500">No automated seller identity checks have passed yet.</div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-ink-200 bg-white">
                <table className="w-full min-w-[32rem] text-left text-xs">
                  <thead className="border-b border-ink-200 bg-ink-50 text-ink-600">
                    <tr>
                      <th className="px-4 py-3 font-medium">Seller</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">ID type</th>
                      <th className="px-4 py-3 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verifiedLogs.map((item) => (
                      <tr key={item.id} className="border-b border-ink-100 last:border-0">
                        <td className="px-4 py-3 text-ink-900">{item.seller_name}</td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1 text-sage-700">
                            <ShieldCheck className="h-3.5 w-3.5" /> Verified
                          </span>
                        </td>
                        <td className="px-4 py-3 text-ink-700">{item.kyc_id_type || 'Not recorded'}</td>
                        <td className="px-4 py-3 text-ink-600">{new Date(item.created_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
