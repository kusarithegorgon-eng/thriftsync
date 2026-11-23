import { useState } from 'react';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

type VerificationRole = 'seller' | 'courier';
type DocumentType = 'national_id' | 'passport' | 'drivers_license';
type SmileIdSession = {
  submissionId: string;
  token: string;
  partnerId: string;
  environment: 'sandbox' | 'production';
  callbackUrl: string;
  logoUrl: string;
  policyUrl: string;
  idType: 'IDENTITY_CARD' | 'PASSPORT' | 'DRIVERS_LICENSE';
};
type SmileIdentityResult = {
  status: 'success' | 'failure' | 'cancelled';
  error?: { message?: string };
};
type SmileIdentityConfig = {
  token: string;
  product: 'document_verification';
  callback_url: string;
  environment: 'sandbox' | 'production';
  partner_details: {
    partner_id: string;
    name: string;
    logo_url: string;
    policy_url: string;
    theme_color: string;
  };
  id_selection: Record<string, string[]>;
  partner_params: Record<string, string>;
  user_details: { given_names: string; last_name: string; email: string };
  document_capture_modes: ['camera', 'upload'];
  use_strict_mode: boolean;
  onResult: (result: SmileIdentityResult) => void;
};

declare global {
  interface Window {
    SmileIdentity?: (config: SmileIdentityConfig) => void;
  }
}

const SMILE_ID_SCRIPT = 'https://cdn.usesmileid.com/inline/v12/js/script.min.js';
const DOCUMENT_LABELS: Record<DocumentType, string> = {
  national_id: 'government-issued ID',
  passport: 'passport',
  drivers_license: "driver's license",
};

