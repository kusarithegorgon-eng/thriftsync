import { useEffect, useState } from 'react';
import { Gavel, Mail, Lock, User, Facebook } from 'lucide-react';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

export function AuthPage() {
  const { navigate } = useRouter();
  const {
    user,
    passwordRecovery,
    signIn,
    signInWithOAuth,
    signUp,
    requestPasswordReset,
    updatePassword,
    clearPasswordRecovery,
    verifySignupOtp,
    resendSignupOtp,
  } = useAuth();
  const courierSetupRequired = Boolean(user?.courierSetupRequired);
  const passwordSetupRequired = passwordRecovery || courierSetupRequired;
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [awaitingOtp, setAwaitingOtp] = useState(false);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (awaitingOtp && user) navigate({ name: 'home' });
  }, [awaitingOtp, user, navigate]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    if (awaitingOtp) {
      const { error: verificationError } = await verifySignupOtp(email, otp);
      if (verificationError) setError(verificationError);
      else navigate({ name: 'home' });
      setLoading(false);
      return;
    }

    if (passwordSetupRequired) {
      if (password !== confirmPassword) {
        setError('The passwords do not match.');
        setLoading(false);
        return;
      }
      const { error: updateError } = await updatePassword(password);
      if (updateError) setError(updateError);
      else {
        clearPasswordRecovery();
        setPassword('');
        setConfirmPassword('');
        if (courierSetupRequired) navigate({ name: 'home' });
        else {
          setNotice('Your password has been updated.');
          navigate({ name: 'home' });
        }
      }
      setLoading(false);
      return;
    }

    if (mode === 'reset') {
      const { error: resetError } = await requestPasswordReset(email);
      if (resetError) setError(resetError);
      else setNotice('If an account exists for that email, a password reset link will be sent.');
      setLoading(false);
      return;
    }

    if (mode === 'signin') {
      const { error: signInError } = await signIn(email, password);
      if (signInError) setError(signInError);
      else navigate({ name: 'home' });
    } else {
      const { error: signUpError, verificationRequired } = await signUp(email, password, displayName);
      if (signUpError) setError(signUpError);
      else if (verificationRequired) {
        setAwaitingOtp(true);
        setNotice(`Enter the verification code sent to ${email}.`);
      }
    }
    setLoading(false);
  }

  async function resendCode() {
    setError(null);
    setNotice(null);
    setLoading(true);
    const { error: resendError } = await resendSignupOtp(email);
    if (resendError) setError(resendError);
    else setNotice(`A new verification code was sent to ${email}.`);
    setLoading(false);
  }

  async function handleOAuthSignIn(provider: 'google' | 'facebook' | 'x') {
    setError(null);
    setNotice(null);
    setLoading(true);
    const { error: oauthError } = await signInWithOAuth(provider);
    if (oauthError) {
      setError(oauthError);
      setLoading(false);
    }
  }

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-12 animate-fade-in">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-ink-900 mb-4">
            <Gavel className="w-7 h-7 text-cream" strokeWidth={2.2} />
          </div>
          <h1 className="font-serif text-2xl font-bold text-ink-900">
            {awaitingOtp
              ? 'Verify your email'
              : passwordSetupRequired
                ? courierSetupRequired ? 'Set your driver password' : 'Choose a new password'
                : mode === 'signin'
                ? 'Sign in to ThriftSync'
                  : mode === 'reset'
                    ? 'Reset your password'
                    : 'Join ThriftSync'}
          </h1>
          <p className="text-sm text-ink-500 mt-1">
            {awaitingOtp
              ? 'Enter the one-time code or open the confirmation link in your email to finish creating your account.'
              : passwordSetupRequired
                ? courierSetupRequired
                  ? 'Create a password to finish setting up your seller-managed driver account.'
                  : 'Enter and confirm a new password for your account.'
                : mode === 'signin'
                  ? 'Enter your credentials to access your account.'
                  : mode === 'reset'
                    ? 'We will email you a secure password reset link.'
                    : 'Create an account to buy, sell, or trade in Cebu.'}
          </p>
        </div>

        <div className="card p-6">
          {/* Mode toggle */}
          {!awaitingOtp && !passwordSetupRequired && mode !== 'reset' && <div className="flex gap-1 p-1 bg-ink-50 rounded-lg mb-5">
            <button
              onClick={() => setMode('signin')}
              className={cn(
                'flex-1 py-2 rounded-md text-sm font-medium transition-colors',
                mode === 'signin' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
              )}
            >
              Sign In
            </button>
            <button
              onClick={() => setMode('signup')}
              className={cn(
                'flex-1 py-2 rounded-md text-sm font-medium transition-colors',
                mode === 'signup' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
              )}
            >
              Sign Up
            </button>
          </div>}

          <form onSubmit={handleSubmit} className="space-y-4">
            {awaitingOtp ? (
              <>
                <div>
                  <label htmlFor="signup-otp" className="text-xs font-medium text-ink-700 mb-1.5 block">Verification code</label>
                  <input
                    id="signup-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={10}
                    value={otp}
                    onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="Enter code"
                    className="input-field text-center font-mono tracking-[0.25em]"
                    required
                  />
                </div>
                {notice && <p role="status" className="text-xs text-sage-700">{notice}</p>}
                <div className="flex items-center justify-between text-xs">
                  <button type="button" onClick={() => void resendCode()} disabled={loading} className="text-ink-700 hover:text-terracotta-700 font-medium">
                    Resend code
                  </button>
                  <button
                    type="button"
                    onClick={() => { setAwaitingOtp(false); setOtp(''); setError(null); setNotice(null); }}
                    className="text-ink-500 hover:text-ink-900"
                  >
                    Change email
                  </button>
                </div>
              </>
            ) : !passwordSetupRequired && mode === 'signup' && (
              <>
                <p className="text-xs text-ink-500">
                  Every account can shop and sell. Create a boutique to list items and manage delivery drivers.
                </p>
                <div>
                  <label className="text-xs font-medium text-ink-700 mb-1.5 block">Display Name</label>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your name"
                      className="input-field pl-10"
                      required
                    />
                  </div>
                </div>
              </>
            )}

            {!awaitingOtp && !passwordSetupRequired && <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Email</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="input-field pl-10"
                  required
                />
              </div>
            </div>}

            {!awaitingOtp && (passwordSetupRequired || mode !== 'reset') && <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">
                {passwordSetupRequired ? (courierSetupRequired ? 'Create password' : 'New password') : 'Password'}
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={passwordSetupRequired ? 'At least 8 characters' : '••••••••'}
                  className="input-field pl-10"
                  minLength={passwordSetupRequired ? 8 : undefined}
                  required
                />
              </div>
            </div>}
            {passwordSetupRequired && <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Confirm new password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your new password"
                  className="input-field pl-10"
                  minLength={8}
                  required
                />
              </div>
            </div>}

            {error && (
              <div className="p-3 bg-terracotta-50 border border-terracotta-200 rounded-lg text-sm text-terracotta-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full btn-primary py-3"
            >
              {loading
                ? 'Please wait...'
                : awaitingOtp
                  ? 'Verify email'
                  : passwordRecovery
                    ? courierSetupRequired ? 'Finish driver setup' : 'Update password'
                    : mode === 'reset'
                      ? 'Send reset link'
                      : mode === 'signin'
                        ? 'Sign In'
                        : 'Create Account'}
            </button>
            {!awaitingOtp && !passwordSetupRequired && notice && (
              <p role="status" className="text-xs text-sage-700">{notice}</p>
            )}
          </form>

          {!awaitingOtp && !passwordSetupRequired && (mode === 'signin' || mode === 'signup') && (
            <div className="mt-5 space-y-3">
              <div className="flex items-center gap-3 text-xs text-ink-400">
                <span className="h-px flex-1 bg-ink-100" />
                <span>or continue with</span>
                <span className="h-px flex-1 bg-ink-100" />
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleOAuthSignIn('google')}
                  className="btn-secondary inline-flex items-center justify-center gap-2 text-xs"
                >
                  <span aria-hidden="true" className="font-bold text-base text-blue-600">G</span>
                  Google
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleOAuthSignIn('facebook')}
                  className="btn-secondary inline-flex items-center justify-center gap-2 text-xs"
                >
                  <Facebook className="h-4 w-4 text-blue-700" />
                  Facebook
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleOAuthSignIn('x')}
                  className="btn-secondary inline-flex items-center justify-center gap-2 text-xs"
                >
                  <span aria-hidden="true" className="font-bold text-base text-ink-900">X</span>
                  X
                </button>
              </div>
            </div>
          )}

          {!awaitingOtp && !passwordSetupRequired && mode === 'signin' && (
            <button
              type="button"
              onClick={() => { setMode('reset'); setError(null); setNotice(null); }}
              className="mt-4 block w-full text-center text-xs font-medium text-ink-600 hover:text-terracotta-700"
            >
              Forgot password?
            </button>
          )}
          {!awaitingOtp && !passwordSetupRequired && mode === 'reset' && (
            <button
              type="button"
              onClick={() => { setMode('signin'); setError(null); setNotice(null); }}
              className="mt-4 block w-full text-center text-xs font-medium text-ink-600 hover:text-terracotta-700"
            >
              Back to sign in
            </button>
          )}
          {!awaitingOtp && !passwordSetupRequired && (mode === 'signin' || mode === 'signup') && <p className="text-xs text-ink-400 text-center mt-4">
            {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
            <button
              onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
              className="text-ink-900 font-medium hover:text-terracotta-600 transition-colors"
            >
              {mode === 'signin' ? 'Sign up' : 'Sign in'}
            </button>
          </p>}
        </div>
      </div>
    </div>
  );
}
