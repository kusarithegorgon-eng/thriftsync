import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  getDeviceAccountRefreshToken,
  getDeviceAccounts,
  isDeviceAccountSavedForSwitching,
  rememberDeviceAccount,
  removeDeviceAccount,
  type DeviceAccount,
} from './accountSessions';
import { supabase, supabaseAuthStorageKey, type Profile } from './supabase';

const SAVED_ACCOUNT_SIGN_OUT_CHANNEL = 'thriftsync-saved-account-sign-out';
const SAVED_ACCOUNT_SIGN_OUT_STORAGE_KEY = 'thriftsync.saved-account-sign-out';

type AuthContextValue = {
  user: { id: string; email: string; courierSetupRequired: boolean } | null;
  profile: Profile | null;
  deviceAccounts: DeviceAccount[];
  restrictionReason: string | null;
  loading: boolean;
  passwordRecovery: boolean;
  welcomeBackName: string | null;
  consumeWelcomeBack: () => void;
  signUp: (email: string, password: string, displayName: string) => Promise<{ error: string | null; verificationRequired: boolean }>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signInWithOAuth: (provider: 'google' | 'facebook' | 'x') => Promise<{ error: string | null }>;
  switchAccount: (userId: string) => Promise<{ error: string | null }>;
  removeDeviceAccount: (userId: string) => void;
  requestPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (password: string) => Promise<{ error: string | null }>;
  clearPasswordRecovery: () => void;
  verifySignupOtp: (email: string, token: string) => Promise<{ error: string | null }>;
  resendSignupOtp: (email: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<{ id: string; email: string; courierSetupRequired: boolean } | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [deviceAccounts, setDeviceAccounts] = useState<DeviceAccount[]>(() => getDeviceAccounts());
  const [restrictionReason, setRestrictionReason] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [welcomeBackName, setWelcomeBackName] = useState<string | null>(null);

  async function fetchProfile(userId: string): Promise<Profile | null> {
    const profileResult = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (profileResult.error) {
      console.error('Error fetching profile:', profileResult.error);
      return null;
    }
    if (!profileResult.data) return null;
    const nextProfile = profileResult.data as Profile;
    setProfile(nextProfile);
    if (!nextProfile.account_status || nextProfile.account_status === 'active') {
      setRestrictionReason(null);
      return nextProfile;
    }

    const restrictionResult = await supabase
      .from('account_restrictions')
      .select('reason')
      .eq('profile_id', userId)
      .maybeSingle();
    if (restrictionResult.error) {
      console.error('Error fetching account restriction reason:', restrictionResult.error);
      setRestrictionReason(null);
    } else {
      setRestrictionReason(restrictionResult.data?.reason || null);
    }
    return nextProfile;
  }

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      if (session?.user) {
        rememberDeviceAccount(session);
        setDeviceAccounts(getDeviceAccounts());
        setUser({
          id: session.user.id,
          email: session.user.email || '',
          courierSetupRequired: session.user.user_metadata?.courier_setup_required === true,
        });
        fetchProfile(session.user.id);
      }
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      (async () => {
        if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true);
        if (session?.user) {
          rememberDeviceAccount(session);
          setDeviceAccounts(getDeviceAccounts());
          setUser({
            id: session.user.id,
            email: session.user.email || '',
            courierSetupRequired: session.user.user_metadata?.courier_setup_required === true,
          });
          const nextProfile = await fetchProfile(session.user.id);
          if (event === 'SIGNED_IN' && sessionStorage.getItem('thriftsync.oauth-login-pending') === 'true') {
            sessionStorage.removeItem('thriftsync.oauth-login-pending');
            setWelcomeBackName(
              nextProfile?.display_name
                || session.user.user_metadata?.display_name
                || session.user.user_metadata?.full_name
                || session.user.email?.split('@')[0]
                || 'there',
            );
          }
        } else {
          setUser(null);
          setProfile(null);
          setRestrictionReason(null);
        }
        if (event === 'SIGNED_OUT') {
          setUser(null);
          setProfile(null);
          setRestrictionReason(null);
          setPasswordRecovery(false);
        }
      })();
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined;
    const channel = new BroadcastChannel(SAVED_ACCOUNT_SIGN_OUT_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === 'signed-out') window.location.reload();
    };
    return () => channel.close();
  }, []);

  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key === SAVED_ACCOUNT_SIGN_OUT_STORAGE_KEY) window.location.reload();
    }
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  useEffect(() => {
    if (user?.courierSetupRequired && window.location.hash !== '#/auth') {
      window.location.hash = '/auth';
    }
  }, [user?.courierSetupRequired]);

  async function signUp(email: string, password: string, displayName: string) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: window.location.origin,
        data: { display_name: displayName },
      },
    });

    if (error) return { error: error.message, verificationRequired: false };

    if (data.session) {
      await supabase.auth.signOut();
      return {
        error: 'Email verification is disabled for this project. Enable Confirm email in Supabase Auth settings, then try again.',
        verificationRequired: false,
      };
    }

    return { error: null, verificationRequired: true };
  }

  async function verifySignupOtp(email: string, token: string) {
    const { error } = await supabase.auth.verifyOtp({ email, token, type: 'signup' });
    return { error: error?.message || null };
  }

  async function resendSignupOtp(email: string) {
    const { error } = await supabase.auth.resend({ type: 'signup', email });
    return { error: error?.message || null };
  }

  async function signIn(email: string, password: string) {
    const { data: currentSession } = await supabase.auth.getSession();
    if (currentSession.session) rememberDeviceAccount(currentSession.session, true);

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error: error.message };
    if (data.user) {
      if (data.session) rememberDeviceAccount(data.session);
      setDeviceAccounts(getDeviceAccounts());
      setUser({
        id: data.user.id,
        email: data.user.email || '',
        courierSetupRequired: data.user.user_metadata?.courier_setup_required === true,
      });
      const signedInProfile = await fetchProfile(data.user.id);
      setWelcomeBackName(
        signedInProfile?.display_name
          || data.user.user_metadata?.display_name
          || data.user.email?.split('@')[0]
          || 'there',
      );
    }
    return { error: null };
  }

  async function signInWithOAuth(provider: 'google' | 'facebook' | 'x') {
    sessionStorage.setItem('thriftsync.oauth-login-pending', 'true');
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: window.location.origin },
    });
    if (error) sessionStorage.removeItem('thriftsync.oauth-login-pending');
    return { error: error?.message || null };
  }

  const consumeWelcomeBack = useCallback(() => setWelcomeBackName(null), []);

  async function switchAccount(userId: string) {
    if (userId === user?.id) return { error: null };
    const { data: currentSession, error: currentSessionError } = await supabase.auth.getSession();
    if (currentSessionError) return { error: currentSessionError.message };
    if (currentSession.session) rememberDeviceAccount(currentSession.session, true);

    const refreshToken = getDeviceAccountRefreshToken(userId);
    if (!refreshToken) {
      setDeviceAccounts(getDeviceAccounts());
      return { error: 'This account is no longer saved on this device. Sign in again to add it.' };
    }

    const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken });
    if (error) return { error: `Could not switch accounts: ${error.message}` };
    if (!data.session?.user) return { error: 'Could not restore this account. Sign in again to add it.' };

    rememberDeviceAccount(data.session);
    setDeviceAccounts(getDeviceAccounts());
    setUser({
      id: data.session.user.id,
      email: data.session.user.email || '',
      courierSetupRequired: data.session.user.user_metadata?.courier_setup_required === true,
    });
    await fetchProfile(data.session.user.id);
    return { error: null };
  }

  function forgetDeviceAccount(userId: string) {
    removeDeviceAccount(userId);
    setDeviceAccounts(getDeviceAccounts());
  }

  async function requestPasswordReset(email: string) {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin,
    });
    return { error: error?.message || null };
  }

  async function updatePassword(password: string) {
    const update = user?.courierSetupRequired
      ? { password, data: { courier_setup_required: false } }
      : { password };
    const { data, error } = await supabase.auth.updateUser(update);
    if (!error && data.user) {
      setUser({
        id: data.user.id,
        email: data.user.email || '',
        courierSetupRequired: data.user.user_metadata?.courier_setup_required === true,
      });
    }
    return { error: error?.message || null };
  }

  function clearPasswordRecovery() {
    setPasswordRecovery(false);
  }

  async function signOut() {
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) {
      console.error('Could not check the current session before signing out:', sessionError);
      return;
    }

    const shouldKeepAccount = session?.user.id
      ? isDeviceAccountSavedForSwitching(session.user.id)
        || window.confirm(
          `Save ${session.user.email || 'this account'} in Switch Account on this device before signing out? Choose OK to save it, or Cancel to sign out without saving.`,
        )
      : false;

    if (session?.user.id && shouldKeepAccount) {
      if (!rememberDeviceAccount(session, true)) {
        window.alert('This account could not be saved on this device, so you are still signed in.');
        return;
      }
      try {
        localStorage.removeItem(supabaseAuthStorageKey);
        localStorage.removeItem(`${supabaseAuthStorageKey}-user`);
      } catch (error) {
        console.error('Could not clear the local session while preserving the saved account:', error);
        window.alert('Could not safely sign out on this device. Please try again.');
        return;
      }

      setUser(null);
      setProfile(null);
      setRestrictionReason(null);
      setPasswordRecovery(false);
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          const channel = new BroadcastChannel(SAVED_ACCOUNT_SIGN_OUT_CHANNEL);
          channel.postMessage('signed-out');
          channel.close();
        } catch (error) {
          console.error('Could not notify other tabs that this account signed out:', error);
        }
      }
      try {
        localStorage.setItem(SAVED_ACCOUNT_SIGN_OUT_STORAGE_KEY, crypto.randomUUID());
      } catch (error) {
        console.error('Could not notify other tabs that this account signed out:', error);
      }
      window.location.reload();
      return;
    }

    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) {
      console.error('Could not sign out:', error);
      return;
    }
    if (session?.user.id) forgetDeviceAccount(session.user.id);
    setUser(null);
    setProfile(null);
    setRestrictionReason(null);
  }

  async function refreshProfile() {
    if (user) await fetchProfile(user.id);
  }

  return (
    <AuthContext.Provider value={{
      user,
      profile,
      deviceAccounts,
      restrictionReason,
      loading,
      passwordRecovery,
      welcomeBackName,
      consumeWelcomeBack,
      signUp,
      signIn,
      signInWithOAuth,
      switchAccount,
      removeDeviceAccount: forgetDeviceAccount,
      requestPasswordReset,
      updatePassword,
      clearPasswordRecovery,
      verifySignupOtp,
      resendSignupOtp,
      signOut,
      refreshProfile,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