function loadSmileIdSdk() {
  if (window.SmileIdentity) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[src="${SMILE_ID_SCRIPT}"]`);
    if (script?.dataset.loaded === 'true') {
      script.remove();
      reject(new Error('The secure identity-verification flow did not initialize. Refresh and retry.'));
      return;
    }

    const isNewScript = !script;
    if (!script) {
      script = document.createElement('script');
      script.src = SMILE_ID_SCRIPT;
      script.async = true;
    }

    const cleanup = () => {
      script?.removeEventListener('load', handleLoad);
      script?.removeEventListener('error', handleError);
    };
    const handleLoad = () => {
      cleanup();
      if (!window.SmileIdentity) {
        script!.dataset.loaded = 'true';
        script!.remove();
        reject(new Error('The secure identity-verification flow loaded without initializing.'));
        return;
      }
      script!.dataset.loaded = 'true';
      resolve();
    };
    const handleError = () => {
      cleanup();
      script?.remove();
      reject(new Error('The secure identity-verification flow could not be loaded. Check your connection and retry.'));
    };

    script.addEventListener('load', handleLoad, { once: true });
    script.addEventListener('error', handleError, { once: true });
    if (isNewScript) document.head.appendChild(script);
  });
}

export function SmileIdVerificationFlow({
  role,
  boutiqueId,
  documentType,
  onSubmitted,
}: {
  role: VerificationRole;
  boutiqueId?: string;
  documentType: DocumentType;
  onSubmitted: () => void;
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
    if (!user?.email) {
      setError('A verified sign-in email is required to start identity verification.');
      return;
    }
    if (!givenNames.trim() || !lastName.trim()) {
      setError('Enter your legal given name(s) and surname as shown on your ID.');
      return;
    }
    if (!consented) {
      setError('Consent to Smile ID processing is required before starting verification.');
      return;
    }
    setStarting(true);
    setError(null);
    setMessage(null);
    let submissionId: string | null = null;
    try {
      await loadSmileIdSdk();
      if (!window.SmileIdentity) {
        throw new Error('The secure identity-verification flow is not ready yet. Refresh and retry.');
      }

      const { data, error: sessionError } = await supabase.functions.invoke<SmileIdSession>('smile-kyc', {
        body: {
          action: 'start',
          role,
          ...(boutiqueId ? { boutiqueId } : {}),
          documentType,
        },
      });
      if (sessionError) throw new Error(sessionError.message);
      if (!data?.submissionId || !data.token || !data.partnerId || !data.callbackUrl
        || !data.logoUrl || !data.policyUrl || !data.idType) {
        throw new Error('The identity-verification service returned an incomplete session.');
      }
      submissionId = data.submissionId;

      window.SmileIdentity({
        token: data.token,
        product: 'document_verification',
        callback_url: data.callbackUrl,
        environment: data.environment,
        partner_details: {
          partner_id: data.partnerId,
          name: 'ThriftSync',
          logo_url: data.logoUrl,
          policy_url: data.policyUrl,
          theme_color: '#526b52',
        },
        id_selection: { PH: [data.idType] },
        partner_params: { submission_id: data.submissionId },
        user_details: {
          given_names: givenNames.trim(),
          last_name: lastName.trim(),
          email: user.email,
        },
        document_capture_modes: ['camera', 'upload'],
        use_strict_mode: true,
        onResult: (result) => {
          if (result.status === 'success') {
            setMessage('Your ID and live selfie were submitted securely. Verification is still processing; this message is not an approval.');
            setConsented(false);
            onSubmitted();
            setStarting(false);
            return;
          }

          const cancelledSubmissionId = submissionId;
          if (result.status === 'failure') {
            setError(result.error?.message || 'The verification could not be submitted. You can try again.');
          } else {
            setMessage('Verification was cancelled. No verification decision was made.');
          }
          if (cancelledSubmissionId) {
            void supabase.rpc('cancel_smile_id_verification', {
              p_submission_id: cancelledSubmissionId,
            }).then(({ error: cancelError }) => {
              if (cancelError) {
                setError(`The verification session could not be cleared: ${cancelError.message}`);
              } else {
                onSubmitted();
              }
              setStarting(false);
            });
          } else {
            setStarting(false);
          }
        },
      });
    } catch (startError) {
      if (submissionId) {
        const { error: cancelError } = await supabase.rpc('cancel_smile_id_verification', {
          p_submission_id: submissionId,
        });
        if (cancelError) {
          setError(`${startError instanceof Error ? startError.message : 'Could not start verification.'} The unused verification session could not be cleared; refresh status or contact support.`);
          setStarting(false);
          return;
        }
      }
      setError(startError instanceof Error ? startError.message : 'Could not start identity verification.');
      setStarting(false);
    }
  }

  return (
    <form onSubmit={(event) => void startVerification(event)} className="mt-4 space-y-3 rounded-lg border border-sage-200 bg-sage-50/50 p-3">
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sage-700" />
        <div>
          <p className="text-xs font-semibold text-ink-800">Automated {role === 'courier' ? "driver's license" : 'identity'} verification</p>
          <p className="mt-1 text-[11px] leading-5 text-ink-600">
            Smile ID checks your {DOCUMENT_LABELS[documentType]}, live selfie/liveness, document validity, and name match. Clean results are processed automatically; unclear or flagged results are sent for administrator review. ThriftSync does not save images for clean results. Images returned with flagged results may be copied into private storage, and an administrator must log a reason before viewing them.
          </p>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-ink-700">
          Legal given name(s)
          <input
            required
            maxLength={120}
            autoComplete="given-name"
            value={givenNames}
            onChange={(event) => setGivenNames(event.target.value)}
            className="input-field mt-1 text-xs"
          />
        </label>
        <label className="text-xs text-ink-700">
          Legal surname
          <input
            required
            maxLength={80}
            autoComplete="family-name"
            value={lastName}
            onChange={(event) => setLastName(event.target.value)}
            className="input-field mt-1 text-xs"
          />
        </label>
      </div>
      <label className="flex items-start gap-2 text-[10px] leading-4 text-ink-600">
        <input
          type="checkbox"
          checked={consented}
          onChange={(event) => setConsented(event.target.checked)}
          required
          className="mt-0.5"
        />
        <span>
          I consent to sending my ID image, legal name, account email, selfie, and liveness data to Smile ID for automated document authenticity, identity-match, and fraud checks. ThriftSync stores verification outcomes and may retain returned images for exception review. Review the <a href="https://usesmileid.com/privacy" target="_blank" rel="noreferrer" className="underline">Smile ID Privacy Notice</a> and the ThriftSync <a href="#/privacy" className="underline">Privacy Notice</a> before consenting.
        </span>
      </label>
      <button type="submit" disabled={starting || !user?.email} className="btn-primary inline-flex items-center gap-2 text-xs">
        {starting && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
        {starting ? 'Starting secure verification…' : 'Verify securely with Smile ID'}
      </button>
      {message && <p role="status" className="text-xs text-sage-700">{message}</p>}
      {error && <p role="alert" className="text-xs text-terracotta-700">{error}</p>}
    </form>
  );
}
