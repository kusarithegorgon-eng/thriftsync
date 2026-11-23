import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, FileText, RefreshCw, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type Submission = {
  id: string;
  boutique_id: string;
  seller_id: string;
  document_type: 'national_id' | 'passport' | 'drivers_license';
  document_path: string;
  status: 'pending' | 'approved' | 'rejected';
  submitted_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  document_deleted_at: string | null;
  boutiques: { name: string; slug: string } | null;
  profiles: { display_name: string } | null;
  document_url: string;
};

export function SellerVerificationAdminPanel({ refreshKey }: { refreshKey: number }) {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadSubmissions = useCallback(async () => {
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('seller_verification_submissions')
      .select('id, boutique_id, seller_id, document_type, document_path, status, submitted_at, reviewed_at, review_note, document_deleted_at, boutiques(name, slug), profiles(display_name)')
      .order('submitted_at', { ascending: false })
      .limit(50);
    if (loadError) {
      setError(`Could not load seller verification submissions: ${loadError.message}`);
      setSubmissions([]);
      setLoading(false);
      return;
    }

    const signedRows = await Promise.all((data || []).map(async (row) => {
      if (row.document_deleted_at) return { row, error: null, url: '' };
      const { data: signed, error: signedError } = await supabase.storage
        .from('seller-verification')
        .createSignedUrl(row.document_path, 15 * 60);
      if (signedError) {
        return { row, error: signedError.message, url: '' };
      }
      return { row, error: null, url: signed.signedUrl };
    }));
    const failed = signedRows.find((row) => row.error);
    if (failed?.error) {
      setError(`Could not securely open a seller identity document: ${failed.error}`);
    } else {
      setError(null);
    }
    setSubmissions(signedRows.map(({ row, url }) => ({
      ...row,
      boutiques: Array.isArray(row.boutiques) ? row.boutiques[0] || null : row.boutiques,
      profiles: Array.isArray(row.profiles) ? row.profiles[0] || null : row.profiles,
      document_url: url,
    })) as Submission[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions, refreshKey]);

  async function reviewSubmission(id: string, decision: 'approve' | 'reject') {
    setActionId(id);
    setError(null);
    setMessage(null);
    const { data, error: reviewError } = await supabase.rpc('review_seller_identity_verification', {
      p_submission_id: id,
      p_decision: decision,
      p_review_note: notes[id]?.trim() || null,
    });
    if (reviewError) {
      setError(`Could not review seller verification: ${reviewError.message}`);
      setActionId(null);
      return;
    }
    const result = (data as { success: boolean; message: string }[] | null)?.[0];
    if (!result?.success) {
      setError(result?.message || 'The seller verification review was not saved.');
      setActionId(null);
      return;
    }
    setMessage(result.message);
    setNotes((current) => ({ ...current, [id]: '' }));
    await loadSubmissions();
    setActionId(null);
  }

  async function deleteReviewedDocument(submission: Submission) {
    setActionId(submission.id);
    setError(null);
    const { error: deleteError } = await supabase.storage
      .from('seller-verification')
      .remove([submission.document_path]);
    if (deleteError) {
      setError(`Could not delete the reviewed identity document: ${deleteError.message}`);
    } else {
      const { error: markError } = await supabase.rpc('mark_seller_verification_document_deleted', {
        p_submission_id: submission.id,
      });
      if (markError) {
        setError(`The file was removed, but its deletion could not be recorded: ${markError.message}`);
      } else {
        setSubmissions((current) => current.map((item) => item.id === submission.id
          ? { ...item, document_url: '', document_deleted_at: new Date().toISOString() }
          : item));
        setMessage('Reviewed identity document permanently deleted.');
      }
    }
    setActionId(null);
  }

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold text-ink-900">Seller Identity Verification</h2>
          <p className="mt-1 text-xs text-ink-500">Only system administrators can access uploaded identity documents.</p>
        </div>
        <button type="button" onClick={() => void loadSubmissions()} disabled={loading} className="btn-secondary inline-flex items-center gap-2 text-sm">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {message && <p role="status" className="mb-3 rounded-lg bg-sage-50 p-3 text-sm text-sage-700">{message}</p>}
      {loading ? (
        <p className="py-12 text-center text-sm text-ink-500">Loading verification submissions…</p>
      ) : submissions.length === 0 ? (
        <div className="card p-6 text-sm text-ink-500">No seller identity submissions yet.</div>
      ) : (
        <div className="space-y-3">
          {submissions.map((submission) => (
            <article key={submission.id} className="card p-4">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="space-y-1">
                  <p className="font-medium text-ink-900">{submission.boutiques?.name || 'Boutique'} · {submission.profiles?.display_name || submission.seller_id}</p>
                  <p className="text-xs text-ink-500">
                    {submission.document_type.replace(/_/g, ' ')} · Submitted {new Date(submission.submitted_at).toLocaleString()}
                  </p>
                  <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-medium ${
                    submission.status === 'approved' ? 'bg-sage-50 text-sage-700'
                      : submission.status === 'rejected' ? 'bg-terracotta-50 text-terracotta-700'
                        : 'bg-amber-50 text-amber-700'
                  }`}>
                    {submission.status}
                  </span>
                  {submission.document_deleted_at ? (
                    <p className="text-xs text-ink-500">Identity document permanently deleted after review.</p>
                  ) : submission.document_url ? (
                    <a href={submission.document_url} target="_blank" rel="noreferrer" className="flex w-fit items-center gap-1 text-xs text-terracotta-700 underline">
                      <FileText className="h-3.5 w-3.5" /> Open private identity document
                    </a>
                  ) : <p className="text-xs text-terracotta-700">Document preview is unavailable.</p>}
                  {submission.status !== 'pending' && submission.document_url && (
                    <button
                      type="button"
                      onClick={() => void deleteReviewedDocument(submission)}
                      disabled={actionId === submission.id}
                      className="text-xs text-terracotta-700 underline"
                    >
                      Delete reviewed document
                    </button>
                  )}
                  {submission.review_note && <p className="text-xs text-ink-600">Previous review: {submission.review_note}</p>}
                </div>
                {submission.status === 'pending' && (
                  <div className="w-full space-y-2 md:max-w-sm">
                    <textarea
                      value={notes[submission.id] || ''}
                      onChange={(event) => setNotes((current) => ({ ...current, [submission.id]: event.target.value }))}
                      maxLength={2000}
                      placeholder="Optional private note for the seller"
                      aria-label="Seller identity review note"
                      className="input-field min-h-16 resize-y text-xs"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void reviewSubmission(submission.id, 'reject')}
                        disabled={actionId === submission.id || !submission.document_url}
                        className="btn-secondary inline-flex items-center gap-1 text-xs"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => void reviewSubmission(submission.id, 'approve')}
                        disabled={actionId === submission.id || !submission.document_url}
                        className="btn-primary inline-flex items-center gap-1 text-xs"
                      >
                        <BadgeCheck className="h-3.5 w-3.5" /> Approve identity
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
