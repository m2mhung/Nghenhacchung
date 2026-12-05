import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import { THEME_PRESETS, getThemePreset, type ThemeModePreference } from './themes';
import { useTheme } from './useTheme';

export interface ThemePickerProps {
  /** Which way the panel opens on tablet/desktop. Phones always get a bottom sheet. */
  placement?: 'down' | 'up';
  className?: string;
}

const MODE_OPTIONS: { value: ThemeModePreference; label: string; Icon: typeof Sun }[] = [
  { value: 'dark', label: 'Tối', Icon: Moon },
  { value: 'light', label: 'Sáng', Icon: Sun },
  { value: 'system', label: 'Theo máy', Icon: Monitor },
];

export function ThemePicker({ placement = 'down', className = '' }: ThemePickerProps) {
  const { themeId, modePreference, setThemeId, setModePreference } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const active = getThemePreset(themeId);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  const desktopPosition =
    placement === 'up' ? 'sm:bottom-full sm:mb-2' : 'sm:top-full sm:mt-2';

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`.trim()}>
      <button
        type="button"
        data-testid="theme-picker-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        title={`Bộ giao diện: ${active.name}`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/40 hover:text-slate-100 sm:min-h-[36px]"
      >
        <Palette className="h-3.5 w-3.5 text-indigo-400" />
        <span className="flex -space-x-1" aria-hidden="true">
          {active.swatches.map((c, i) => (
            <span
              key={i}
              className="h-2.5 w-2.5 rounded-full ring-1 ring-slate-900"
              style={{ backgroundColor: c }}
            />
          ))}
        </span>
        <span>Giao diện</span>
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Chọn bộ giao diện"
          data-testid="theme-picker-panel"
          className={`fixed inset-x-3 bottom-3 z-50 max-h-[80dvh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-4 text-slate-100 shadow-2xl shadow-black/60 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:w-72 ${desktopPosition}`}
        >
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Chế độ
          </p>
          <div
            role="radiogroup"
            aria-label="Chế độ sáng tối"
            className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950/60 p-1"
          >
            {MODE_OPTIONS.map(({ value, label, Icon }) => {
              const selected = modePreference === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`theme-mode-${value}`}
                  onClick={() => setModePreference(value)}
                  className={`inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition ${
                    selected
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              );
            })}
          </div>

          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Bộ màu
          </p>
          <ul role="radiogroup" aria-label="Bộ màu" className="grid grid-cols-2 gap-1.5">
            {THEME_PRESETS.map((preset) => {
              const selected = preset.id === themeId;
              return (
                <li key={preset.id}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`theme-option-${preset.id}`}
                    onClick={() => setThemeId(preset.id)}
                    title={preset.description}
                    className={`relative flex min-h-[64px] w-full cursor-pointer flex-col items-start gap-1.5 rounded-xl border px-2.5 py-2 text-left transition ${
                      selected
                        ? 'border-indigo-500/60 bg-indigo-500/10'
                        : 'border-slate-800 hover:border-slate-700 hover:bg-slate-800/60'
                    }`}
                  >
                    <span className="flex shrink-0 -space-x-1" aria-hidden="true">
                      {preset.swatches.map((c, i) => (
                        <span
                          key={i}
                          className="h-4 w-4 rounded-full ring-2 ring-slate-900"
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </span>
                    <span className="block w-full truncate text-xs font-semibold text-slate-100">
                      {preset.name}
                    </span>
                    {selected && (
                      <Check className="absolute right-2 top-2 h-3.5 w-3.5 text-indigo-400" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-[11px] leading-snug text-slate-500">
            {active.description}. Chỉ lưu trên máy bạn, không ảnh hưởng người khác.
          </p>
        </div>
      )}
    </div>
  );
}
