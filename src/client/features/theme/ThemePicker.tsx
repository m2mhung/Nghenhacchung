import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Lock, Monitor, Moon, Palette, Sun, Users } from 'lucide-react';
import { getThemePreset, type ThemeModePreference } from './themes';
import { ThemeGroupTabs, groupOfTheme, presetsInGroup, type ThemeGroup } from './ThemeGroupTabs';
import { useTheme } from './useTheme';
import { RoomLayoutPick } from '../living-room/RoomLayoutPick.js';
import { useRoomLayout } from '../living-room/layoutStore.js';

import { t } from '../../i18n/index.js';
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
  const living = useRoomLayout() === 'living';
  const roomOn = room?.enabled ?? true;
  const sharedForMember = Boolean(room && !room.isHost && roomOn && room.allowMembers);
  const showHostToggle = Boolean(room?.isHost && onToggleRoomTheme);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isPhone = useIsPhone();
  const panelId = useId();
  const active = getThemePreset(themeId);
  const [group, setGroup] = useState<ThemeGroup>(() => groupOfTheme(themeId));
  // Open on the tab that holds the current theme (it may come from the room).
  useEffect(() => {
    setGroup(groupOfTheme(themeId));
  }, [themeId, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  // Phones: a bottom sheet portalled to <body>, so it is not trapped by the
  // header's backdrop-blur (which makes `fixed` children relative to the header).
  const renderPanel = (panel: ReactNode) =>
    isPhone
      ? createPortal(
          <>
            <div
              aria-hidden="true"
              data-testid="theme-picker-backdrop"
              className="fixed inset-0 z-40 bg-black/50"
              onClick={() => setOpen(false)}
            />
            {panel}
          </>,
          document.body
        )
      : panel;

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
        title={t('Bộ giao diện: {name}', { name: t(active.name) })}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/40 hover:text-slate-100 sm:min-h-[36px]"
      >
        {followingRoom ? (
          <Users className="h-3.5 w-3.5 text-indigo-400" aria-label={t('Giao diện chung của phòng')} />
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
        <span>{t('Giao diện')}</span>
      </button>

      {open && renderPanel(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={t('Chọn bộ giao diện')}
          data-testid="theme-picker-panel"
          className={`fixed inset-x-3 bottom-3 z-50 max-h-[80dvh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-4 text-slate-100 shadow-2xl shadow-black/60 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:w-72 ${desktopPosition}`}
        >
          <p className="mb-2 text-xs font-semibold text-slate-300">{t('Kiểu phòng')}</p>
          <RoomLayoutPick idPrefix="room-layout" className="mb-2" />
          <p className="mb-3 text-[11px] leading-snug text-slate-400">
            {living
              ? t('Phòng khách có màu riêng. Các bộ màu bên dưới dành cho kiểu Mặc định.')
              : t('Chỉ đổi trên máy bạn, người khác vẫn thấy kiểu họ chọn.')}
          </p>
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
                <span className="block text-xs font-semibold text-slate-100">{t('Áp dụng cho cả phòng')}</span>
                <span className="block text-[11px] leading-snug text-slate-400">
                  {roomOn
                    ? t('Mọi người trong phòng đang dùng chung một giao diện.')
                    : t('Đang tắt — mỗi người tự chọn giao diện riêng.')}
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
                <span className="block text-xs font-semibold text-slate-100">{t('Cho mọi người cùng đổi')}</span>
                <span className="block text-[11px] leading-snug text-slate-400">
                  {room?.allowMembers
                    ? t('Ai trong phòng cũng đổi được giao diện chung.')
                    : t('Chỉ bạn (Chủ phòng) đổi được giao diện chung.')}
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
              <span>{t('Chủ phòng cho phép mọi người đổi giao diện. Bạn chọn gì, cả phòng sẽ đổi theo')}{room?.updatedBy ? (
                  <>
                    {' '}{t('— lần đổi gần nhất:')}{' '}<strong className="font-semibold">{room.updatedBy}</strong>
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
              <span>{t('Phòng đang dùng giao diện chung do')}{' '}
                <strong className="font-semibold">{room?.updatedBy || t('Chủ phòng')}</strong>{' '}{t('(Chủ phòng) chọn. Khi rời phòng, giao diện của bạn sẽ trở lại như cũ.')}</span>
            </div>
          )}

          <fieldset disabled={locked} className={locked ? 'opacity-50' : undefined}>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{t('Chế độ')}</p>
          <div
            role="radiogroup"
            aria-label={t('Chế độ sáng tối')}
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
                  {t(label)}
                </button>
              );
            })}
          </div>

          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{t('Bộ màu')}</p>
          <ThemeGroupTabs idPrefix="theme-group" value={group} onChange={setGroup} />
          <ul role="radiogroup" aria-label={t('Bộ màu')} className="grid grid-cols-2 gap-1.5">
            {presetsInGroup(group).map((preset) => {
              const selected = preset.id === themeId;
              return (
                <li key={preset.id}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`theme-option-${preset.id}`}
                    onClick={() => setThemeId(preset.id)}
                    title={t(preset.description)}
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
                      {t(preset.name)}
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
            {t(active.description)}.{' '}
            {editsRoom
              ? t('Cả phòng sẽ đổi theo lựa chọn của bạn.')
              : locked
                ? ''
                : t('Chỉ lưu trên máy bạn.')}
          </p>
        </div>
      )}
    </div>
  );
}

/** True below Tailwind's `sm` breakpoint (640px). */
function useIsPhone(): boolean {
  const query = '(max-width: 639.98px)';
  const [isPhone, setIsPhone] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setIsPhone(mql.matches);
    onChange();
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return isPhone;
}
