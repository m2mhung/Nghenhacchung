import { useSyncExternalStore } from 'react';
import {
  chooseMode,
  chooseTheme,
  computeEffectiveTheme,
  getThemeState,
  subscribeTheme,
  type RoomThemeState,
} from './themeStore';
import type { ResolvedThemeMode, ThemeId, ThemeModePreference } from './themes';

export interface UseThemeResult {
  /** Theme currently on screen (may be the room's). */
  themeId: ThemeId;
  resolvedMode: ResolvedThemeMode;
  /** This user's own choice. */
  personalThemeId: ThemeId;
  modePreference: ThemeModePreference;
  followingRoom: boolean;
  /** Room theme on screen and this user may not change it. */
  roomLocked: boolean;
  /** This user's picks change the theme for the whole room. */
  editsRoom: boolean;
  room: RoomThemeState | null;
  setThemeId: (id: ThemeId) => void;
  setModePreference: (mode: ThemeModePreference) => void;
}

export function useTheme(): UseThemeResult {
  const state = useSyncExternalStore(subscribeTheme, getThemeState, getThemeState);
  const eff = computeEffectiveTheme(state);
  return {
    themeId: eff.themeId,
    resolvedMode: eff.mode,
    personalThemeId: state.personalThemeId,
    modePreference: state.personalMode,
    followingRoom: eff.followingRoom,
    roomLocked: eff.roomLocked,
    editsRoom: eff.editsRoom,
    room: state.room,
    setThemeId: chooseTheme,
    setModePreference: chooseMode,
  };
}
