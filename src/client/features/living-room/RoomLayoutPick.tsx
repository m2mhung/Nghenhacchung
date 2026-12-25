import React from 'react';
import { t } from '../../i18n/index.js';
import { setRoomLayout, useRoomLayout, type RoomLayout } from './layoutStore.js';

function ClassicSketch() {
  return (
    <svg viewBox="0 0 64 36" aria-hidden="true">
      <rect width="64" height="36" rx="4" fill="#0f172a" />
      <rect x="4" y="4" width="34" height="18" rx="2" fill="#6366f1" />
      <rect x="4" y="25" width="34" height="3" rx="1.5" fill="#64748b" />
      <rect x="4" y="30" width="22" height="3" rx="1.5" fill="#475569" />
      <rect x="42" y="4" width="18" height="29" rx="2" fill="#334155" />
    </svg>
  );
}

function LivingSketch() {
  return (
    <svg viewBox="0 0 64 36" aria-hidden="true">
      <rect width="64" height="36" rx="4" fill="#1d4a48" />
      <rect x="21" y="3" width="22" height="12" rx="1.5" fill="#e6f1ea" stroke="#12312f" strokeWidth="2" />
      <rect x="6" y="22" width="52" height="11" rx="5" fill="#b9532f" />
      {[['#ffd27a', 17], ['#9bd0e6', 32], ['#b8d98a', 47]].map(([fill, x]) => (
        <g key={x} fill={String(fill)}>
          <path d={`M${Number(x) - 5} 31v-4a5 5 0 0 1 10 0v4z`} />
          <circle cx={x} cy="20" r="3.6" fill="#f0c6a4" />
        </g>
      ))}
      <rect x="5" y="30" width="54" height="4" rx="2" fill="#d9693f" />
    </svg>
  );
}

const LAYOUTS: { id: RoomLayout; name: string; Sketch: () => React.ReactElement }[] = [
  { id: 'classic', name: 'Mặc định', Sketch: ClassicSketch },
  { id: 'living', name: 'Phòng khách', Sketch: LivingSketch },
];

/** How rooms are laid out on this device. Everybody chooses for themselves. */
export function RoomLayoutPick({ idPrefix, className = '' }: { idPrefix: string; className?: string }): React.ReactElement {
  const layout = useRoomLayout();
  return (
    <div role="radiogroup" aria-label={t('Kiểu phòng')} className={`grid grid-cols-2 gap-1.5 ${className}`.trim()}>
      {LAYOUTS.map(({ id, name, Sketch }) => {
        const selected = id === layout;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-testid={`${idPrefix}-${id}`}
            onClick={() => setRoomLayout(id)}
            className={`flex min-h-[48px] cursor-pointer touch-manipulation items-center gap-2 rounded-xl border p-1.5 text-left text-xs font-semibold transition ${
              selected
                ? 'border-indigo-500/70 bg-indigo-500/10 text-slate-100'
                : 'border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-800/60'
            }`}
          >
            <span className="block w-14 shrink-0"><Sketch /></span>
            <span className="min-w-0">{t(name)}</span>
          </button>
        );
      })}
    </div>
  );
}
