import React, { useEffect, useState } from 'react';
import { Sun } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { registerPlatformSleepCleanup } from '../../lib/platformAudio.js';

export function isWakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.wakeLock?.request === 'function';
}

export function WakeLockControl(): React.ReactElement {
  const isSupported = isWakeLockSupported();
  const [isEnabled, setIsEnabled] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  useEffect(() => {
    if (!isEnabled || !isSupported) return;

    let active = true;
    let pending = false;
    let sentinel: WakeLockSentinel | null = null;
    const acquire = async () => {
      if (!active || pending || (sentinel && !sentinel.released) || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (!active || document.visibilityState !== 'visible') {
          void lock.release().catch(() => {});
          return;
        }
        if (lock.released) return;
        sentinel = lock;
        lock.addEventListener('release', () => {
          if (sentinel !== lock) return;
          sentinel = null;
          setIsLocked(false);
        }, { once: true });
        setIsLocked(true);
      } catch {
        // Browsers can deny the lock temporarily (for example during low battery).
      } finally {
        pending = false;
      }
    };

    const stop = () => {
      active = false;
      const lock = sentinel;
      sentinel = null;
      if (lock) void lock.release().catch(() => {});
    };
    const unregister = registerPlatformSleepCleanup(() => {
      stop();
      setIsEnabled(false);
      setIsLocked(false);
    });
    document.addEventListener('visibilitychange', acquire);
    void acquire();
    return () => {
      unregister();
      document.removeEventListener('visibilitychange', acquire);
      stop();
    };
  }, [isEnabled, isSupported]);

  return (
    <button
      type="button"
      data-testid="wake-lock-toggle"
      aria-pressed={isEnabled}
      disabled={!isSupported}
      title={!isSupported ? t('Trình duyệt không hỗ trợ giữ sáng màn hình') : undefined}
      onClick={() => {
        if (isEnabled) setIsLocked(false);
        setIsEnabled(!isEnabled);
      }}
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-600 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-amber-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-70 sm:min-h-[36px]"
    >
      <Sun aria-hidden="true" className="h-3.5 w-3.5 text-amber-300" />
      {isLocked ? t('Đang giữ sáng') : t('Giữ sáng màn hình')}
    </button>
  );
}
