import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, FileText, RefreshCw, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type Submission = {
  id: string;
  boutique_id: string;
  seller_id: string;
  document_type: 'national_id' | 'passport' | 'drivers_license';
  document_path: string | null;
  status: 'pending' | 'needs_review' | 'failed' | 'approved' | 'rejected';
  verification_method: 'manual' | 'smile_id';
  provider_job_id: string | null;
  provider_status: string | null;
  provider_reason: string | null;
  name_match: boolean | null;
  verified_id_type: string | null;
  verified_country: string | null;
  verified_expires_on: string | null;
  exception_document_path: string | null;
  exception_selfie_path: string | null;
  exception_back_path: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  document_deleted_at: string | null;
  boutiques: { name: string; slug: string } | null;
  profiles: { display_name: string } | null;
  document_urls: { path: string; url: string }[];
};

export function SellerVerificationAdminPanel({ refreshKey }: { refreshKey: number }) {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [documentConfirmed, setDocumentConfirmed] = useState<Record<string, boolean>>({});
  const [expiryDates, setExpiryDates] = useState<Record<string, string>>({});
  const [accessReasons, setAccessReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadSubmissions = useCallback(async () => {
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('seller_verification_submissions')
      .select('id, boutique_id, seller_id, document_type, document_path, status, verification_method, provider_job_id, provider_status, provider_reason, name_match, verified_id_type, verified_country, verified_expires_on, exception_document_path, exception_selfie_path, exception_back_path, submitted_at, reviewed_at, review_note, document_deleted_at, boutiques(name, slug), profiles!seller_verification_submissions_seller_id_fkey(display_name)')
      .order('submitted_at', { ascending: false })
      .limit(50);
    if (loadError) {
      setError(`Could not load seller verification submissions: ${loadError.message}`);
      setSubmissions([]);
      setLoading(false);
      return;
    }

    setError(null);
    setSubmissions((data || []).map((row) => ({
      ...row,
      boutiques: Array.isArray(row.boutiques) ? row.boutiques[0] || null : row.boutiques,
      profiles: Array.isArray(row.profiles) ? row.profiles[0] || null : row.profiles,
      document_urls: [],
    })) as Submission[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions, refreshKey]);

  async function viewSensitiveDocuments(submission: Submission) {
    const reason = accessReasons[submission.id]?.trim() || '';
    if (reason.length < 5) {
      setError('Enter an access reason of at least five characters before viewing sensitive documents.');
      return;
    }

    setActionId(submission.id);
    setError(null);
    const { data, error: grantError } = await supabase.rpc('grant_identity_document_access', {
      p_submission_id: submission.id,
      p_submission_type: 'seller',
      p_reason: reason,
    });
    if (grantError) {
      setError(`Could not log document access: ${grantError.message}`);
      setActionId(null);
      return;
    }
    const paths = (data as string[] | null) || [];
    if (paths.length === 0) {
      setError('No identity images are available for this submission.');
      setActionId(null);
      return;
    }
    const signed = await Promise.all(paths.map(async (path) => {
      const { data: result, error: signError } = await supabase.storage
        .from('seller-verification')
        .createSignedUrl(path, 5 * 60);
      return { path, url: result?.signedUrl || '', error: signError?.message || null };
    }));
    const failed = signed.find((item) => item.error || !item.url);
    if (failed) {
      setError(`Could not securely open an identity image: ${failed.error || 'Signed URL was not returned.'}`);
      setActionId(null);
      return;
    }
    setSubmissions((current) => current.map((item) => item.id === submission.id
      ? { ...item, document_urls: signed.map(({ path, url }) => ({ path, url })) }
      : item));
    setAccessReasons((current) => ({ ...current, [submission.id]: '' }));
    setActionId(null);
  }

  async function reviewSubmission(id: string, decision: 'approve' | 'reject') {
    const submission = submissions.find((item) => item.id === id);
    if (!submission) return;
    const verifiedExpiresOn = expiryDates[id] || '';
    if (decision === 'approve' && !documentConfirmed[id]) {
      setError('Confirm the document type, identity match, and validity before approval.');
      return;
    }
    if (decision === 'approve' && submission.document_type === 'drivers_license'
      && (!verifiedExpiresOn || verifiedExpiresOn < new Date().toISOString().slice(0, 10))) {
      setError('Enter an unexpired expiration date for the driver license.');
      return;
    }
    if ((decision === 'reject' || submission.status === 'needs_review') && (notes[id]?.trim() || '').length < 5) {
      setError('Add a review reason of at least five characters.');
      return;
    }
    setActionId(id);
    setError(null);
    setMessage(null);
    const { data, error: reviewError } = submission.verification_method === 'smile_id'
      ? await supabase.rpc('review_smile_id_exception', {
        p_submission_id: id,
        p_submission_type: 'seller',
        p_decision: decision,
        p_reason: notes[id]?.trim(),
        p_document_confirmed: decision === 'approve' && documentConfirmed[id] === true,
        p_verified_expires_on: decision === 'approve' && submission.document_type === 'drivers_license'
          ? verifiedExpiresOn
          : null,
      })
      : await supabase.rpc('review_seller_identity_verification', {
        p_submission_id: id,
        p_decision: decision,
        p_review_note: notes[id]?.trim() || null,
        p_document_confirmed: decision === 'approve' && documentConfirmed[id] === true,
        p_verified_expires_on: decision === 'approve' && submission.document_type === 'drivers_license'
          ? verifiedExpiresOn
          : null,
      });
    if (reviewError) {
      setError(`Could not review seller verification: ${reviewError.message}`);
      setActionId(null);
      return;
    }
    if (submission.verification_method === 'smile_id') {
      setMessage(`Seller identity ${decision === 'approve' ? 'approved' : 'rejected'} and review recorded.`);
      setNotes((current) => ({ ...current, [id]: '' }));
      setDocumentConfirmed((current) => ({ ...current, [id]: false }));
      setExpiryDates((current) => ({ ...current, [id]: '' }));
      await loadSubmissions();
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
    setDocumentConfirmed((current) => ({ ...current, [id]: false }));
    setExpiryDates((current) => ({ ...current, [id]: '' }));
    await loadSubmissions();
    setActionId(null);
  }

  async function deleteReviewedDocument(submission: Submission) {
    const paths = submission.document_urls.map((item) => item.path);
    if (paths.length === 0) return;
    setActionId(submission.id);
    setError(null);
    const { error: deleteError } = await supabase.storage
      .from('seller-verification')
      .remove(paths);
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
          ? { ...item, document_urls: [], document_deleted_at: new Date().toISOString() }
          : item));
        setMessage('Reviewed identity images permanently deleted.');
      }
    }
    setActionId(null);
  }

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-bold text-ink-900">Seller Identity Verification</h2>
          <p className="mt-1 text-xs text-ink-500">Sensitive images are never opened automatically. Every short-lived access grant requires an administrator reason and is audited.</p>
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
                  <p className="text-xs text-ink-500">
                    Verification: {submission.verification_method === 'smile_id' ? 'Smile ID automated check' : 'Manual upload'}
                  </p>
                  <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-medium ${
                    submission.status === 'approved' ? 'bg-sage-50 text-sage-700'
                      : submission.status === 'rejected' ? 'bg-terracotta-50 text-terracotta-700'
                        : submission.status === 'failed' ? 'bg-terracotta-50 text-terracotta-700'
                          : 'bg-amber-50 text-amber-700'
                  }`}>
                    {submission.status}
                  </span>
                  {submission.verification_method === 'smile_id' && (
                    <p className="text-xs text-ink-600">
                      Provider result: {submission.provider_status || 'waiting'}
                      {submission.provider_reason ? ` · ${submission.provider_reason}` : ''}
                      {submission.name_match !== null ? ` · Name match: ${submission.name_match ? 'yes' : 'no'}` : ''}
                      {submission.verified_id_type ? ` · Document: ${submission.verified_id_type} (${submission.verified_country || 'country unconfirmed'})` : ''}
                    </p>
                  )}
                  {submission.verified_expires_on && (
                    <p className="text-xs text-ink-600">
                      Verified driver license expiry: {new Date(`${submission.verified_expires_on}T00:00:00`).toLocaleDateString()}
                    </p>
                  )}
                  {submission.provider_job_id && (
                    <p className="text-xs text-ink-600">
                      Smile ID job: {submission.provider_job_id}{' '}
                      <a href="https://portal.usesmileid.com" target="_blank" rel="noreferrer" className="text-terracotta-700 underline">
                        Open provider dashboard
                      </a>
                    </p>
                  )}
                  {submission.document_deleted_at && (
                    <p className="text-xs text-ink-500">Sensitive images permanently deleted after review.</p>
                  )}
                  {submission.document_urls.map((document) => (
                    <a key={document.path} href={document.url} target="_blank" rel="noreferrer" className="flex w-fit items-center gap-1 text-xs text-terracotta-700 underline">
                      <FileText className="h-3.5 w-3.5" /> Open private identity image
                    </a>
                  ))}
                  {!submission.document_deleted_at && (
                    submission.document_path
                    || submission.exception_document_path
                    || submission.exception_selfie_path
                    || submission.exception_back_path
                  ) && (
                    <div className="space-y-2 pt-2">
                      <textarea
                        value={accessReasons[submission.id] || ''}
                        onChange={(event) => setAccessReasons((current) => ({ ...current, [submission.id]: event.target.value }))}
                        minLength={5}
                        maxLength={1000}
                        placeholder="Reason required to access identity images"
                        aria-label="Reason for accessing seller identity images"
                        className="input-field min-h-14 resize-y text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => void viewSensitiveDocuments(submission)}
                        disabled={actionId === submission.id || !accessReasons[submission.id]?.trim()}
                        className="btn-secondary text-xs"
                      >
                        Log reason and view sensitive images
                      </button>
                    </div>
                  )}
                  {submission.status !== 'pending' && submission.status !== 'needs_review'
                    && submission.document_urls.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void deleteReviewedDocument(submission)}
                      disabled={actionId === submission.id}
                      className="text-xs text-terracotta-700 underline"
                    >
                      Delete reviewed images
                    </button>
                  )}
                  {submission.review_note && <p className="text-xs text-ink-600">Previous review: {submission.review_note}</p>}
                </div>
                {submission.status === 'pending' && submission.verification_method === 'smile_id' && (
                  <p className="w-full text-xs text-ink-500 md:max-w-sm">
                    Smile ID is processing this submission. The browser does not approve identity checks; refresh after the signed provider result arrives.
                  </p>
                )}
                {submission.status === 'failed' && submission.verification_method === 'smile_id' && (
                  <p className="w-full text-xs text-terracotta-700 md:max-w-sm">
                    Automated verification failed. The seller can retry or submit through the manual-review fallback.
                  </p>
                )}
                {(submission.status === 'needs_review'
                  || (submission.status === 'pending' && submission.verification_method === 'manual')) && (
                  <div className="w-full space-y-2 md:max-w-sm">
                    <p className="text-[11px] text-ink-500">
                      {submission.status === 'needs_review'
                        ? 'Review the flagged provider result and available evidence. Any approval or rejection must include a decision reason.'
                        : 'Manually compare the document with its selected type and the seller’s identity. Check validity and expiry where applicable.'}
                    </p>
                    {submission.document_type === 'drivers_license' && (
                      <label className="block text-xs text-ink-700">
                        Confirmed driver license expiry date
                        <input
                          type="date"
                          min={new Date().toISOString().slice(0, 10)}
                          value={expiryDates[submission.id] || ''}
                          onChange={(event) => setExpiryDates((current) => ({
                            ...current,
                            [submission.id]: event.target.value,
                          }))}
                          disabled={submission.document_urls.length === 0 && !submission.provider_job_id}
                          className="input-field mt-1 text-xs"
                        />
                      </label>
                    )}
                    <textarea
                      value={notes[submission.id] || ''}
                      onChange={(event) => setNotes((current) => ({ ...current, [submission.id]: event.target.value }))}
                      maxLength={2000}
                      placeholder="Private review reason (at least five characters for exceptions)"
                      aria-label="Seller identity review note"
                      className="input-field min-h-16 resize-y text-xs"
                    />
                    <label className="flex items-start gap-2 text-[11px] text-ink-700">
                      <input
                        type="checkbox"
                        checked={documentConfirmed[submission.id] || false}
                        onChange={(event) => setDocumentConfirmed((current) => ({
                          ...current,
                          [submission.id]: event.target.checked,
                        }))}
                        disabled={submission.document_urls.length === 0 && !submission.provider_job_id}
                        className="mt-0.5"
                      />
                      <span>I reviewed the available evidence and confirmed the selected ID type, validity, and identity match.</span>
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void reviewSubmission(submission.id, 'reject')}
                        disabled={actionId === submission.id
                          || (submission.verification_method === 'manual' && submission.document_urls.length === 0)
                          || (submission.status === 'needs_review'
                            && (submission.exception_document_path
                              || submission.exception_selfie_path
                              || submission.exception_back_path)
                            && submission.document_urls.length === 0)
                          || !notes[submission.id]?.trim()}
                        className="btn-secondary inline-flex items-center gap-1 text-xs"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => void reviewSubmission(submission.id, 'approve')}
                        disabled={actionId === submission.id
                          || (submission.verification_method === 'manual' && submission.document_urls.length === 0)
                          || (submission.status === 'needs_review'
                            && (submission.exception_document_path
                              || submission.exception_selfie_path
                              || submission.exception_back_path)
                            && submission.document_urls.length === 0)
                          || (submission.status === 'needs_review' && !notes[submission.id]?.trim())
                          || !documentConfirmed[submission.id]}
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
