import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Lock, Monitor, Moon, Palette, Sun, Users } from 'lucide-react';
import { THEME_PRESETS, getThemePreset, type ThemeModePreference } from './themes';
import { useTheme } from './useTheme';

export interface ThemePickerProps {
  /** Which way the panel opens on tablet/desktop. Phones always get a bottom sheet. */
  placement?: 'down' | 'up';
  className?: string;
  /** Host only: switch the room-wide theme on/off. */
  onToggleRoomTheme?: (enabled: boolean) => void | Promise<unknown>;
  /** Host only: let everyone in the room change the shared theme. */
  onToggleAllowMembers?: (allow: boolean) => void | Promise<unknown>;
}

const MODE_OPTIONS: { value: ThemeModePreference; label: string; Icon: typeof Sun }[] = [
  { value: 'dark', label: 'Tối', Icon: Moon },
  { value: 'light', label: 'Sáng', Icon: Sun },
  { value: 'system', label: 'Theo máy', Icon: Monitor },
];

export function ThemePicker({
  placement = 'down',
  className = '',
  onToggleRoomTheme,
  onToggleAllowMembers,
}: ThemePickerProps) {
  const {
    themeId,
    modePreference,
    resolvedMode,
    setThemeId,
    setModePreference,
    followingRoom,
    roomLocked,
    editsRoom,
    room,
  } =
    useTheme();
  const locked = roomLocked;
  const roomOn = room?.enabled ?? true;
  const sharedForMember = Boolean(room && !room.isHost && roomOn && room.allowMembers);
  const showHostToggle = Boolean(room?.isHost && onToggleRoomTheme);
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
        {followingRoom ? (
          <Users className="h-3.5 w-3.5 text-indigo-400" aria-label="Giao diện chung của phòng" />
        ) : (
          <Palette className="h-3.5 w-3.5 text-indigo-400" />
        )}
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
          {showHostToggle && (
            <label
              data-testid="room-theme-toggle"
              className="mb-3 flex cursor-pointer items-start gap-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3"
            >
              <input
                type="checkbox"
                data-testid="room-theme-toggle-input"
                className="peer sr-only"
                checked={room?.enabled ?? true}
                onChange={(e) => void onToggleRoomTheme?.(e.target.checked)}
              />
              <span
                aria-hidden="true"
                className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full bg-slate-700 transition peer-checked:bg-indigo-600 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400 after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-slate-100 after:shadow after:transition peer-checked:after:translate-x-4"
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">
                  Áp dụng cho cả phòng
                </span>
                <span className="block text-[11px] leading-snug text-slate-400">
                  {roomOn
                    ? 'Mọi người trong phòng đang dùng chung một giao diện.'
                    : 'Đang tắt — mỗi người tự chọn giao diện riêng.'}
                </span>
              </span>
            </label>
          )}

          {showHostToggle && roomOn && onToggleAllowMembers && (
            <label
              data-testid="room-theme-allow-toggle"
              className="mb-3 -mt-1 flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-3"
            >
              <input
                type="checkbox"
                data-testid="room-theme-allow-toggle-input"
                className="peer sr-only"
                checked={room?.allowMembers ?? false}
                onChange={(e) => void onToggleAllowMembers(e.target.checked)}
              />
              <span
                aria-hidden="true"
                className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full bg-slate-700 transition peer-checked:bg-indigo-600 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400 after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-slate-100 after:shadow after:transition peer-checked:after:translate-x-4"
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">
                  Cho mọi người cùng đổi
                </span>
                <span className="block text-[11px] leading-snug text-slate-400">
                  {room?.allowMembers
                    ? 'Ai trong phòng cũng đổi được giao diện chung.'
                    : 'Chỉ bạn (Chủ phòng) đổi được giao diện chung.'}
                </span>
              </span>
            </label>
          )}

          {sharedForMember && (
            <div
              data-testid="room-theme-shared"
              className="mb-3 flex items-start gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 text-[11px] leading-snug text-indigo-200"
            >
              <Users className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Chủ phòng cho phép mọi người đổi giao diện. Bạn chọn gì, cả phòng sẽ đổi theo
                {room?.updatedBy ? (
                  <>
                    {' '}
                    — lần đổi gần nhất: <strong className="font-semibold">{room.updatedBy}</strong>
                  </>
                ) : null}
                .
              </span>
            </div>
          )}

          {locked && (
            <div
              data-testid="room-theme-locked"
              className="mb-3 flex items-start gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 text-[11px] leading-snug text-indigo-200"
            >
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Phòng đang dùng giao diện chung do{' '}
                <strong className="font-semibold">{room?.updatedBy || 'Chủ phòng'}</strong> (Chủ
                phòng) chọn. Khi rời phòng, giao diện của bạn sẽ trở lại như cũ.
              </span>
            </div>
          )}

          <fieldset disabled={locked} className={locked ? 'opacity-50' : undefined}>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Chế độ
          </p>
          <div
            role="radiogroup"
            aria-label="Chế độ sáng tối"
            className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-slate-800 bg-slate-950/60 p-1"
          >
            {MODE_OPTIONS.map(({ value, label, Icon }) => {
              const selected = followingRoom ? resolvedMode === value : modePreference === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`theme-mode-${value}`}
                  onClick={() => setModePreference(value)}
                  className={`inline-flex min-h-[40px] cursor-pointer items-center disabled:cursor-not-allowed justify-center gap-1.5 rounded-lg text-xs font-medium transition ${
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
                    className={`relative flex min-h-[64px] w-full cursor-pointer disabled:cursor-not-allowed flex-col items-start gap-1.5 rounded-xl border px-2.5 py-2 text-left transition ${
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
          </fieldset>
          <p className="mt-3 text-[11px] leading-snug text-slate-500">
            {active.description}.{' '}
            {editsRoom
              ? 'Cả phòng sẽ đổi theo lựa chọn của bạn.'
              : locked
                ? ''
                : 'Chỉ lưu trên máy bạn.'}
          </p>
        </div>
      )}
    </div>
  );
}
