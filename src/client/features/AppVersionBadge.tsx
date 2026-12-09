const version = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

/** Small always-visible build label so users can tell which deployed build they are running. */
export function AppVersionBadge() {
  return (
    <div
      data-testid="app-version"
      title="Phiên bản ứng dụng"
      className="pointer-events-none fixed bottom-1 right-2 z-50 select-none text-[10px] text-slate-500/80"
    >
      {version}
    </div>
  );
}
