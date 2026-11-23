import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { FileDropzone } from '@/components/FileDropzone';
import { SmileIdVerificationFlow } from '@/components/SmileIdVerificationFlow';

type VerificationSubmission = {
  id: string;
  status: 'pending' | 'needs_review' | 'failed' | 'approved' | 'rejected';
  verification_method: 'manual' | 'smile_id';
  provider_status: string | null;
  provider_reason: string | null;
  verified_expires_on: string | null;
  review_note: string | null;
  submitted_at: string;
};

const DOCUMENT_TYPES = [
  { value: 'national_id', label: 'Government-issued ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'drivers_license', label: "Driver's license" },
] as const;

export function SellerVerificationPanel({
  boutiqueId,
  verified,
}: {
  boutiqueId: string;
  verified: boolean;
}) {
  const { user } = useAuth();
  const [submission, setSubmission] = useState<VerificationSubmission | null>(null);
  const [documentType, setDocumentType] = useState<(typeof DOCUMENT_TYPES)[number]['value']>('national_id');
  const [file, setFile] = useState<File | null>(null);
  const [consented, setConsented] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSubmission = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    const { data, error: loadError } = await supabase
      .from('seller_verification_submissions')
      .select('id, status, verification_method, provider_status, provider_reason, verified_expires_on, review_note, submitted_at')
      .eq('boutique_id', boutiqueId)
      .eq('seller_id', user.id)
      .order('submitted_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (loadError) {
      setError(`Could not load identity verification status: ${loadError.message}`);
    } else {
      setSubmission(data as VerificationSubmission | null);
      setError(null);
    }
    setLoading(false);
  }, [boutiqueId, user]);

  useEffect(() => {
    void loadSubmission();
  }, [loadSubmission]);

  const shouldPollSubmission = submission?.status === 'pending' || submission?.status === 'needs_review';

  useEffect(() => {
    if (!shouldPollSubmission) return;
    const intervalId = window.setInterval(() => void loadSubmission(), 5000);
    return () => window.clearInterval(intervalId);
  }, [loadSubmission, shouldPollSubmission, submission?.id]);

  const isVerified = verified || submission?.status === 'approved';

  async function submitDocument(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !file) {
      setError('Choose an identity document before submitting.');
      return;
    }
    if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      setError('Upload a JPG, PNG, or PDF document no larger than 8 MB.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'pdf';
    const path = `${user.id}/${crypto.randomUUID()}.${extension}`;
    try {
      const { error: uploadError } = await supabase.storage
        .from('seller-verification')
        .upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw new Error(`Could not upload the identity document: ${uploadError.message}`);

      const { error: submitError } = await supabase.rpc('submit_seller_identity_verification', {
        p_boutique_id: boutiqueId,
        p_document_type: documentType,
        p_document_path: path,
      });
      if (submitError) {
        const { error: cleanupError } = await supabase.storage.from('seller-verification').remove([path]);
        if (cleanupError) {
          throw new Error(`${submitError.message} The unused upload could not be removed: ${cleanupError.message}`);
        }
        throw new Error(submitError.message);
      }

      setFile(null);
      setConsented(false);
      await loadSubmission();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not submit seller identity verification.');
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
            <h2 className="text-sm font-semibold text-ink-900">Seller identity verification</h2>
            {isVerified && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sage-50 px-2 py-0.5 text-[10px] font-medium text-sage-700">
                <BadgeCheck className="h-3 w-3" /> Verified
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-500">
            Automated checks can verify a supported document and live selfie. Flagged cases require administrator review. Manual upload remains available if automated verification is not configured.
          </p>
          {loading ? (
            <p className="mt-3 text-xs text-ink-500">Loading verification status…</p>
          ) : isVerified ? (
            <p className="mt-3 text-xs text-sage-700">
              Your seller identity has been verified.
              {submission?.verified_expires_on
                ? ` Driver license valid through ${new Date(`${submission.verified_expires_on}T00:00:00`).toLocaleDateString()}.`
                : ''}
            </p>
          ) : submission?.status === 'pending' && submission.verification_method === 'smile_id' ? (
            <p className="mt-3 text-xs text-amber-700">Smile ID is processing your identity check. The browser submission message is not an approval.</p>
          ) : submission?.status === 'pending' || submission?.status === 'needs_review' ? (
            <p className="mt-3 text-xs text-amber-700">
              {submission.verification_method === 'smile_id'
                ? 'Your identity check needs administrator review.'
                : 'Your identity document was submitted for administrator review.'}
            </p>
          ) : (
            <form onSubmit={(event) => void submitDocument(event)} className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="flex-1 text-xs text-ink-600">
                Document type
                <select
                  value={documentType}
                  onChange={(event) => setDocumentType(event.target.value as (typeof DOCUMENT_TYPES)[number]['value'])}
                  className="input-field mt-1 text-xs"
                >
                  {DOCUMENT_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <div className="flex-1 text-xs text-ink-600">
                Identity document (JPG, PNG, or PDF; max 8 MB)
                <FileDropzone
                  accept="image/jpeg,image/png,application/pdf"
                  onFilesSelected={(selectedFiles) => setFile(selectedFiles[0] || null)}
                  className="mt-1 flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border border-dashed border-ink-300 bg-white px-3 py-2 text-xs hover:border-ink-500"
                  draggingClassName="border-sage-500 bg-sage-50"
                >
                  {file ? (
                    <span className="truncate font-medium text-sage-700">Selected: {file.name}</span>
                  ) : (
                    <span className="text-ink-500">Drop a document here or click to browse</span>
                  )}
                </FileDropzone>
              </div>
              <label className="flex items-start gap-2 text-[10px] text-ink-600 sm:max-w-52">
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
              <button type="submit" disabled={submitting || !file} className="btn-primary shrink-0 text-xs">
                {submitting ? 'Submitting…' : submission?.status === 'rejected' ? 'Resubmit for review' : 'Submit for verification'}
              </button>
            </form>
          )}
          {!loading && !isVerified && submission?.status !== 'pending' && submission?.status !== 'needs_review' && (
            <SmileIdVerificationFlow
              role="seller"
              boutiqueId={boutiqueId}
              documentType={documentType}
              onSubmitted={() => void loadSubmission()}
            />
          )}
          {submission?.status === 'rejected' && submission.review_note && (
            <p className="mt-2 text-xs text-terracotta-700">Review note: {submission.review_note}</p>
          )}
          {submission?.status === 'failed' && (
            <p className="mt-2 text-xs text-terracotta-700">
              {submission.provider_reason === 'token_issuance_failed'
                ? 'Smile ID could not start this check. You can retry or use manual review.'
                : 'Automated verification did not complete. You can retry or use manual review.'}
            </p>
          )}
          {error && <p role="alert" className="mt-2 text-xs text-terracotta-700">{error}</p>}
        </div>
      </div>
    </section>
  );
}
