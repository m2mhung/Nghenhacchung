import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MODE_STORAGE_KEY,
  THEME_PRESETS,
  THEME_STORAGE_KEY,
  ThemePicker,
  ThemeQuickPick,
  applyTheme,
  readStoredTheme,
  resolveThemeMode,
  resetThemeStoreForTests,
  setRoomThemeState,
  getThemeState,
  registerRoomThemePublisher,
  chooseTheme,
} from '../../../src/client/features/theme';

describe('theme presets', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-mode');
    document.head.innerHTML = '<meta name="theme-color" content="#000000" />';
    resetThemeStoreForTests();
  });

  it('every preset has CSS tokens in the generated stylesheet', () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../../src/client/themes.generated.css'),
      'utf8'
    );
    for (const preset of THEME_PRESETS) {
      const selector = preset.id === 'vinyl' ? ':root, :root[data-theme="vinyl"]' : `:root[data-theme="${preset.id}"]`;
      expect(css, preset.id).toContain(`${selector} {`);
    }
    expect(css).toContain(':root[data-mode="light"] {');
  });

  it('falls back to defaults for missing or invalid stored values', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'not-a-theme');
    localStorage.setItem(MODE_STORAGE_KEY, 'purple');
    expect(readStoredTheme()).toEqual({ themeId: 'vinyl', mode: 'dark' });
  });

  it('resolves the system mode from the OS preference', () => {
    expect(resolveThemeMode('system', true)).toBe('dark');
    expect(resolveThemeMode('system', false)).toBe('light');
    expect(resolveThemeMode('light', true)).toBe('light');
  });

  it('applies data attributes, color-scheme and browser chrome colour', () => {
    applyTheme('ocean', 'light');
    const html = document.documentElement;
    expect(html.dataset.theme).toBe('ocean');
    expect(html.dataset.mode).toBe('light');
    expect(html.classList.contains('dark')).toBe(false);
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#f1f5f9');
  });

  it('picker switches preset + mode and persists the choice', async () => {
    const user = userEvent.setup();
    render(<ThemePicker />);
    await user.click(screen.getByTestId('theme-picker-btn'));
    expect(screen.getByTestId('theme-picker-panel')).toBeInTheDocument();

    await user.click(screen.getByTestId('theme-option-neon'));
    expect(document.documentElement.dataset.theme).toBe('neon');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('neon');

    await user.click(screen.getByTestId('theme-mode-light'));
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe('light');
  });

  it('couple theme opens in its designed light mode and loads its handwriting font', async () => {
    const user = userEvent.setup();
    render(<ThemePicker />);
    await user.click(screen.getByTestId('theme-picker-btn'));
    await user.click(screen.getByTestId('theme-option-couple'));
    expect(document.documentElement.dataset.theme).toBe('couple');
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(document.querySelector('link[data-nnc-theme-font="couple"]')).not.toBeNull();

    await user.click(screen.getByTestId('theme-mode-dark'));
    expect(document.documentElement.dataset.mode).toBe('dark');
  });

  it('entry-screen quick pick switches theme and mode in one tap', async () => {
    const user = userEvent.setup();
    render(<ThemeQuickPick />);
    expect(screen.getByTestId('theme-quick-pick')).toBeInTheDocument();
    await user.click(screen.getByTestId('quick-theme-ocean'));
    expect(document.documentElement.dataset.theme).toBe('ocean');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('ocean');
    expect(screen.getByTestId('quick-theme-ocean')).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByTestId('quick-mode-light'));
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe('light');
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    render(<ThemePicker />);
    await user.click(screen.getByTestId('theme-picker-btn'));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('theme-picker-panel')).toBeNull();
  });

  it('members follow the host room theme while it is on, without touching their own choice', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    localStorage.setItem(MODE_STORAGE_KEY, 'dark');
    resetThemeStoreForTests();
    expect(document.documentElement.dataset.theme).toBe('neon');

    setRoomThemeState({ enabled: true, isHost: false, allowMembers: false, themeId: 'couple', mode: 'light', updatedBy: 'Minh' });
    expect(document.documentElement.dataset.theme).toBe('couple');
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('neon');

    const user = userEvent.setup();
    render(<ThemePicker />);
    await user.click(screen.getByTestId('theme-picker-btn'));
    expect(screen.getByTestId('room-theme-locked')).toHaveTextContent('Minh');
    expect(screen.getByTestId('theme-option-ocean')).toBeDisabled();

    // Host switches room theme off -> member goes back to their own theme.
    setRoomThemeState({ enabled: false, isHost: false, allowMembers: false, themeId: 'couple', mode: 'light' });
    expect(document.documentElement.dataset.theme).toBe('neon');
    expect(document.documentElement.dataset.mode).toBe('dark');

    // Leaving the room clears the override.
    setRoomThemeState(null);
    expect(getThemeState().room).toBeNull();
  });

  it('host picks change the room theme for everyone, and the host sees both switches', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    const toggles: string[] = [];
    registerRoomThemePublisher((themeId, mode) => {
      sent.push(`${themeId}|${mode}`);
      return Promise.resolve({ ok: true });
    });
    setRoomThemeState({ enabled: true, isHost: true, allowMembers: false, themeId: 'vinyl', mode: 'dark' });
    render(
      <ThemePicker
        onToggleRoomTheme={(on) => void toggles.push(`room:${on}`)}
        onToggleAllowMembers={(on) => void toggles.push(`allow:${on}`)}
      />
    );
    await user.click(screen.getByTestId('theme-picker-btn'));
    expect(screen.queryByTestId('room-theme-locked')).toBeNull();
    await user.click(screen.getByTestId('theme-option-ocean'));
    expect(sent).toEqual(['ocean|dark']);
    expect(document.documentElement.dataset.theme).toBe('ocean');
    // Room picks never overwrite the host's own saved theme.
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();

    await user.click(screen.getByTestId('room-theme-allow-toggle-input'));
    await user.click(screen.getByTestId('room-theme-toggle-input'));
    expect(toggles).toEqual(['allow:true', 'room:false']);
  });

  it('when the host allows it, a member\'s pick changes the shared room theme', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    registerRoomThemePublisher((themeId, mode) => {
      sent.push(`${themeId}|${mode}`);
      return Promise.resolve({ ok: true });
    });
    setRoomThemeState({ enabled: true, isHost: false, allowMembers: true, themeId: 'vinyl', mode: 'dark', updatedBy: 'Minh' });
    render(<ThemePicker />);
    await user.click(screen.getByTestId('theme-picker-btn'));
    expect(screen.queryByTestId('room-theme-locked')).toBeNull();
    expect(screen.getByTestId('room-theme-shared')).toBeInTheDocument();
    expect(screen.queryByTestId('room-theme-allow-toggle')).toBeNull();

    await user.click(screen.getByTestId('theme-option-forest'));
    await user.click(screen.getByTestId('theme-mode-light'));
    expect(sent).toEqual(['forest|dark', 'forest|light']);
    expect(document.documentElement.dataset.theme).toBe('forest');
    expect(document.documentElement.dataset.mode).toBe('light');
  });

  it('rolls back an optimistic room pick the server rejects', async () => {
    registerRoomThemePublisher(() => Promise.resolve({ ok: false }));
    setRoomThemeState({ enabled: true, isHost: false, allowMembers: true, themeId: 'vinyl', mode: 'dark' });
    chooseTheme('sunset');
    expect(document.documentElement.dataset.theme).toBe('sunset');
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.dataset.theme).toBe('vinyl');
  });

  it('guarantees WCAG AA (>= 4.5:1) contrast against #ffffff for --nnc-primary-500, --nnc-primary-600, --nnc-secondary-500, and --nnc-secondary-600 across all 12 generated theme blocks', async () => {
    const css = readFileSync(
      path.resolve(__dirname, '../../../src/client/themes.generated.css'),
      'utf8'
    );
    const themeGenUrl = pathToFileURL(
      path.resolve(__dirname, '../../../scripts/generate-themes.mjs')
    ).href;
    const { contrast, PRESETS } = (await import(themeGenUrl)) as {
      PRESETS: Array<{ id: string }>;
      contrast: (a: string, b: string) => number;
    };

    expect(PRESETS).toHaveLength(12);
    expect(THEME_PRESETS).toHaveLength(12);

    for (const preset of THEME_PRESETS) {
      const selector =
        preset.id === 'vinyl'
          ? ':root, :root[data-theme="vinyl"] {'
          : `:root[data-theme="${preset.id}"] {`;
      const startIdx = css.indexOf(selector);
      expect(startIdx, `missing block for ${preset.id}`).toBeGreaterThanOrEqual(0);
      const endIdx = css.indexOf('}', startIdx);
      const block = css.slice(startIdx, endIdx);

      for (const token of [
        '--nnc-primary-500',
        '--nnc-primary-600',
        '--nnc-secondary-500',
        '--nnc-secondary-600',
      ]) {
        const match = block.match(new RegExp(`${token}:\\s*([^;]+);`));
        expect(match, `${preset.id} ${token}`).not.toBeNull();
        const ratio = contrast(match![1]!.trim(), '#ffffff');
        expect(ratio, `${preset.id} ${token} (${match![1]!.trim()}) vs #ffffff`).toBeGreaterThanOrEqual(
          4.5
        );
      }
    }
  });
});
