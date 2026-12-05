import React, { useEffect } from 'react';
import { Loader2, LogOut } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { preloadAccount, signInWithGoogle, signOutAccount, useAccount } from './accountStore.js';

function GoogleMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function Avatar({ name, photoURL, size = 'h-7 w-7' }: { name: string; photoURL: string | null; size?: string }) {
  if (photoURL) {
    return (
      <img
        src={photoURL}
        alt=""
        referrerPolicy="no-referrer"
        className={`${size} shrink-0 rounded-full object-cover ring-1 ring-slate-700`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${size} flex shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white`}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export interface AccountButtonProps {
  /** card: full-width block (entry screen). chip: compact inline control (header, library). */
  variant?: 'card' | 'chip';
  className?: string;
}

/** Google sign-in: saves the music library & playlists to the user's account. */
export function AccountButton({ variant = 'chip', className = '' }: AccountButtonProps) {
  const { configured, ready, user, busy, error } = useAccount();

  useEffect(() => {
    // Warm Firebase so the tap opens Google's popup straight away (Safari needs that).
    if (configured && !user) {
      const id = window.setTimeout(preloadAccount, 600);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [configured, user]);

  if (!configured) return null;

  if (user) {
    if (variant === 'card') {
      return (
        <div
          data-testid="account-card"
          className={`flex items-center gap-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-3 ${className}`.trim()}
        >
          <Avatar name={user.displayName} photoURL={user.photoURL} size="h-9 w-9" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white">{user.displayName}</p>
            <p className="truncate text-xs text-slate-400">{t('Playlist được lưu vào tài khoản Google')}</p>
          </div>
          <button
            type="button"
            data-testid="account-signout"
            onClick={() => void signOutAccount()}
            disabled={busy}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 px-3 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t('Đăng xuất')}
          </button>
        </div>
      );
    }
    return (
      <div
        data-testid="account-chip"
        title={user.email || user.displayName}
        className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 py-1 pl-1.5 pr-1 sm:min-h-[36px] ${className}`.trim()}
      >
        <Avatar name={user.displayName} photoURL={user.photoURL} size="h-6 w-6" />
        <span className="max-w-[9rem] truncate text-xs font-medium text-slate-200">{user.displayName}</span>
        <button
          type="button"
          data-testid="account-signout"
          onClick={() => void signOutAccount()}
          disabled={busy}
          aria-label={t('Đăng xuất')}
          title={t('Đăng xuất')}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-rose-300"
        >
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  const label = variant === 'card' ? t('Đăng nhập Google để lưu playlist') : t('Đăng nhập Google');
  return (
    <div className={`${variant === 'card' ? 'w-full' : 'inline-flex flex-col'} ${className}`.trim()}>
      <button
        type="button"
        data-testid="google-signin-btn"
        onClick={() => void signInWithGoogle()}
        disabled={busy || !ready}
        className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-70 sm:min-h-[36px] ${
          variant === 'card' ? 'w-full py-2.5' : 'py-1.5 text-xs'
        }`}
        style={{ backgroundColor: '#ffffff', color: '#1f2937' }}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleMark />}
        {label}
      </button>
      {error && (
        <p role="alert" data-testid="account-error" className="mt-1.5 text-xs text-rose-300">
          {t(error)}
        </p>
      )}
    </div>
  );
}
