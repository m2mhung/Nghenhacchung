import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, Moon, Music2, Plus, Trash2, X } from 'lucide-react';
import type { TrackItem } from '../../../shared/types.js';
import {
  formatSleepCountdownMmSs,
  MAX_CUSTOM_SLEEP_MINUTES,
  MIN_CUSTOM_SLEEP_MINUTES,
  SLEEP_FADE_DURATION_SEC,
  SLEEP_PRESET_MINUTES,
  useSleepTimer,
} from './SleepTimerContext.js';

import { t } from '../../i18n/index.js';
export interface SleepTimerControlProps {
  currentTrack?: TrackItem | null;
  className?: string;
  compact?: boolean;
}

interface DesktopPopoverCoords {
  top: number;
  left: number;
}

const DESKTOP_BREAKPOINT_PX = 640;
const POPOVER_DESKTOP_WIDTH_PX = 320;
const VIEWPORT_MARGIN_PX = 12;

export function SleepTimerControl({
  currentTrack = null,
  className = '',
  compact = false,
}: SleepTimerControlProps): React.ReactElement {
  const {
    mode,
    isActive,
    remainingSec,
    sleepFadeFactor,
    startSleepTimerMinutes,
    startEndOfTrack,
    addFiveMinutes,
    cancelSleepTimer,
  } = useSleepTimer();

  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [customMinutes, setCustomMinutes] = useState<string>('20');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [desktopPos, setDesktopPos] = useState<DesktopPopoverCoords | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const computePopoverCoords = useCallback((): DesktopPopoverCoords | null => {
    if (typeof window === 'undefined') return null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw < DESKTOP_BREAKPOINT_PX) {
      return null;
    }

    const anchorEl = triggerBtnRef.current ?? containerRef.current;
    const btnRect = anchorEl?.getBoundingClientRect();
    const panelEl = popoverRef.current;
    const panelWidth = panelEl?.offsetWidth || POPOVER_DESKTOP_WIDTH_PX;
    const panelHeight = panelEl?.offsetHeight || 380;

    const rawLeft = btnRect ? btnRect.right - panelWidth : VIEWPORT_MARGIN_PX;
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, vw - panelWidth - VIEWPORT_MARGIN_PX);
    const left = Math.round(Math.min(Math.max(VIEWPORT_MARGIN_PX, rawLeft), maxLeft));

    const rawTop = btnRect ? btnRect.bottom + 8 : VIEWPORT_MARGIN_PX;
    const maxTop = Math.max(VIEWPORT_MARGIN_PX, vh - panelHeight - VIEWPORT_MARGIN_PX);
    const top = Math.round(Math.max(VIEWPORT_MARGIN_PX, Math.min(rawTop, maxTop)));

    return { top, left };
  }, []);

  useLayoutEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    const updatePosition = () => {
      setDesktopPos(computePopoverCoords());
    };

    updatePosition();

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, { passive: true, capture: true });
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [computePopoverCoords, isOpen, isActive, mode, validationError]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [isOpen]);

  const handlePresetClick = (minutes: number) => {
    setValidationError(null);
    startSleepTimerMinutes(minutes);
  };

  const handleEndOfTrackClick = () => {
    setValidationError(null);
    startEndOfTrack(currentTrack?.id ?? null);
  };

  const handleCustomSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = customMinutes.trim().replace(',', '.');
    const parsed = Number(trimmed);
    if (
      !trimmed ||
      !Number.isFinite(parsed) ||
      parsed < MIN_CUSTOM_SLEEP_MINUTES ||
      parsed > MAX_CUSTOM_SLEEP_MINUTES
    ) {
      setValidationError(
        `Vui lòng nhập số phút hợp lệ (${MIN_CUSTOM_SLEEP_MINUTES} – ${MAX_CUSTOM_SLEEP_MINUTES} phút).`
      );
      return;
    }

    setValidationError(null);
    startSleepTimerMinutes(parsed);
  };

  const isFadingOut =
    mode === 'countdown' && remainingSec > 0 && remainingSec <= SLEEP_FADE_DURATION_SEC;

  const popoverPortal =
    isOpen && typeof document !== 'undefined'
      ? createPortal(
          <>
            {desktopPos === null && (
              <div
                data-testid="sleep-timer-backdrop"
                aria-hidden="true"
                onClick={() => setIsOpen(false)}
                className="fixed inset-0 z-40 bg-black/50 sm:hidden"
              />
            )}
            <div
              ref={popoverRef}
              role="dialog"
              aria-modal="true"
              aria-label={t('Hẹn giờ tắt chương trình')}
              data-testid="sleep-timer-popover"
              style={
                desktopPos !== null
                  ? { top: `${desktopPos.top}px`, left: `${desktopPos.left}px` }
                  : undefined
              }
              className={
                desktopPos !== null
                  ? 'fixed z-50 w-80 max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-indigo-500/35 bg-[#0b0f1d]/98 p-4 text-slate-100 shadow-2xl shadow-black/80 backdrop-blur-xl'
                  : 'fixed inset-x-3 bottom-4 z-50 max-h-[82dvh] overflow-y-auto rounded-2xl border border-indigo-500/35 bg-[#0b0f1d]/98 p-4 text-slate-100 shadow-2xl shadow-black/80 backdrop-blur-xl'
              }
            >
              {/* Popover Header */}
              <div className="mb-3 flex items-start justify-between gap-2 border-b border-slate-800/90 pb-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-indigo-400/30 bg-indigo-500/15 text-indigo-300">
                    <Moon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="text-xs font-bold text-white sm:text-sm">{t('🌙 Hẹn giờ tắt chương trình')}</h3>
                    <p className="text-[11px] text-slate-400">{t('Chỉ tắt trên máy bạn · Không làm dừng nhạc phòng')}</p>
                  </div>
                </div>

                <button
                  type="button"
                  aria-label={t('Đóng bảng hẹn giờ')}
                  onClick={() => setIsOpen(false)}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Active Countdown / End-of-Track Banner + +5m & Cancel Actions */}
              {isActive && (
                <div className="mb-3.5 space-y-2.5 rounded-xl border border-indigo-400/35 bg-gradient-to-br from-indigo-500/15 via-slate-900/90 to-violet-500/15 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-200">
                      <Clock className="h-3.5 w-3.5 text-indigo-300" aria-hidden="true" />
                      <span>
                        {mode === 'end-of-track' ? t('Tắt khi hết bài hiện tại') : t('Tự động tắt sau')}
                      </span>
                    </span>
                    <span className="rounded-lg border border-indigo-400/30 bg-slate-950/80 px-2 py-0.5 font-mono text-xs font-bold text-amber-200">
                      {mode === 'end-of-track' ? t('Hết bài') : formatSleepCountdownMmSs(remainingSec)}
                    </span>
                  </div>

                  {isFadingOut && (
                    <div className="space-y-1">
                      <p className="text-[11px] text-indigo-200/90">{t('Đang giảm dần âm lượng êm ái (')}{Math.round(sleepFadeFactor * 100)}%)...
                      </p>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-150"
                          style={{ width: `${Math.round(sleepFadeFactor * 100)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      data-testid="sleep-add-5m-btn"
                      onClick={() => {
                        setValidationError(null);
                        addFiveMinutes();
                      }}
                      className="inline-flex min-h-[38px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1 rounded-xl border border-indigo-400/35 bg-indigo-500/20 px-3 py-1.5 text-xs font-semibold text-indigo-100 transition hover:bg-indigo-500/35"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('+5 phút')}</span>
                    </button>

                    <button
                      type="button"
                      data-testid="sleep-cancel-btn"
                      onClick={() => {
                        setValidationError(null);
                        cancelSleepTimer();
                      }}
                      className="inline-flex min-h-[38px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1 rounded-xl border border-rose-500/35 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t('Huỷ hẹn giờ')}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Quick Duration Presets */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{t('Chọn nhanh thời gian')}</p>
                <div className="grid grid-cols-5 gap-1.5">
                  {SLEEP_PRESET_MINUTES.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      data-testid={`sleep-preset-${mins}`}
                      onClick={() => handlePresetClick(mins)}
                      className="min-h-[40px] cursor-pointer touch-manipulation rounded-xl border border-slate-700/85 bg-slate-900/90 px-2 py-2 text-xs font-semibold text-slate-200 transition hover:border-indigo-400/60 hover:bg-indigo-500/20 hover:text-white active:scale-[0.98]"
                    >
                      {mins}p
                    </button>
                  ))}
                </div>
              </div>

              {/* End-of-Track Mode */}
              <div className="mt-2.5">
                <button
                  type="button"
                  data-testid="sleep-end-of-track-btn"
                  onClick={handleEndOfTrackClick}
                  className={`flex min-h-[42px] w-full cursor-pointer touch-manipulation items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                    mode === 'end-of-track'
                      ? 'border-violet-400/60 bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/30'
                      : 'border-slate-700/85 bg-slate-900/85 text-slate-200 hover:border-violet-400/50 hover:bg-violet-500/15 hover:text-white'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <Music2 className="h-3.5 w-3.5 shrink-0 text-violet-300" aria-hidden="true" />
                    <span className="truncate">{t('Hết bài đang phát')}</span>
                  </span>
                  <span className="max-w-[9rem] truncate text-[11px] font-normal text-slate-400">
                    {currentTrack ? currentTrack.title : t('Bài kế tiếp')}
                  </span>
                </button>
              </div>

              {/* Custom Minutes Input */}
              <form onSubmit={handleCustomSubmit} noValidate className="mt-3 space-y-1.5">
                <label
                  htmlFor="sleep-custom-minutes-input"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400"
                >{t('Tuỳ chỉnh số phút (tối đa')}{' '}{MAX_CUSTOM_SLEEP_MINUTES}{' '}{t('phút)')}</label>
                <div className="flex items-center gap-2">
                  <input
                    id="sleep-custom-minutes-input"
                    data-testid="sleep-custom-minutes-input"
                    type="number"
                    step="any"
                    min={MIN_CUSTOM_SLEEP_MINUTES}
                    max={MAX_CUSTOM_SLEEP_MINUTES}
                    inputMode="decimal"
                    value={customMinutes}
                    onChange={(e) => {
                      setCustomMinutes(e.target.value);
                      if (validationError) {
                        setValidationError(null);
                      }
                    }}
                    placeholder="VD: 20"
                    aria-label={t('Số phút hẹn giờ tắt')}
                    className="min-h-[42px] min-w-0 flex-1 rounded-xl border border-slate-700/85 bg-slate-950/90 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <button
                    type="submit"
                    data-testid="sleep-custom-start-btn"
                    className="inline-flex min-h-[42px] shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-indigo-950/50 transition hover:from-indigo-400 hover:to-violet-500"
                  >{t('Bắt đầu')}</button>
                </div>
                {validationError && (
                  <p role="alert" className="text-[11px] text-rose-300">
                    {t(validationError)}
                  </p>
                )}
              </form>
            </div>
          </>,
          document.body
        )
      : null;

  return (
    <div ref={containerRef} className={`relative inline-flex items-center ${className}`.trim()}>
      <button
        ref={triggerBtnRef}
        type="button"
        data-testid="sleep-timer-btn"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => {
          setValidationError(null);
          setIsOpen((prev) => {
            const next = !prev;
            if (next) {
              setDesktopPos(computePopoverCoords());
            }
            return next;
          });
        }}
        title={t('Hẹn giờ tự động tắt chương trình trên thiết bị của bạn (không làm dừng nhạc của bạn bè trong phòng)')}
        className={`inline-flex cursor-pointer touch-manipulation items-center border transition ${
          compact
            ? 'gap-1 rounded-full px-2.5 py-1 text-[11px] leading-tight font-semibold'
            : 'min-h-[44px] gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium sm:min-h-[36px]'
        } ${
          isActive
            ? 'border-indigo-400/60 bg-gradient-to-r from-indigo-500/25 via-violet-500/25 to-indigo-500/25 font-semibold text-indigo-100 shadow-sm shadow-indigo-500/25 ring-1 ring-indigo-400/30 hover:border-indigo-300/75 hover:from-indigo-500/35 hover:to-violet-500/35'
            : 'border-slate-800 bg-slate-900/90 text-slate-300 hover:border-indigo-500/40 hover:text-white'
        }`}
      >
        {isActive ? (
          <span
            data-testid="sleep-timer-countdown"
            className="inline-flex items-center font-mono font-semibold text-indigo-100"
          >
            {t(`🌙 ${mode === 'end-of-track' ? 'Hết bài' : formatSleepCountdownMmSs(remainingSec)}`)}
          </span>
        ) : (
          <span>{t('🌙 Hẹn giờ tắt')}</span>
        )}
      </button>

      {popoverPortal}
    </div>
  );
}

export default SleepTimerControl;
