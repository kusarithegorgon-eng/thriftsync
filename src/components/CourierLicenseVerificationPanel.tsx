import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, ShieldCheck } from 'lucide-react';
import { FileDropzone } from '@/components/FileDropzone';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { SmileIdVerificationFlow } from '@/components/SmileIdVerificationFlow';

type CourierLicenseSubmission = {
  id: string;
  status: 'pending' | 'needs_review' | 'failed' | 'approved' | 'rejected';
  verification_method: 'manual' | 'smile_id';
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
};

const ACCEPTED_DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const MAX_FILE_SIZE = 8 * 1024 * 1024;

export function CourierLicenseVerificationPanel({
  onStatusChange,
}: CourierLicenseVerificationPanelProps) {
  const { user } = useAuth();
  const [submissions, setSubmissions] = useState<CourierLicenseSubmission[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [consented, setConsented] = useState(false);
  const [loading, setLoading] = useState(true);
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

  const latestSubmission = submissions[0] || null;
  const currentApproval = submissions.find((submission) => (
    submission.status === 'approved'
    && submission.document_confirmed
    && submission.verified_expires_on !== null
    && submission.verified_expires_on >= new Date().toISOString().slice(0, 10)
  ));

  const shouldPollSubmissions = latestSubmission?.status === 'pending'
    || latestSubmission?.status === 'needs_review';

  useEffect(() => {
    if (!shouldPollSubmissions) return;
    const intervalId = window.setInterval(() => void loadSubmissions(), 5000);
    return () => window.clearInterval(intervalId);
  }, [latestSubmission?.id, loadSubmissions, shouldPollSubmissions]);

  async function submitDocument(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !file) {
      setError('Choose a driver license before submitting.');
      return;
    }
    if (!ACCEPTED_DOCUMENT_TYPES.includes(file.type) || file.size > MAX_FILE_SIZE) {
      setError('Upload a JPG, PNG, or PDF driver license no larger than 8 MB.');
      return;
    }
    if (!consented) {
      setError('Consent to private administrator review before submitting.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'pdf';
    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    try {
      const { error: uploadError } = await supabase.storage
        .from('courier-verification')
        .upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw new Error(`Could not upload the driver license: ${uploadError.message}`);

      const { error: submitError } = await supabase.rpc('submit_courier_license_verification', {
        p_document_path: path,
      });
      if (submitError) {
        const { error: cleanupError } = await supabase.storage
          .from('courier-verification')
          .remove([path]);
        if (cleanupError) {
          throw new Error(`${submitError.message} The unused upload could not be removed: ${cleanupError.message}`);
        }
        throw new Error(submitError.message);
      }

      setFile(null);
      setConsented(false);
      await loadSubmissions();
    } catch (submitError) {
      setError(submitError instanceof Error
        ? submitError.message
        : 'Could not submit the driver license for review.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card mb-6 p-4">
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-sage-700" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-900">Courier driver license verification</h2>
            {currentApproval && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sage-50 px-2 py-0.5 text-[10px] font-medium text-sage-700">
                <BadgeCheck className="h-3 w-3" /> Verified
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-500">
            A driver’s license is required for courier work. Automated document, live-selfie, and expiry checks can approve clean results; flagged results require administrator review before delivery access.
          </p>
          {loading ? (
            <p className="mt-3 text-xs text-ink-500">Checking license status…</p>
          ) : (
            <>
              {currentApproval && (
                <p className="mt-3 text-xs text-sage-700">
                  Your license is approved through {new Date(`${currentApproval.verified_expires_on}T00:00:00`).toLocaleDateString()}.
                </p>
              )}
              {latestSubmission?.status === 'pending' && (
                <p className="mt-3 text-xs text-amber-700">
                  {latestSubmission.verification_method === 'smile_id'
                    ? 'Smile ID is processing your driver license check. The browser submission message is not an approval.'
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
              {latestSubmission?.status === 'rejected' && latestSubmission.review_note && (
                <p className="mt-3 text-xs text-terracotta-700">Review note: {latestSubmission.review_note}</p>
              )}
              {latestSubmission?.status === 'failed' && (
                <p className="mt-3 text-xs text-terracotta-700">
                  Automated verification did not complete. You can retry or use manual review.
                </p>
              )}
              {latestSubmission?.status !== 'pending' && latestSubmission?.status !== 'needs_review' && (
                <>
                  <SmileIdVerificationFlow
                    role="courier"
                    documentType="drivers_license"
                    onSubmitted={() => void loadSubmissions()}
                  />
                  <form onSubmit={(event) => void submitDocument(event)} className="mt-3 space-y-3">
                  <div>
                    <p className="text-xs font-medium text-ink-700">
                      {currentApproval ? 'Upload a replacement license when renewing' : 'Submit your driver license'}
                    </p>
                    <FileDropzone
                      accept="image/jpeg,image/png,application/pdf"
                      onFilesSelected={(selectedFiles) => setFile(selectedFiles[0] || null)}
                      className="mt-1 flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border border-dashed border-ink-300 bg-white px-3 py-2 text-xs hover:border-ink-500"
                      draggingClassName="border-sage-500 bg-sage-50"
                    >
                      {file ? (
                        <span className="truncate font-medium text-sage-700">Selected: {file.name}</span>
                      ) : (
                        <span className="text-ink-500">Drop a JPG, PNG, or PDF here or click to browse · max 8 MB</span>
                      )}
                    </FileDropzone>
                  </div>
                  <label className="flex items-start gap-2 text-[10px] text-ink-600">
                    <input
                      type="checkbox"
                      checked={consented}
                      onChange={(event) => setConsented(event.target.checked)}
                      required
                      className="mt-0.5"
                    />
                    <span>
                      I consent to private administrator review of this document. Read the <a href="#/privacy" className="underline">Privacy Notice</a>.
                    </span>
                  </label>
                  <button type="submit" disabled={submitting || !file} className="btn-primary text-xs">
                    {submitting ? 'Submitting…' : latestSubmission?.status === 'rejected' ? 'Resubmit license for review' : 'Submit license for review'}
                  </button>
                  </form>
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
