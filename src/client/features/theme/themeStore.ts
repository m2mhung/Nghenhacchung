/**
 * Single source of truth for the active look.
 *
 *   personal  — what this user picked (saved in localStorage)
 *   room      — the host's room-wide theme; while it is active it overrides
 *               `personal` for members (never written to their storage)
 *
 * Every ThemePicker / hook reads the same store, and the store applies the
 * effective theme to <html>.
 */
import {
  applyTheme,
  getThemePreset,
  isThemeId,
  readStoredTheme,
  resolveThemeMode,
  writeStoredTheme,
  type ResolvedThemeMode,
  type ThemeId,
  type ThemeModePreference,
} from './themes';

export interface RoomThemeState {
  /** Inside a room whose host has room-wide theme switched on. */
  enabled: boolean;
  /** This user is the host (controls the room theme instead of following it). */
  isHost: boolean;
  /** Host's published theme, null until the host has published one. */
  themeId: ThemeId | null;
  mode: ResolvedThemeMode | null;
  updatedBy?: string;
}

export interface ThemeState {
  personalThemeId: ThemeId;
  personalMode: ThemeModePreference;
  systemPrefersDark: boolean;
  room: RoomThemeState | null;
}

export interface EffectiveTheme {
  themeId: ThemeId;
  mode: ResolvedThemeMode;
  /** True when a member is currently following the host's room theme. */
  followingRoom: boolean;
}

type Listener = () => void;

function detectSystemDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true;
}

function createInitialState(): ThemeState {
  const stored = readStoredTheme();
  return {
    personalThemeId: stored.themeId,
    personalMode: stored.mode,
    systemPrefersDark: detectSystemDark(),
    room: null,
  };
}

let state: ThemeState = createInitialState();
const listeners = new Set<Listener>();
let mediaBound = false;

export function computeEffectiveTheme(s: ThemeState): EffectiveTheme {
  const r = s.room;
  if (r && r.enabled && !r.isHost && r.themeId && r.mode) {
    return { themeId: r.themeId, mode: r.mode, followingRoom: true };
  }
  return {
    themeId: s.personalThemeId,
    mode: resolveThemeMode(s.personalMode, s.systemPrefersDark),
    followingRoom: false,
  };
}

let lastApplied = '';
function commit(next: ThemeState): void {
  state = next;
  const eff = computeEffectiveTheme(state);
  const key = `${eff.themeId}|${eff.mode}`;
  if (key !== lastApplied) {
    lastApplied = key;
    applyTheme(eff.themeId, eff.mode);
  }
  for (const l of listeners) l();
}

export function getThemeState(): ThemeState {
  return state;
}

export function subscribeTheme(listener: Listener): () => void {
  if (!mediaBound && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaBound = true;
    window
      .matchMedia('(prefers-color-scheme: dark)')
      .addEventListener?.('change', (e) => commit({ ...state, systemPrefersDark: e.matches }));
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setPersonalTheme(themeId: ThemeId): void {
  // A preset designed for one mode (e.g. "Một Nhành Hoa" → light) opens in it.
  const suggested = getThemePreset(themeId).suggestedMode;
  const mode =
    suggested && themeId !== state.personalThemeId ? suggested : state.personalMode;
  writeStoredTheme(themeId, mode);
  commit({ ...state, personalThemeId: themeId, personalMode: mode });
}

export function setPersonalMode(mode: ThemeModePreference): void {
  writeStoredTheme(state.personalThemeId, mode);
  commit({ ...state, personalMode: mode });
}

/** Called by the room sync hook whenever the room's theme state changes. */
export function setRoomThemeState(room: RoomThemeState | null): void {
  const prev = state.room;
  if (
    prev === room ||
    (prev &&
      room &&
      prev.enabled === room.enabled &&
      prev.isHost === room.isHost &&
      prev.themeId === room.themeId &&
      prev.mode === room.mode &&
      prev.updatedBy === room.updatedBy)
  ) {
    return;
  }
  commit({ ...state, room });
}

export function toRoomThemeState(
  raw: { enabled: boolean; themeId: string | null; mode: 'dark' | 'light' | null; updatedBy?: string } | undefined,
  isHost: boolean
): RoomThemeState {
  const enabled = raw?.enabled ?? true;
  return {
    enabled,
    isHost,
    themeId: raw && isThemeId(raw.themeId) ? raw.themeId : null,
    mode: raw?.mode ?? null,
    updatedBy: raw?.updatedBy,
  };
}

/** Applies the stored theme once at startup (the inline script in index.html already did, this keeps them in step). */
export function initThemeStore(): void {
  commit(state);
}

/** Test helper. */
export function resetThemeStoreForTests(): void {
  lastApplied = '';
  state = createInitialState();
  commit(state);
}
