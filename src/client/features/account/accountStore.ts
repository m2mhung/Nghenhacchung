import { useSyncExternalStore } from 'react';
import { isCloudConfigured } from './firebaseConfig.js';
import { getLoadedFirebase, loadFirebase, type FirebaseSdk } from './firebaseClient.js';

export interface AccountUser {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string | null;
}

export interface AccountState {
  /** Firebase config present → sign-in is offered at all. */
  configured: boolean;
  /** Auth state is known (or we know nobody signed in on this device). */
  ready: boolean;
  user: AccountUser | null;
  busy: boolean;
  error: string | null;
}

/** Remembers that this device had a signed-in user, so Firebase loads on start-up only then. */
export const ACCOUNT_HINT_KEY = 'nnc_account_hint';

const listeners = new Set<() => void>();
let state: AccountState = {
  configured: isCloudConfigured(),
  ready: false,
  user: null,
  busy: false,
  error: null,
};
let started = false;

function setState(patch: Partial<AccountState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function readHint(): boolean {
  try {
    return window.localStorage.getItem(ACCOUNT_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

function writeHint(on: boolean) {
  try {
    if (on) window.localStorage.setItem(ACCOUNT_HINT_KEY, '1');
    else window.localStorage.removeItem(ACCOUNT_HINT_KEY);
  } catch {
    // ignore
  }
}

function toAccountUser(u: import('firebase/auth').User): AccountUser {
  return {
    uid: u.uid,
    displayName: u.displayName || (u.email ? u.email.split('@')[0] : 'Google'),
    email: u.email ?? '',
    photoURL: u.photoURL ?? null,
  };
}

function friendlyAuthError(err: unknown): string | null {
  const code = (err as { code?: string } | null)?.code ?? '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return null;
  if (code === 'auth/unauthorized-domain') return 'Trang này chưa được bật đăng nhập. Hãy báo cho người quản trị.';
  if (code === 'auth/network-request-failed') return 'Mất kết nối mạng, chưa đăng nhập được.';
  return 'Đăng nhập Google không thành công, thử lại nhé.';
}

function attach(sdk: FirebaseSdk) {
  if (started) return;
  started = true;
  sdk.authMod.onAuthStateChanged(sdk.auth, (u) => {
    writeHint(Boolean(u));
    setState({ ready: true, user: u ? toAccountUser(u) : null, busy: false });
  });
  // Finishes a redirect sign-in (used when the popup was blocked, e.g. iOS home-screen app).
  sdk.authMod.getRedirectResult(sdk.auth).catch((err) => {
    const msg = friendlyAuthError(err);
    if (msg) setState({ error: msg });
  });
}

async function start(silent = false): Promise<FirebaseSdk | null> {
  if (!state.configured) return null;
  try {
    const sdk = await loadFirebase();
    attach(sdk);
    return sdk;
  } catch {
    setState(silent ? { ready: true } : { ready: true, busy: false, error: 'Không tải được dịch vụ đăng nhập.' });
    return null;
  }
}

/** Called once at app start: only loads Firebase if this device was signed in before. */
export function initAccount(): void {
  if (!state.configured || typeof window === 'undefined') {
    setState({ ready: true });
    return;
  }
  if (readHint()) void start(true);
  else setState({ ready: true });
}

/** Warm the SDK (e.g. when a sign-in button appears) so the tap can open the popup at once. */
export function preloadAccount(): void {
  if (state.configured) void start(true);
}

export async function signInWithGoogle(): Promise<void> {
  if (!state.configured) return;
  setState({ busy: true, error: null });
  // Use the already-loaded SDK synchronously so Safari still treats the popup as user-initiated.
  const sdk = getLoadedFirebase() ?? (await start());
  if (!sdk) return;
  attach(sdk);
  const provider = new sdk.authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await sdk.authMod.signInWithPopup(sdk.auth, provider);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code ?? '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      try {
        await sdk.authMod.signInWithRedirect(sdk.auth, provider);
        return;
      } catch (err2) {
        setState({ busy: false, error: friendlyAuthError(err2) });
        return;
      }
    }
    setState({ busy: false, error: friendlyAuthError(err) });
  }
}

export async function signOutAccount(): Promise<void> {
  const sdk = getLoadedFirebase();
  writeHint(false);
  if (!sdk) {
    setState({ user: null });
    return;
  }
  setState({ busy: true });
  try {
    await sdk.authMod.signOut(sdk.auth);
  } finally {
    setState({ busy: false, user: null });
  }
}

export function clearAccountError(): void {
  if (state.error) setState({ error: null });
}

export function getAccountState(): AccountState {
  return state;
}

export function subscribeAccount(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAccount(): AccountState {
  return useSyncExternalStore(subscribeAccount, getAccountState, getAccountState);
}

/** Test helper. */
export function resetAccountForTests(patch: Partial<AccountState> = {}): void {
  started = false;
  state = { configured: isCloudConfigured(), ready: true, user: null, busy: false, error: null, ...patch };
  listeners.forEach((l) => l());
}
