import React, { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { getThemePreset, type ThemeModePreference } from './themes';
import { ThemeGroupTabs, groupOfTheme, presetsInGroup, type ThemeGroup } from './ThemeGroupTabs';
import { useTheme } from './useTheme';
import { RoomLayoutPick } from '../living-room/RoomLayoutPick.js';

import { t } from '../../i18n/index.js';
const MODE_OPTIONS: { value: ThemeModePreference; label: string; Icon: typeof Sun }[] = [
  { value: 'dark', label: 'Tối', Icon: Moon },
  { value: 'light', label: 'Sáng', Icon: Sun },
  { value: 'system', label: 'Theo máy', Icon: Monitor },
];

/**
 * Inline, always-visible theme chooser for the entry screen: one tap per preset,
 * plus a compact dark / light / system switch. Saves to this device.
 */
export function ThemeQuickPick({ className = '' }: { className?: string }) {
  const { themeId, modePreference, setThemeId, setModePreference } = useTheme();
  const active = getThemePreset(themeId);
  const [group, setGroup] = useState<ThemeGroup>(() => groupOfTheme(themeId));
  useEffect(() => {
    setGroup(groupOfTheme(themeId));
  }, [themeId]);

  return (
    <section
      data-testid="theme-quick-pick"
      aria-label={t('Chọn giao diện')}
      className={`rounded-2xl border border-slate-800/90 bg-slate-950/50 p-3 ${className}`.trim()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">{t('Giao diện')}</span>
        <div
          role="radiogroup"
          aria-label={t('Chế độ sáng tối')}
          className="inline-flex rounded-lg border border-slate-800 bg-slate-900/80 p-0.5"
        >
          {MODE_OPTIONS.map(({ value, label, Icon }) => {
            const selected = modePreference === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={t(label)}
                title={t(label)}
                data-testid={`quick-mode-${value}`}
                onClick={() => setModePreference(value)}
                className={`inline-flex h-8 w-9 cursor-pointer touch-manipulation items-center justify-center rounded-md transition ${
                  selected
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>
      </div>

      <ThemeGroupTabs idPrefix="quick-group" value={group} onChange={setGroup} />

      <ul
        role="radiogroup"
        aria-label={t('Bộ màu')}
        className="-mx-1 flex snap-x gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]"
      >
        {presetsInGroup(group).map((preset) => {
          const selected = preset.id === themeId;
          return (
            <li key={preset.id} className="snap-start">
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`quick-theme-${preset.id}`}
                title={t(preset.description)}
                onClick={() => setThemeId(preset.id)}
                className={`flex w-[4.5rem] cursor-pointer touch-manipulation flex-col items-center gap-1.5 rounded-xl border px-1 py-2 transition ${
                  selected
                    ? 'border-indigo-500/70 bg-indigo-500/10'
                    : 'border-transparent hover:border-slate-700 hover:bg-slate-800/60'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`relative h-9 w-9 overflow-hidden rounded-full ring-2 ${
                    selected ? 'ring-indigo-400' : 'ring-slate-800'
                  }`}
                  style={{
                    background: `conic-gradient(${preset.swatches[0]} 0 50%, ${preset.swatches[1]} 0 75%, ${preset.swatches[2]} 0)`,
                  }}
                />
                <span
                  className={`w-full truncate text-center text-[11px] font-medium ${
                    selected ? 'text-slate-100' : 'text-slate-400'
                  }`}
                >
                  {t(preset.name)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[11px] leading-snug text-slate-500">{t(active.description)}.</p>
      <p className="mt-3 mb-1.5 text-xs font-semibold text-slate-300">{t('Kiểu phòng')}</p>
      <RoomLayoutPick idPrefix="quick-layout" />
    </section>
  );
}
