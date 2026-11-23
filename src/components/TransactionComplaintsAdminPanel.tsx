import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type TransactionComplaint = {
  id: string;
  order_id: string;
  reporter_id: string;
  category: string;
  description: string;
  status: 'pending' | 'under_review' | 'resolved' | 'dismissed';
  admin_notes: string | null;
  created_at: string;
};

export function TransactionComplaintsAdminPanel({ refreshKey }: { refreshKey: number }) {
  const [complaints, setComplaints] = useState<TransactionComplaint[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadComplaints = useCallback(async () => {
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('order_transaction_complaints')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (loadError) {
      setError(`Could not load transaction complaints: ${loadError.message}`);
      setComplaints([]);
    } else {
      setComplaints((data || []) as TransactionComplaint[]);
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadComplaints();
  }, [loadComplaints, refreshKey]);

  async function reviewComplaint(id: string, decision: 'review' | 'resolve' | 'dismiss') {
    setActionId(id);
    setError(null);
    setMessage(null);
    const { data, error: reviewError } = await supabase.rpc('review_order_transaction_complaint', {
      p_complaint_id: id,
      p_decision: decision,
      p_admin_notes: notes[id]?.trim() || null,
    });
    if (reviewError) {
      setError(`Could not update the transaction complaint: ${reviewError.message}`);
      setActionId(null);
      return;
    }
    const result = (data as { success: boolean; message: string }[] | null)?.[0];
    if (!result?.success) {
      setError(result?.message || 'The transaction complaint was not updated.');
      setActionId(null);
      return;
    }
    setMessage(result.message);
    setNotes((current) => ({ ...current, [id]: '' }));
    await loadComplaints();
    setActionId(null);
  }

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold text-ink-900">Transaction Complaints</h2>
          <p className="mt-1 text-xs text-ink-500">Review order complaints. Review actions do not automatically cancel, refund, or change the order.</p>
        </div>
        <button type="button" onClick={() => void loadComplaints()} disabled={loading} className="btn-secondary inline-flex items-center gap-2 text-sm">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {message && <p role="status" className="mb-3 rounded-lg bg-sage-50 p-3 text-sm text-sage-700">{message}</p>}
      {loading ? (
        <p className="py-12 text-center text-sm text-ink-500">Loading transaction complaints…</p>
      ) : complaints.length === 0 ? (
        <div className="card p-6 text-sm text-ink-500">No transaction complaints have been submitted.</div>
      ) : (
        <div className="space-y-3">
          {complaints.map((complaint) => (
            <article key={complaint.id} className="card p-4">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="badge bg-ink-100 text-ink-700">{complaint.category.replace(/_/g, ' ')}</span>
                <span className={`badge ${
                  complaint.status === 'pending' || complaint.status === 'under_review'
                    ? 'bg-amber-100 text-amber-700'
                    : complaint.status === 'resolved'
                      ? 'bg-sage-100 text-sage-700'
                      : 'bg-ink-100 text-ink-600'
                }`}>{complaint.status.replace(/_/g, ' ')}</span>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{complaint.description}</p>
              <p className="mt-2 text-[10px] text-ink-400">
                Order {complaint.order_id} · Reporter {complaint.reporter_id} · {new Date(complaint.created_at).toLocaleString()}
              </p>
              {complaint.admin_notes && <p className="mt-2 text-xs text-ink-500">Review notes: {complaint.admin_notes}</p>}
              {complaint.status === 'pending' || complaint.status === 'under_review' ? (
                <div className="mt-3 space-y-2">
                  <textarea
                    value={notes[complaint.id] || ''}
                    onChange={(event) => setNotes((current) => ({ ...current, [complaint.id]: event.target.value }))}
                    maxLength={2000}
                    placeholder="Optional notes visible to the complainant"
                    aria-label="Transaction complaint resolution notes"
                    className="input-field min-h-16 resize-y text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void reviewComplaint(complaint.id, 'review')} disabled={actionId === complaint.id} className="btn-secondary text-xs">
                      Mark under review
                    </button>
                    <button type="button" onClick={() => void reviewComplaint(complaint.id, 'dismiss')} disabled={actionId === complaint.id} className="btn-secondary text-xs">
                      Dismiss
                    </button>
                    <button type="button" onClick={() => void reviewComplaint(complaint.id, 'resolve')} disabled={actionId === complaint.id} className="btn-primary text-xs">
                      Resolve complaint
                    </button>
                  </div>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
