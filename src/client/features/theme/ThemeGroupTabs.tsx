import React from 'react';
import { MousePointer2, Palette } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { THEME_PRESETS, getThemePreset, type ThemeId } from './themes';

export type ThemeGroup = 'basic' | 'interactive';

export const groupOfTheme = (id: ThemeId): ThemeGroup => (getThemePreset(id).fx ? 'interactive' : 'basic');

export const presetsInGroup = (group: ThemeGroup) =>
  THEME_PRESETS.filter((p) => (group === 'interactive' ? Boolean(p.fx) : !p.fx));

const TABS: { value: ThemeGroup; label: string; Icon: typeof Palette }[] = [
  { value: 'basic', label: 'Cơ bản', Icon: Palette },
  { value: 'interactive', label: 'Tương tác', Icon: MousePointer2 },
];

/** Switches the preset list between the plain colour themes and the cursor-reactive ones. */
export function ThemeGroupTabs({
  value,
  onChange,
  idPrefix,
}: {
  value: ThemeGroup;
  onChange: (group: ThemeGroup) => void;
  idPrefix: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={t('Nhóm giao diện')}
      className="mb-2 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950/60 p-1"
    >
      {TABS.map(({ value: tab, label, Icon }) => {
        const selected = tab === value;
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={selected}
            data-testid={`${idPrefix}-tab-${tab}`}
            onClick={() => onChange(tab)}
            className={`inline-flex min-h-[36px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
              selected
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {t(label)}
          </button>
        );
      })}
    </div>
  );
}
