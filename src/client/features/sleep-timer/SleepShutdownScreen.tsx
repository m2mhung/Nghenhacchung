import React from 'react';
import { BatteryCharging, MicOff, Moon, RotateCcw, Sparkles, VolumeX } from 'lucide-react';
import { unlockPlatformAudio } from '../../lib/platformAudio.js';

import { t, useT } from '../../i18n/index.js';
export interface SleepShutdownScreenProps {
  onWakeUp: () => void;
}

export function SleepShutdownScreen({ onWakeUp }: SleepShutdownScreenProps): React.ReactElement {
  useT();
  const handleWakeClick = () => {
    void unlockPlatformAudio();
    onWakeUp();
  };

  return (
    <main
      data-testid="sleep-shutdown-screen"
      aria-label={t('Màn hình nghỉ sau khi hẹn giờ tắt chương trình')}
      className="relative flex min-h-screen min-h-[100dvh] flex-col items-center justify-center overflow-hidden bg-[#05060b] px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] text-slate-200 select-none"
    >
      {/* Ultra-soft night sky ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 h-[26rem] w-[26rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-950/35 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 right-1/4 h-64 w-64 rounded-full bg-violet-950/25 blur-3xl"
      />

      <div className="relative z-10 flex w-full max-w-[30rem] flex-col items-center rounded-3xl border border-slate-800/70 bg-[#080a14]/90 p-7 text-center shadow-2xl shadow-black/80 backdrop-blur-md sm:p-9">
        {/* Serene Crescent Moon Emblem */}
        <div className="relative mb-6 flex h-20 w-20 items-center justify-center rounded-full border border-indigo-400/25 bg-gradient-to-b from-indigo-500/15 via-violet-500/10 to-slate-950 shadow-inner shadow-indigo-500/15">
          <Moon className="h-9 w-9 text-indigo-300" aria-hidden="true" />
          <Sparkles
            className="absolute top-3.5 right-3.5 h-3.5 w-3.5 text-amber-200/75"
            aria-hidden="true"
          />
        </div>

        <h1 className="text-balance text-lg font-bold tracking-tight text-slate-100 sm:text-xl">{t('🌙 Đã tự động tắt chương trình theo hẹn giờ')}</h1>

        <p className="mt-3 text-xs leading-relaxed text-slate-400 sm:text-sm">{t('Âm thanh, micro và kết nối phòng nghe đã được ngắt hoàn toàn trên thiết bị của bạn để tiết kiệm pin. Bạn bè còn thức trong phòng vẫn tiếp tục nghe nhạc bình thường.')}</p>

        {/* Battery & Privacy Assurance Pills */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800/90 bg-slate-950/80 px-3 py-1">
            <VolumeX className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
            <span>{t('Đã tắt 100% âm thanh')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800/90 bg-slate-950/80 px-3 py-1">
            <MicOff className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
            <span>{t('Đã ngắt micro & phòng')}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-800/90 bg-slate-950/80 px-3 py-1">
            <BatteryCharging className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>{t('Tiết kiệm pin ban đêm')}</span>
          </span>
        </div>

        <button
          type="button"
          data-testid="wake-from-sleep-btn"
          onClick={handleWakeClick}
          className="mt-7 inline-flex min-h-[48px] w-full cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/70 transition hover:from-indigo-500 hover:via-violet-500 hover:to-indigo-500 active:scale-[0.99]"
        >
          <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('Mở lại chương trình')}</span>
        </button>

        <p className="mt-4 text-[11px] text-slate-500">{t('Chúc bạn ngủ ngon · Nghe Nhạc Chung')}</p>
      </div>
    </main>
  );
}

export default SleepShutdownScreen;
