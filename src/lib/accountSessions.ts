import type { Session } from '@supabase/supabase-js';

const DEVICE_ACCOUNTS_KEY = 'thriftsync.device-accounts.v1';

export type DeviceAccount = {
  userId: string;
  email: string;
};

type StoredDeviceAccount = DeviceAccount & {
  refreshToken: string;
  lastUsedAt: number;
  keepAfterSignOut?: boolean;
};

function isStoredDeviceAccount(value: unknown): value is StoredDeviceAccount {
  if (!value || typeof value !== 'object') return false;
  const account = value as Record<string, unknown>;
  return typeof account.userId === 'string'
    && typeof account.email === 'string'
    && typeof account.refreshToken === 'string'
    && typeof account.lastUsedAt === 'number';
}

function readStoredAccounts(): StoredDeviceAccount[] {
  try {
    const stored = localStorage.getItem(DEVICE_ACCOUNTS_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) throw new Error('Stored device accounts are not a list.');
    return parsed.filter(isStoredDeviceAccount);
  } catch (error) {
    console.error('Could not read saved device accounts:', error);
    return [];
  }
}

function writeStoredAccounts(accounts: StoredDeviceAccount[]): boolean {
  try {
    localStorage.setItem(DEVICE_ACCOUNTS_KEY, JSON.stringify(accounts));
    return true;
  } catch (error) {
    console.error('Could not save device accounts for switching:', error);
    return false;
  }
}

export function getDeviceAccounts(): DeviceAccount[] {
  const uniqueAccounts = new Map(
    readStoredAccounts()
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
      .map((account) => [account.userId, account]),
  );
  return Array.from(uniqueAccounts.values(), ({ userId, email }) => ({ userId, email }));
}

export function rememberDeviceAccount(session: Session, keepAfterSignOut = false): boolean {
  const account = session.user;
  if (!account.id || !session.refresh_token) return false;

  const storedAccounts = readStoredAccounts();
  const existingAccount = storedAccounts.find((saved) => saved.userId === account.id);
  const accounts = storedAccounts.filter((saved) => saved.userId !== account.id);
  accounts.unshift({
    userId: account.id,
    email: account.email || '',
    refreshToken: session.refresh_token,
    lastUsedAt: Date.now(),
    keepAfterSignOut: keepAfterSignOut || existingAccount?.keepAfterSignOut === true,
  });
  return writeStoredAccounts(accounts);
}

export function getDeviceAccountRefreshToken(userId: string): string | null {
  return readStoredAccounts().find((account) => account.userId === userId)?.refreshToken || null;
}

export function isDeviceAccountSavedForSwitching(userId: string): boolean {
  return readStoredAccounts().some((account) => account.userId === userId && account.keepAfterSignOut === true);
}

export function removeDeviceAccount(userId: string): void {
  writeStoredAccounts(readStoredAccounts().filter((account) => account.userId !== userId));
}
