import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n/index.js';

const STORAGE_KEY = 'nnc_room_split';
const DEFAULT_SHARE = 62;
const MIN_SHARE = 30;
const MAX_SHARE = 80;
/** Narrowest useful columns in px; the same numbers as the grid template in App.tsx. */
const MIN_PLAYER = 480;
const MIN_COMMS = 344;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function readShare(): number {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    return saved > 0 ? clamp(saved, MIN_SHARE, MAX_SHARE) : DEFAULT_SHARE;
  } catch {
    return DEFAULT_SHARE;
  }
}

/** Drag handle between the player and the voice/chat column (desktop). The share is kept on this device. */
export function RoomSplitter() {
  const ref = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(readShare);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    ref.current?.parentElement?.style.setProperty('--nnc-split', `${share}%`);
    // The YouTube frame floats over its placeholder, so tell it that the placeholder moved.
    window.dispatchEvent(new Event('resize'));
    try {
      if (share === DEFAULT_SHARE) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, share.toFixed(1));
    } catch {
      // private mode: keep the size for this visit only
    }
  }, [share]);

  // Embedded players would swallow the pointer half way through a drag.
  useLayoutEffect(() => {
    if (!dragging) return;
    document.body.dataset.splitting = '';
    return () => { delete document.body.dataset.splitting; };
  }, [dragging]);

  const columns = () => {
    const row = ref.current?.parentElement;
    const left = row?.firstElementChild?.getBoundingClientRect().left ?? 0;
    return { left, width: (row?.lastElementChild?.getBoundingClientRect().right ?? 0) - left };
  };
  const resize = (next: number) => {
    const { width } = columns();
    if (width <= 0) return;
    // Stop where the columns stop, so the handle never lags behind the pointer on the way back.
    setShare(clamp(next, Math.max(MIN_SHARE, (MIN_PLAYER / width) * 100),
      Math.min(MAX_SHARE, 100 - (MIN_COMMS / width) * 100)));
  };
  const stop = () => setDragging(false);

  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('Kéo để co giãn khung phát nhạc và khung Voice Chat')}
      aria-valuemin={MIN_SHARE}
      aria-valuemax={MAX_SHARE}
      aria-valuenow={Math.round(share)}
      title={t('Kéo để co giãn hai khung, nhấp đúp để về mặc định')}
      data-testid="room-splitter"
      className="nnc-room-split hidden lg:grid"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const { left, width } = columns();
        resize(((e.clientX - left) / width) * 100);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => setShare(DEFAULT_SHARE)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') resize(share - 2);
        else if (e.key === 'ArrowRight') resize(share + 2);
        else if (e.key === 'Enter') setShare(DEFAULT_SHARE);
        else return;
        e.preventDefault();
      }}
    />
  );
}
