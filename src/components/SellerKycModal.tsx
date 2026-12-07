import { useEffect, useState } from 'react';
import { BadgeCheck, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { FileDropzone } from '@/components/FileDropzone';

type KycStatus = 'unverified' | 'pending' | 'verified' | 'manual_review' | 'rejected';
type KycProfile = {
  kyc_status: KycStatus;
  kyc_id_type: string | null;
  kyc_verified_at: string | null;
  kyc_audit_reason: string | null;
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function SellerKycModal({ onClose }: { onClose: () => void }) {
  const { user } = useAuth();
  const [profile, setProfile] = useState<KycProfile | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [consented, setConsented] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadKycStatus() {
      if (!user) {
        setLoading(false);
        return;
      }
      const { data, error: loadError } = await supabase
        .from('profiles')
        .select('kyc_status, kyc_id_type, kyc_verified_at, kyc_audit_reason')
        .eq('id', user.id)
        .maybeSingle();
      if (!active) return;
      if (loadError) {
        setError(`Could not load identity verification status: ${loadError.message}`);
      } else if (data) {
        setProfile(data as KycProfile);
      }
      setLoading(false);
    }
    void loadKycStatus();
    return () => { active = false; };
  }, [user]);

  async function submitDocument(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !file) {
      setError('Choose an ID image before submitting.');
      return;
    }
    if (!ACCEPTED_IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE_BYTES) {
      setError('Upload a JPG, PNG, or WebP image no larger than 8 MB.');
      return;
    }
    if (!consented) {
      setError('Consent to automated processing is required before submitting.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const path = `${user.id}/${crypto.randomUUID()}.${IMAGE_EXTENSIONS[file.type]}`;
    let uploadAttempted = false;
    try {
      uploadAttempted = true;
      const { error: uploadError } = await supabase.storage
        .from('kyc-temp')
        .upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw new Error(`Could not upload the ID image: ${uploadError.message}`);

      const { data, error: verificationError } = await supabase.functions.invoke<{
        status: KycStatus;
        idType: string | null;
        reason: string;
      }>('verify-seller-kyc', { body: { fileName: path.split('/')[1] } });

      if (verificationError) throw new Error(verificationError.message);
      if (!data || !['verified', 'manual_review', 'rejected'].includes(data.status)) {
        throw new Error('The identity verification service returned an invalid result.');
      }

      setProfile({
        kyc_status: data.status,
        kyc_id_type: data.idType,
        kyc_verified_at: data.status === 'verified' ? new Date().toISOString() : null,
        kyc_audit_reason: data.reason,
      });
      setFile(null);
      setConsented(false);
    } catch (submitError) {
      let message = submitError instanceof Error ? submitError.message : 'Could not complete identity verification.';
      if (uploadAttempted) {
        try {
          const { error: cleanupError } = await supabase.storage.from('kyc-temp').remove([path]);
          if (cleanupError) message += ` Temporary image cleanup retry failed: ${cleanupError.message}`;
        } catch {
          message += ' Temporary image cleanup retry failed.';
        }
      }
      try {
        const { data: currentProfile, error: statusError } = await supabase
          .from('profiles')
          .select('kyc_status, kyc_id_type, kyc_verified_at, kyc_audit_reason')
          .eq('id', user.id)
          .maybeSingle();
        if (statusError) {
          message += ` Current verification status could not be reloaded: ${statusError.message}`;
        } else if (currentProfile) {
          setProfile(currentProfile as KycProfile);
        }
      } catch {
        message += ' Current verification status could not be reloaded.';
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  const status = profile?.kyc_status || 'unverified';

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-ink-950/60 p-4"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="seller-kyc-title"
        className="card max-h-[90vh] w-full max-w-xl overflow-y-auto p-5 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-sage-700" />
            <div>
              <h2 id="seller-kyc-title" className="text-lg font-semibold text-ink-900">Seller identity verification</h2>
              <p className="mt-1 text-xs text-ink-500">Complete an identity check for your seller account.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close identity verification" className="rounded p-1 text-ink-500 hover:bg-ink-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 rounded-lg border border-sage-200 bg-sage-50 p-3">
          <p className="text-xs font-medium text-sage-800">Privacy-by-design</p>
          <p className="mt-1 text-xs text-sage-800">
            Your ID is inspected automatically by AI and deleted from ThriftSync storage immediately after inspection. If deletion cannot be confirmed, the case is held for exception review. Admins cannot access your raw ID image.
          </p>
          <p className="mt-2 text-[11px] text-sage-800">
            The image is sent to our configured AI provider for screening. See the <a href="#/privacy" className="underline">Privacy Notice</a> before you continue.
          </p>
        </div>

        {loading ? (
          <p className="mt-4 text-sm text-ink-500">Loading verification status…</p>
        ) : status === 'verified' ? (
          <div className="mt-4 rounded-lg bg-sage-50 p-3">
            <p className="flex items-center gap-2 text-sm font-medium text-sage-800">
              <BadgeCheck className="h-4 w-4" /> Verified
            </p>
            <p className="mt-1 text-xs text-sage-700">
              {profile?.kyc_id_type ? `${profile.kyc_id_type} · ` : ''}
              {profile?.kyc_verified_at ? new Date(profile.kyc_verified_at).toLocaleString() : 'Identity checks passed.'}
            </p>
          </div>
        ) : status === 'manual_review' ? (
          <div className="mt-4 rounded-lg bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-800">Under exception review</p>
            <p className="mt-1 text-xs text-amber-700">{profile?.kyc_audit_reason || 'Your case needs additional review.'}</p>
          </div>
        ) : status === 'pending' ? (
          <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Identity verification is in progress. Please check again shortly.</p>
        ) : (
          <form onSubmit={(event) => void submitDocument(event)} className="mt-4 space-y-3">
            {status === 'rejected' && (
              <div className="rounded-lg bg-terracotta-50 p-3">
                <p className="text-sm font-medium text-terracotta-800">Needs retake</p>
                <p className="mt-1 text-xs text-terracotta-700">{profile?.kyc_audit_reason || 'Please upload a supported, clear government ID image.'}</p>
              </div>
            )}
            <div className="text-xs text-ink-600">
              Government ID image (JPG, PNG, or WebP; max 8 MB)
              <FileDropzone
                accept="image/jpeg,image/png,image/webp"
                onFilesSelected={(selectedFiles) => setFile(selectedFiles[0] || null)}
                className="mt-1 flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border border-dashed border-ink-300 bg-white px-3 py-2 text-xs hover:border-ink-500"
                draggingClassName="border-sage-500 bg-sage-50"
              >
                {file
                  ? <span className="truncate font-medium text-sage-700">Selected: {file.name}</span>
                  : <span className="text-ink-500">Drop an ID image here or click to browse</span>}
              </FileDropzone>
            </div>
            <label className="flex items-start gap-2 text-xs text-ink-600">
              <input
                type="checkbox"
                checked={consented}
                onChange={(event) => setConsented(event.target.checked)}
                required
                className="mt-0.5"
              />
              <span>I consent to automated ID image processing by the configured AI provider and have read the <a href="#/privacy" className="underline">Privacy Notice</a>.</span>
            </label>
            <button type="submit" disabled={submitting || !file || !consented} className="btn-primary w-full text-sm">
              {submitting ? 'Verifying and deleting image…' : 'Verify identity'}
            </button>
          </form>
        )}

        {error && <p role="alert" className="mt-3 rounded-lg bg-terracotta-50 p-3 text-xs text-terracotta-700">{error}</p>}
      </section>
    </div>
  );
}
