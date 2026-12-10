const version = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

/** Small always-visible build label so users can tell which deployed build they are running. */
export function AppVersionBadge() {
  return (
    <div
      data-testid="app-version"
      title="Phiên bản ứng dụng"
      className="pointer-events-none fixed bottom-1 right-2 z-50 select-none rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-slate-200/90 shadow-sm"
    >
      {version}
    </div>
  );
}
