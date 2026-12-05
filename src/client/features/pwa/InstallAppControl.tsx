import React, { useEffect } from 'react';
import { PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePwaInstall } from './usePwaInstall';

export interface InstallAppControlProps {
  className?: string;
}

export const IOS_INSTALL_GUIDE_TEXT =
  "Cài Nghe Nhạc Chung ra Màn hình chính iPhone/iPad: 1) Nhấn nút Chia sẻ (Share ⬆️) ở thanh trình duyệt Safari · 2) Chọn 'Thêm vào MH chính' (Add to Home Screen) · 3) Nhấn 'Thêm' để mở full màn hình như App thật!";

export function InstallAppControl({
  className = '',
}: InstallAppControlProps): React.ReactElement | null {
  const {
    canInstall,
    installMode,
    isStandalone,
    isIosGuideOpen,
    isPrompting,
    triggerInstall,
    closeIosGuide,
  } = usePwaInstall();

  useEffect(() => {
    if (!isIosGuideOpen || typeof window === 'undefined') return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeIosGuide();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isIosGuideOpen, closeIosGuide]);

  if (isStandalone || !canInstall) {
    return null;
  }

  return (
    <div className={`relative inline-flex items-center ${className}`.trim()}>
      <button
        type="button"
        data-testid="pwa-install-btn"
        disabled={isPrompting}
        aria-haspopup={installMode === 'ios-guide' ? 'dialog' : undefined}
        aria-expanded={installMode === 'ios-guide' ? isIosGuideOpen : undefined}
        onClick={() => {
          void triggerInstall();
        }}
        title="Cài Nghe Nhạc Chung ra màn hình chính như ứng dụng độc lập"
        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-100 shadow-sm shadow-indigo-950/50 transition hover:border-indigo-300/60 hover:bg-indigo-500/25 active:scale-[0.98] disabled:cursor-wait disabled:opacity-60"
      >
        <span aria-hidden="true">📲</span>
        <span>Cài App</span>
      </button>

      {isIosGuideOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 p-4 backdrop-blur-xs sm:items-center"
          onClick={closeIosGuide}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Hướng dẫn cài đặt ứng dụng trên iPhone/iPad"
            data-testid="ios-install-guide"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-indigo-400/30 bg-slate-900 p-5 text-slate-100 shadow-2xl shadow-indigo-950/70"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-400/30 bg-indigo-500/20 text-indigo-300">
                  <Smartphone className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Cài đặt ứng dụng Nghe Nhạc Chung
                  </h3>
                  <p className="text-xs text-indigo-300/90">
                    Mở độc lập toàn màn hình trên iOS / iPadOS
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng hướng dẫn"
                onClick={closeIosGuide}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 text-xs leading-relaxed text-slate-200">
              {IOS_INSTALL_GUIDE_TEXT}
            </p>

            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] text-slate-300">
              <div className="flex flex-col items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-900/50 p-2.5 text-center">
                <Share className="h-4 w-4 text-indigo-400" aria-hidden="true" />
                <span>1. Chia sẻ (Share ⬆️)</span>
              </div>
              <div className="flex flex-col items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-900/50 p-2.5 text-center">
                <PlusSquare className="h-4 w-4 text-amber-400" aria-hidden="true" />
                <span>2. Thêm vào MH chính</span>
              </div>
              <div className="flex flex-col items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-900/50 p-2.5 text-center">
                <Smartphone className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <span>3. Nhấn Thêm</span>
              </div>
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                data-testid="ios-install-guide-close"
                onClick={closeIosGuide}
                className="rounded-xl bg-indigo-500 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-950/60 transition hover:bg-indigo-400 active:scale-[0.98]"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
