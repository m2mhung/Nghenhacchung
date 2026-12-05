import { useCallback, useEffect, useState } from 'react';
import {
  applyTheme,
  getThemePreset,
  readStoredTheme,
  resolveThemeMode,
  writeStoredTheme,
  type ResolvedThemeMode,
  type ThemeId,
  type ThemeModePreference,
} from './themes';

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : true;
}

export interface UseThemeResult {
  themeId: ThemeId;
  modePreference: ThemeModePreference;
  resolvedMode: ResolvedThemeMode;
  setThemeId: (id: ThemeId) => void;
  setModePreference: (mode: ThemeModePreference) => void;
}

export function useTheme(): UseThemeResult {
  const [{ themeId, mode: modePreference }, setState] = useState(readStoredTheme);
  const [prefersDark, setPrefersDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const resolvedMode = resolveThemeMode(modePreference, prefersDark);

  useEffect(() => {
    applyTheme(themeId, resolvedMode);
    writeStoredTheme(themeId, modePreference);
  }, [themeId, modePreference, resolvedMode]);

  const setThemeId = useCallback((id: ThemeId) => {
    setState((prev) => {
      // A preset designed for one mode (e.g. the sage "Một Nhành Hoa") opens in it;
      // the user can still flip the mode afterwards.
      const suggested = getThemePreset(id).suggestedMode;
      return { themeId: id, mode: suggested && prev.themeId !== id ? suggested : prev.mode };
    });
  }, []);

  const setModePreference = useCallback((mode: ThemeModePreference) => {
    setState((prev) => ({ ...prev, mode }));
  }, []);

  return { themeId, modePreference, resolvedMode, setThemeId, setModePreference };
}
