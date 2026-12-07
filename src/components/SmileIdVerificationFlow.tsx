import { useState } from 'react';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import { FileDropzone } from '@/components/FileDropzone';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

type GroqKycResult = {
  status: 'verified' | 'manual_review' | 'rejected';
  reason?: string;
  verifiedExpiresOn?: string | null;
};

export function SmileIdVerificationFlow({
  file,
  onFileChange,
  onSubmitted,
  onManualReviewRequested,
}: {
  file: File | null;
  onFileChange: (file: File | null) => void;
  onSubmitted: () => void;
  onManualReviewRequested?: (requested: boolean) => void;
}) {
  const { user } = useAuth();
  const [givenNames, setGivenNames] = useState('');
  const [lastName, setLastName] = useState('');
  const [consented, setConsented] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function startVerification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) {
      setError('Sign in before starting automatic verification.');
      return;
    }
    if (!givenNames.trim() || !lastName.trim()) {
      setError("Enter your legal given name(s) and surname as shown on the driver's license.");
      return;
    }
    if (!file) {
      setError("Choose a driver's license image.");
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      setError('Upload a JPG, PNG, or WebP driver license image no larger than 8 MB.');
      return;
    }
    if (!consented) {
      setError('Consent to automated document processing is required.');
      return;
    }

    setStarting(true);
    setError(null);
    setMessage(null);
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'webp';
    const storagePath = `${user.id}/${crypto.randomUUID()}.${extension}`;

    try {
      const { error: uploadError } = await supabase.storage
        .from('kyc-temp')
        .upload(storagePath, file, { contentType: file.type, upsert: false });
      if (uploadError) throw new Error(`Could not upload the driver's license: ${uploadError.message}`);

      const { data, error: functionError } = await supabase.functions.invoke<GroqKycResult>('verify-seller-kyc', {
        body: {
          userId: user.id,
          storagePath,
          expectedFullName: `${givenNames.trim()} ${lastName.trim()}`,
          role: 'courier',
        },
      });
      if (functionError) {
        let detail = functionError.message;
        try {
          const response = (functionError as { context?: Response }).context;
          if (response) {
            const body = await response.clone().json() as { error?: unknown };
            if (typeof body.error === 'string' && body.error) detail = body.error;
          }
        } catch {
          // Keep the generic Functions error if the response has no JSON body.
        }
        await supabase.storage.from('kyc-temp').remove([storagePath]);
        throw new Error(detail);
      }
      if (!data?.status) throw new Error('The verification service returned an incomplete result.');

      if (data.status === 'verified') {
        setMessage('Your driver’s license was verified automatically.');
        onManualReviewRequested?.(false);
        onFileChange(null);
      } else if (data.status === 'manual_review') {
        setMessage('The automated check needs administrator review.');
        onManualReviewRequested?.(true);
      } else {
        setError(data.reason || 'The driver’s license could not be verified.');
        onManualReviewRequested?.(false);
      }
      setConsented(false);
      onSubmitted();
    } catch (verificationError) {
      await supabase.storage.from('kyc-temp').remove([storagePath]).catch(() => undefined);
      setError(verificationError instanceof Error
        ? verificationError.message
        : 'Could not verify the driver’s license.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <form onSubmit={(event) => void startVerification(event)} className="mt-4 space-y-3 rounded-lg border border-sage-200 bg-sage-50/50 p-3">
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sage-700" />
        <div>
          <p className="text-xs font-semibold text-ink-800">Automated driver's license verification</p>
          <p className="mt-1 text-[11px] leading-5 text-ink-600">
            The secure automated check inspects the document, name, authenticity, and expiry date. Clear results are approved automatically; unclear or rejected results are handled according to the verification result.
          </p>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-ink-700">
          Legal given name(s)
          <input required maxLength={120} autoComplete="given-name" value={givenNames}
            onChange={(event) => setGivenNames(event.target.value)} className="input-field mt-1 text-xs" />
        </label>
        <label className="text-xs text-ink-700">
          Legal surname
          <input required maxLength={80} autoComplete="family-name" value={lastName}
            onChange={(event) => setLastName(event.target.value)} className="input-field mt-1 text-xs" />
        </label>
      </div>
      <div>
        <p className="text-xs text-ink-700">Driver's license image</p>
        <FileDropzone
          accept="image/jpeg,image/png"
          onFilesSelected={(files) => onFileChange(files[0] || null)}
          className="mt-1 flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border border-dashed border-ink-300 bg-white px-3 py-2 text-xs hover:border-ink-500"
          draggingClassName="border-sage-500 bg-sage-50"
        >
          {file ? (
            <span className="truncate font-medium text-sage-700">Selected: {file.name}</span>
          ) : (
            <span className="text-ink-500">Drop a JPG or PNG here or click to browse · max 8 MB</span>
          )}
        </FileDropzone>
      </div>
      <label className="flex items-start gap-2 text-[10px] leading-4 text-ink-600">
        <input type="checkbox" checked={consented} onChange={(event) => setConsented(event.target.checked)} required className="mt-0.5" />
        <span>
          I consent to automated document inspection for this verification. Read the <a href="#/privacy" className="underline">Privacy Notice</a> before consenting.
        </span>
      </label>
      <button type="submit" disabled={starting || !user} className="btn-primary inline-flex items-center gap-2 text-xs">
        {starting && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
        {starting ? "Verifying driver's license…" : "Verify Driver's License Automatically"}
      </button>
      {message && <p role="status" className="text-xs text-sage-700">{message}</p>}
      {error && <p role="alert" className="text-xs text-terracotta-700">{error}</p>}
    </form>
  );
}
