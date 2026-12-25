import React from 'react';
import { t } from '../i18n/index.js';

/** Without this, one broken component leaves the whole app as a blank page. */
export class AppErrorBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[App] Screen crashed:', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main
        role="alert"
        data-testid="app-error-screen"
        className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 bg-slate-950 p-6 text-center text-slate-200"
      >
        <h1 className="text-lg font-bold text-white">{t('Ứng dụng vừa gặp lỗi')}</h1>
        <p className="max-w-sm text-sm text-slate-400">{t('Tải lại trang để vào lại. Thư viện nhạc trên máy bạn vẫn còn.')}</p>
        <button
          type="button"
          data-testid="app-error-reload"
          onClick={() => window.location.reload()}
          className="mt-2 min-h-[44px] cursor-pointer rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white transition hover:bg-indigo-500"
        >
          {t('Tải lại trang')}
        </button>
      </main>
    );
  }
}
