import { t } from '../i18n/index.js';

const version = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

/** Small always-visible build label so users can tell which deployed build they are running. */
export function AppVersionBadge() {
  return (
    <div
      data-testid="app-version"
      title={t('Phiên bản ứng dụng')}
      className="pointer-events-none fixed bottom-1 right-2 z-50 select-none rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-slate-200/90 shadow-sm max-sm:bottom-auto max-sm:top-[env(safe-area-inset-top)] max-sm:right-1 max-sm:rounded-t-none max-sm:px-1 max-sm:py-0 max-sm:text-[8px] max-sm:leading-[10px] max-sm:opacity-70"
    >
      {version}
    </div>
  );
}
