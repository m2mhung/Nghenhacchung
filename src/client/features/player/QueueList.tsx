import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripVertical, Play, Trash2 } from 'lucide-react';
import type { TrackItem } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
import { formatChosenByBadge, formatDurationMmSs, getSourceBadgeLabel } from './syncMath.js';

interface QueueListProps {
  queue: TrackItem[];
  canControl: boolean;
  /** Sits inside a box of the caller, so it draws none of its own. */
  bare?: boolean;
  onPlay: (trackId: string) => void;
  onRemove: (trackId: string) => void;
  /** Resolves to false when the room did not accept the new place. */
  onMove: (trackId: string, toIndex: number) => Promise<boolean>;
}

interface Drag {
  id: string;
  from: number;
  to: number;
  offsetPx: number;
}

interface Row {
  top: number;
  height: number;
}

const START_PX = 5;
const EDGE_PX = 56;

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let el = element.parentElement; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return document.scrollingElement as HTMLElement | null;
}

export function QueueList({ queue, canControl, bare = false, onPlay, onRemove, onMove }: QueueListProps): React.ReactElement {
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The new order is shown at once; the room's own list replaces it when it arrives. */
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const stopDragRef = useRef<(() => void) | null>(null);
  const focusAfterMove = useRef<string | null>(null);

  useEffect(() => { setPendingOrder(null); }, [queue]);
  useEffect(() => () => stopDragRef.current?.(), []);

  const items = pendingOrder
    ? [...queue].sort((a, b) => pendingOrder.indexOf(a.id) - pendingOrder.indexOf(b.id))
    : queue;
  const canMove = canControl && items.length > 1;
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Moving a row in the DOM drops its focus: give it back, so the arrow keys can go on.
  useLayoutEffect(() => {
    if (!focusAfterMove.current) return;
    listRef.current?.querySelector<HTMLElement>(`[data-testid="queue-drag-${focusAfterMove.current}"]`)?.focus();
    focusAfterMove.current = null;
  });

  const move = (from: number, to: number) => {
    const current = itemsRef.current;
    if (from === to || !current[from] || to < 0 || to >= current.length) return;
    const item = current[from];
    setPendingOrder(moveItem(current, from, to).map((track) => track.id));
    setAnnouncement(`${item.title}: ${to + 1}/${current.length}`);
    void onMove(item.id, to).then((ok) => { if (!ok) setPendingOrder(null); });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, index: number) => {
    const target = e.target as HTMLElement;
    const onHandle = Boolean(target.closest('[data-queue-handle]'));
    // A finger anywhere else on the row scrolls the page.
    if (!canMove || e.button !== 0 || stopDragRef.current || (!onHandle && (e.pointerType !== 'mouse' || target.closest('button')))) return;
    const list = listRef.current;
    if (!list) return;
    const scroller = scrollParent(list);
    const rows: Row[] = Array.from(list.querySelectorAll<HTMLElement>('[data-queue-row]'), (row) => {
      const { top, height } = row.getBoundingClientRect();
      return { top, height };
    });
    const own = rows[index];
    const startScroll = scroller?.scrollTop ?? 0;
    const startY = e.clientY;
    const pointerId = e.pointerId;
    const id = itemsRef.current[index].id;
    let clientY = startY;
    let started = false;
    let to = index;
    let frame = 0;

    const update = () => {
      const travelled = clientY - startY + (scroller?.scrollTop ?? 0) - startScroll;
      const last = rows[rows.length - 1];
      const offsetPx = Math.max(rows[0].top - own.top, Math.min(last.top + last.height - own.top - own.height, travelled));
      const middle = own.top + own.height / 2 + offsetPx;
      to = rows.reduce((best, row, i) => {
        const distance = Math.abs(row.top + row.height / 2 - middle);
        return distance < Math.abs(rows[best].top + rows[best].height / 2 - middle) ? i : best;
      }, index);
      setDrag({ id, from: index, to, offsetPx });
    };
    const autoScroll = () => {
      if (scroller) {
        const box = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
        const edge = Math.min(EDGE_PX, (box.bottom - box.top) / 5);
        const speed = clientY < box.top + edge ? -10 : clientY > box.bottom - edge ? 10 : 0;
        const before = scroller.scrollTop;
        if (speed) scroller.scrollTop += speed;
        if (scroller.scrollTop !== before) update();
      }
      frame = requestAnimationFrame(autoScroll);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      clientY = event.clientY;
      if (!started) {
        if (Math.abs(clientY - startY) < START_PX) return;
        started = true;
        frame = requestAnimationFrame(autoScroll);
      }
      event.preventDefault();
      update();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', onKeyDown, true);
      stopDragRef.current = null;
      setDrag(null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      stop();
      // Somebody may have changed the queue meanwhile: the place is only valid for the list we measured.
      if (started && itemsRef.current[index]?.id === id && itemsRef.current.length === rows.length) move(index, to);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      stop();
    };
    stopDragRef.current = stop;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', onKeyDown, true);
  };

  const shiftOf = (index: number): string | undefined => {
    if (!drag) return undefined;
    if (index === drag.from) return `translateY(${drag.offsetPx}px)`;
    // Rows between the old and the new place step aside by the height of the dragged one (plus the gap).
    if (index > drag.from && index <= drag.to) return 'translateY(calc(-1 * var(--nnc-queue-step)))';
    if (index < drag.from && index >= drag.to) return 'translateY(var(--nnc-queue-step))';
    return undefined;
  };
  const draggedHeight = drag
    ? listRef.current?.querySelectorAll<HTMLElement>('[data-queue-row]')[drag.from]?.offsetHeight ?? 0
    : 0;

  return (
    <div
      ref={listRef}
      data-testid="track-queue-list"
      style={{ '--nnc-queue-step': `${draggedHeight + 6}px` } as React.CSSProperties}
      className={`@container flex shrink-0 flex-col gap-1.5 ${
        bare ? '' : 'rounded-2xl border border-slate-800/80 bg-slate-950/50 p-2'
      }`}
    >
      {items.map((item, idx) => {
        const dragged = drag?.id === item.id;
        return (
          <div
            key={item.id}
            data-queue-row
            data-testid={`queue-item-${item.id}`}
            data-dragging={dragged || undefined}
            onPointerDown={(e) => handlePointerDown(e, idx)}
            style={{ transform: shiftOf(idx) }}
            className={`flex shrink-0 items-center justify-between gap-2 rounded-xl border px-2 py-1.5 @max-[360px]:gap-1.5 @max-[360px]:px-1.5 @min-[640px]:gap-3 @min-[640px]:px-3 ${
              dragged
                ? 'relative z-10 cursor-grabbing border-indigo-400 bg-slate-800 shadow-xl shadow-black/40'
                : `border-slate-800/80 bg-slate-900/80 hover:border-slate-700 ${drag ? 'transition-transform duration-150 motion-reduce:transition-none' : ''}`
            } ${canMove ? 'select-none' : ''} ${canMove && !dragged ? 'sm:cursor-grab' : ''}`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 @max-[360px]:gap-1 @min-[640px]:gap-3">
              {canMove ? (
                <button
                  type="button"
                  data-queue-handle
                  data-testid={`queue-drag-${item.id}`}
                  aria-label={`${t('Kéo để đổi thứ tự (hoặc dùng phím mũi tên lên, xuống)')}: ${item.title}`}
                  title={t('Kéo để đổi thứ tự (hoặc dùng phím mũi tên lên, xuống)')}
                  onKeyDown={(e) => {
                    const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
                    if (!step) return;
                    e.preventDefault();
                    focusAfterMove.current = item.id;
                    move(idx, idx + step);
                  }}
                  className="-my-1 -ml-1 inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-grab touch-none items-center justify-center gap-0.5 rounded-lg font-mono text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100 active:cursor-grabbing sm:min-h-[36px] sm:@max-[360px]:min-w-[30px]"
                >
                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                  {(drag ? moveItem(items, drag.from, drag.to).indexOf(item) : idx) + 1}
                </button>
              ) : (
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-800 font-mono text-xs text-slate-400">
                  {idx + 1}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-100 @max-[440px]:line-clamp-2 @max-[440px]:whitespace-normal" title={item.title}>
                  {item.title}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                  <span className="rounded border border-slate-700/80 bg-slate-950/70 px-1.5 py-0.2 text-[10px] font-medium text-indigo-300">
                    {getSourceBadgeLabel(item.sourceType)}
                  </span>
                  {item.artist && <span className="max-w-full truncate @max-[440px]:hidden">{item.artist}</span>}
                  <span
                    data-testid={`queue-added-by-${item.id}`}
                    className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.2 text-[10px] font-medium text-amber-200"
                  >
                    {t(formatChosenByBadge(item.addedBy))}
                  </span>
                  {typeof item.durationSec === 'number' && item.durationSec > 0 && (
                    <span className="@max-[360px]:hidden">· {formatDurationMmSs(item.durationSec)}</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 @max-[360px]:gap-1">
              <button
                type="button"
                disabled={!canControl}
                data-testid={`queue-play-${item.id}`}
                onClick={() => onPlay(item.id)}
                title={t('Phát bài này')}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1 rounded-lg bg-indigo-600/20 px-2 @min-[640px]:px-3 py-1.5 text-xs font-medium text-indigo-200 ring-1 ring-indigo-500/30 transition hover:bg-indigo-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px] sm:min-w-[36px]"
              >
                <Play className="h-3.5 w-3.5 fill-current sm:h-3 sm:w-3" /><span className="@max-[640px]:sr-only">{t('Phát bài này')}</span></button>
              <button
                type="button"
                disabled={!canControl}
                data-testid={`queue-remove-${item.id}`}
                onClick={() => onRemove(item.id)}
                title={t('Xoá')}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-2 @min-[640px]:px-3 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[36px] sm:min-w-[36px]"
              >
                <Trash2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" /><span className="@max-[640px]:sr-only">{t('Xoá')}</span></button>
            </div>
          </div>
        );
      })}
      <span className="sr-only" role="status">{announcement}</span>
    </div>
  );
}
