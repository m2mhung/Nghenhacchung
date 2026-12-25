/**
 * Single source of truth for the active look.
 *
 *   personal  — what this user picked (saved in localStorage)
 *   room      — the room-wide theme; while it is on and published it overrides
 *               `personal` for everyone in the room (never written to storage).
 *               The host — and everyone, when the host allows it — changes it
 *               through the registered room publisher.
 *
 * Every ThemePicker / hook reads the same store, and the store applies the
 * effective theme to <html>.
 */
import {
  applyLivingRoomLook,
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
  /** This user is the host (owns the room theme switches). */
  isHost: boolean;
  /** Host allows everyone in the room to change the shared theme. */
  allowMembers: boolean;
  /** Room's published theme, null until the host has published one. */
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
  /** True while the room's shared theme is on screen. */
  followingRoom: boolean;
  /** Room theme on screen and this user may not change it. */
  roomLocked: boolean;
  /** Room theme on screen and this user's picks change it for everyone. */
  editsRoom: boolean;
}

export type RoomThemePublisher = (
  themeId: ThemeId,
  mode: ResolvedThemeMode
) => Promise<{ ok: boolean }> | void;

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
let roomPublisher: RoomThemePublisher | null = null;

export function canEditRoomTheme(r: RoomThemeState | null): boolean {
  return Boolean(r && r.enabled && (r.isHost || r.allowMembers));
}

export function computeEffectiveTheme(s: ThemeState): EffectiveTheme {
  const r = s.room;
  if (r && r.enabled && r.themeId && r.mode) {
    const canEdit = canEditRoomTheme(r);
    return {
      themeId: r.themeId,
      mode: r.mode,
      followingRoom: true,
      roomLocked: !canEdit,
      editsRoom: canEdit && roomPublisher !== null,
    };
  }
  return {
    themeId: s.personalThemeId,
    mode: resolveThemeMode(s.personalMode, s.systemPrefersDark),
    followingRoom: false,
    roomLocked: false,
    editsRoom: false,
  };
}

/** The room sync hook registers how to send a new shared theme to the room. */
export function registerRoomThemePublisher(fn: RoomThemePublisher | null): void {
  if (roomPublisher === fn) return;
  roomPublisher = fn;
  commit({ ...state }); // new snapshot so React re-reads `editsRoom`
}

function publishRoomTheme(themeId: ThemeId, mode: ResolvedThemeMode): void {
  const prev = state.room;
  if (!prev || !roomPublisher) return;
  // Optimistic: show it now; the server's broadcast confirms (or we roll back).
  commit({ ...state, room: { ...prev, themeId, mode } });
  const res = roomPublisher(themeId, mode);
  if (res && typeof res.then === 'function') {
    void res.then((ack) => {
      if (!ack.ok && state.room && state.room.themeId === themeId && state.room.mode === mode) {
        commit({ ...state, room: prev });
      }
    });
  }
}

/** Picker entry point: changes the room theme when this user edits it, else their own. */
export function chooseTheme(themeId: ThemeId): void {
  const r = state.room;
  if (computeEffectiveTheme(state).editsRoom && r && r.mode) {
    const suggested = getThemePreset(themeId).suggestedMode;
    publishRoomTheme(themeId, suggested && themeId !== r.themeId ? suggested : r.mode);
    return;
  }
  setPersonalTheme(themeId);
}

/** Picker entry point for dark / light / system. */
export function chooseMode(mode: ThemeModePreference): void {
  const r = state.room;
  if (computeEffectiveTheme(state).editsRoom && r && r.themeId) {
    publishRoomTheme(r.themeId, resolveThemeMode(mode, state.systemPrefersDark));
    return;
  }
  setPersonalMode(mode);
}

let livingRoomOnScreen = false;

/** While the living room is on screen it hides the theme; the choice of theme itself stays. */
export function setLivingRoomOnScreen(on: boolean): void {
  if (livingRoomOnScreen === on) return;
  livingRoomOnScreen = on;
  commit(state);
}

let lastApplied = '';
function commit(next: ThemeState): void {
  state = next;
  const eff = computeEffectiveTheme(state);
  const key = livingRoomOnScreen ? 'living-room' : `${eff.themeId}|${eff.mode}`;
  if (key !== lastApplied) {
    lastApplied = key;
    if (livingRoomOnScreen) applyLivingRoomLook();
    else applyTheme(eff.themeId, eff.mode);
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
      prev.allowMembers === room.allowMembers &&
      prev.themeId === room.themeId &&
      prev.mode === room.mode &&
      prev.updatedBy === room.updatedBy)
  ) {
    return;
  }
  commit({ ...state, room });
}

export function toRoomThemeState(
  raw:
    | {
        enabled: boolean;
        allowMembers?: boolean;
        themeId: string | null;
        mode: 'dark' | 'light' | null;
        updatedBy?: string;
      }
    | undefined,
  isHost: boolean
): RoomThemeState {
  const enabled = raw?.enabled ?? true;
  return {
    enabled,
    isHost,
    allowMembers: raw?.allowMembers ?? false,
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
  livingRoomOnScreen = false;
  roomPublisher = null;
  state = createInitialState();
  commit(state);
}
