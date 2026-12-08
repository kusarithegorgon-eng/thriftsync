import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { SmileIdVerificationFlow } from '@/components/SmileIdVerificationFlow';

type CourierLicenseSubmission = {
  id: string;
  status: 'pending' | 'needs_review' | 'failed' | 'approved' | 'rejected';
  verification_method: 'manual' | 'smile_id' | 'groq_vision' | 'demo';
  provider_status: string | null;
  provider_reason: string | null;
  document_confirmed: boolean;
  verified_expires_on: string | null;
  submitted_at: string;
  review_note: string | null;
  document_deleted_at: string | null;
};

type CourierLicenseVerificationPanelProps = {
  onStatusChange: (verified: boolean, loaded: boolean) => void;
  refreshToken: number;
};

export function CourierLicenseVerificationPanel({
  onStatusChange,
  refreshToken,
}: CourierLicenseVerificationPanelProps) {
  const { user } = useAuth();
  const [submissions, setSubmissions] = useState<CourierLicenseSubmission[]>([]);
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [manualReviewRequested, setManualReviewRequested] = useState(false);
  const [manualFile, setManualFile] = useState<File | null>(null);
  const [manualConsented, setManualConsented] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSubmissions = useCallback(async (isInitialLoad = false) => {
    if (isInitialLoad) onStatusChange(false, false);
    if (!user) {
      setSubmissions([]);
      setLoading(false);
      onStatusChange(false, true);
      return;
    }

    const { data, error: loadError } = await supabase
      .from('courier_license_submissions')
      .select('id, status, verification_method, provider_status, provider_reason, document_confirmed, verified_expires_on, submitted_at, review_note, document_deleted_at')
      .eq('courier_id', user.id)
      .order('submitted_at', { ascending: false })
      .limit(20);

    if (loadError) {
      setError(`Could not load driver license status: ${loadError.message}`);
      if (isInitialLoad) {
        setSubmissions([]);
        onStatusChange(false, true);
      }
      setLoading(false);
      return;
    }

    const rows = (data || []) as CourierLicenseSubmission[];
    setSubmissions(rows);
    setError(null);
    setLoading(false);
    const today = new Date().toISOString().slice(0, 10);
    onStatusChange(rows.some((submission) => (
      submission.status === 'approved'
      && submission.document_confirmed
      && submission.verified_expires_on !== null
      && submission.verified_expires_on >= today
    )), true);
  }, [onStatusChange, user]);

  useEffect(() => {
    void loadSubmissions(true);
  }, [loadSubmissions]);

  useEffect(() => {
    if (refreshToken > 0) void loadSubmissions();
  }, [loadSubmissions, refreshToken]);

  const latestSubmission = submissions[0] || null;
  const currentApproval = submissions.find((submission) => (
    submission.status === 'approved'
    && submission.document_confirmed
    && submission.verified_expires_on !== null
    && submission.verified_expires_on >= new Date().toISOString().slice(0, 10)
  ));
  const latestSubmissionRejected = latestSubmission?.status === 'rejected';
  const approvalDetailsExpanded = currentApproval !== undefined
    && expandedApprovalId === currentApproval.id;

  const shouldPollSubmissions = latestSubmission?.status === 'pending'
    || latestSubmission?.status === 'needs_review';
  const showManualReview = manualReviewRequested
    || (latestSubmission?.status === 'needs_review' && latestSubmission.verification_method === 'groq_vision');

  useEffect(() => {
    if (!shouldPollSubmissions) return;
    const intervalId = window.setInterval(() => void loadSubmissions(), 5000);
    return () => window.clearInterval(intervalId);
  }, [latestSubmission?.id, loadSubmissions, shouldPollSubmissions]);

  async function submitManualReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !manualFile) {
      setError('Choose a driver license before submitting.');
      return;
    }
    if (!['image/jpeg', 'image/png'].includes(manualFile.type) || manualFile.size > 8 * 1024 * 1024) {
      setError('Upload a JPG or PNG driver license no larger than 8 MB.');
      return;
    }
    if (!manualConsented) {
      setError('Consent to private administrator review before submitting.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const extension = manualFile.type === 'image/jpeg' ? 'jpg' : 'png';
    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    try {
      const { error: uploadError } = await supabase.storage
        .from('courier-verification')
        .upload(path, manualFile, { contentType: manualFile.type, upsert: false });
      if (uploadError) throw new Error(`Could not upload the driver's license: ${uploadError.message}`);

      const { error: submitError } = await supabase.rpc('submit_courier_license_verification', {
        p_document_path: path,
      });
      if (submitError) {
        await supabase.storage.from('courier-verification').remove([path]);
        throw new Error(submitError.message);
      }
      setManualFile(null);
      setManualConsented(false);
      setManualReviewRequested(false);
      await loadSubmissions();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not submit the driver license for review.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && submissions.length === 0) {
    return (
      <section className="card mb-6 px-4 py-3">
        <p className="text-xs text-ink-500">Checking license status…</p>
      </section>
    );
  }

  if (currentApproval && !approvalDetailsExpanded && !latestSubmissionRejected) {
    return (
      <section className="card mb-6 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-xs font-medium text-ink-700">Driver license</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-sage-50 px-2 py-1 text-xs font-semibold text-sage-700">
              <BadgeCheck className="h-3.5 w-3.5" />
              {currentApproval.verification_method === 'demo' ? 'Demo verified' : 'Verified'}
            </span>
            <span className="text-xs text-ink-600">
              Expires {new Date(`${currentApproval.verified_expires_on}T00:00:00`).toLocaleDateString()}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setExpandedApprovalId(currentApproval.id)}
            className="btn-secondary px-3 py-1.5 text-xs"
          >
            Details
          </button>
        </div>
        {error && <p role="alert" className="mt-2 text-xs text-terracotta-700">{error}</p>}
      </section>
    );
  }

  return (
    <section className="card mb-6 p-4">
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-sage-700" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-900">Courier driver license verification</h2>
            {currentApproval && !latestSubmissionRejected && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sage-50 px-2 py-0.5 text-[10px] font-medium text-sage-700">
                <BadgeCheck className="h-3 w-3" />
                {currentApproval.verification_method === 'demo' ? 'Demo only' : 'Verified'}
              </span>
            )}
            {currentApproval && !latestSubmissionRejected && (
              <button
                type="button"
                onClick={() => setExpandedApprovalId(null)}
                className="btn-secondary ml-auto px-3 py-1 text-xs"
              >
                Reset
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-500">
            A driver’s license is required for courier work. Automated document, name, authenticity, and expiry checks can approve clear results; flagged results require administrator review before delivery access.
          </p>
          {loading ? (
            <p className="mt-3 text-xs text-ink-500">Checking license status…</p>
          ) : (
            <>
              {currentApproval && (
                <p className="mt-3 text-xs text-sage-700">
                  {currentApproval.verification_method === 'demo'
                    ? 'A development/demo approval is active; no real license was checked. Simulation expires '
                    : 'Your license is approved through '}
                  {new Date(`${currentApproval.verified_expires_on}T00:00:00`).toLocaleDateString()}.
                </p>
              )}
              {latestSubmission?.status === 'pending' && (
                <p className="mt-3 text-xs text-amber-700">
                  {latestSubmission.verification_method === 'smile_id'
                    ? 'Your automated driver license check is processing.'
                    : latestSubmission.verification_method === 'groq_vision'
                    ? 'Your automated driver license check is processing.'
                    : 'Your driver license is awaiting administrator review.'}
                  {currentApproval && ' Your current approved license remains active until its expiry date.'}
                </p>
              )}
              {latestSubmission?.status === 'needs_review' && (
                <p className="mt-3 text-xs text-amber-700">
                  Your driver license check needs administrator review.
                  {latestSubmission.provider_reason ? ` Provider reason: ${latestSubmission.provider_reason}.` : ''}
                  {currentApproval && ' Your current approved license remains active until its expiry date.'}
                </p>
              )}
              {latestSubmission?.status === 'rejected' && (
                <p className="mt-3 text-xs text-terracotta-700">
                  Your latest driver license submission was rejected.
                  {latestSubmission.review_note ? ` Review note: ${latestSubmission.review_note}` : ''}
                </p>
              )}
              {latestSubmission?.status === 'failed' && (
                <p className="mt-3 text-xs text-terracotta-700">
                  Automated verification did not complete. You can retry or use manual review.
                </p>
              )}
              {latestSubmission?.status !== 'pending' && (
                <>
                  <SmileIdVerificationFlow
                    file={manualFile}
                    onFileChange={setManualFile}
                    onSubmitted={() => void loadSubmissions()}
                    onManualReviewRequested={setManualReviewRequested}
                  />
                  {showManualReview && (
                  <form onSubmit={(event) => void submitManualReview(event)} className="mt-3 space-y-3">
                  <p className="text-xs font-medium text-ink-700">
                    Submit {manualFile ? manualFile.name : 'the selected license'} for private administrator review
                  </p>
                  <label className="flex items-start gap-2 text-[10px] text-ink-600">
                    <input
                      type="checkbox"
                      checked={manualConsented}
                      onChange={(event) => setManualConsented(event.target.checked)}
                      required
                      className="mt-0.5"
                    />
                    <span>
                      I consent to private administrator review of this document. Read the <a href="#/privacy" className="underline">Privacy Notice</a>.
                    </span>
                  </label>
                  <button type="submit" disabled={submitting || !manualFile} className="btn-primary text-xs">
                    {submitting ? 'Submitting…' : 'Submit license for review'}
                  </button>
                  </form>
                  )}
                </>
              )}
            </>
          )}
          {error && <p role="alert" className="mt-2 text-xs text-terracotta-700">{error}</p>}
        </div>
      </div>
    </section>
  );
}
