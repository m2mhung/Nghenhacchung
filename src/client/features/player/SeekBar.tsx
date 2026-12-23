import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n/index.js';
import { formatDurationMmSs } from './syncMath.js';

interface SeekBarProps {
  positionSec: number;
  durationSec: number;
  maxSec: number;
  disabled: boolean;
  onSeek: (positionSec: number) => void;
}

const KEY_STEP_SEC = 5;
const KEY_COMMIT_MS = 350;

/**
 * Every seek moves the song of the whole room, so dragging only shows the new time:
 * the room seeks once, when the thumb is let go.
 */
export function SeekBar({ positionSec, durationSec, maxSec, disabled, onSeek }: SeekBarProps): React.ReactElement {
  const [scrubSec, setScrubSec] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrubRef = useRef<number | null>(null);
  const keyTimer = useRef<number | null>(null);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  const preview = useCallback((next: number | null) => {
    scrubRef.current = next;
    setScrubSec(next);
  }, []);

  const commit = useCallback(() => {
    if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    keyTimer.current = null;
    const target = scrubRef.current;
    preview(null);
    if (target !== null) onSeekRef.current(target);
  }, [preview]);

  // React's onChange is the native "input" event (every move); the native "change" fires on release.
  useEffect(() => {
    const input = inputRef.current;
    const onRelease = () => {
      const target = Number(input?.value);
      if (Number.isFinite(target)) scrubRef.current = target;
      commit();
    };
    input?.addEventListener('change', onRelease);
    return () => {
      input?.removeEventListener('change', onRelease);
      if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    };
  }, [commit]);

  const shownSec = scrubSec ?? positionSec;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowRight: KEY_STEP_SEC, ArrowUp: KEY_STEP_SEC, ArrowLeft: -KEY_STEP_SEC, ArrowDown: -KEY_STEP_SEC }[e.key];
    if (step === undefined || disabled) return;
    e.preventDefault();
    preview(Math.max(0, Math.min(maxSec, shownSec + step)));
    if (keyTimer.current !== null) window.clearTimeout(keyTimer.current);
    keyTimer.current = window.setTimeout(commit, KEY_COMMIT_MS);
  };

  return (
    <div className="flex items-center gap-3">
      <input
        ref={inputRef}
        type="range"
        data-testid="seek-slider"
        aria-label={t('Thanh tua thời gian bài hát')}
        aria-valuetext={formatDurationMmSs(shownSec)}
        min={0}
        max={maxSec}
        step={0.1}
        value={shownSec}
        disabled={disabled}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (e.nativeEvent.type !== 'change' && Number.isFinite(next)) preview(next);
        }}
        onKeyDown={handleKeyDown}
        onPointerCancel={() => preview(null)}
        className="nnc-touch-range h-2 flex-1 cursor-pointer touch-manipulation accent-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
      />
      <span
        data-testid="playback-time"
        className={`shrink-0 font-mono text-xs tabular-nums ${scrubSec === null ? 'text-slate-300' : 'text-sky-300'}`}
      >
        {formatDurationMmSs(shownSec)} / {formatDurationMmSs(durationSec)}
      </span>
    </div>
  );
}
