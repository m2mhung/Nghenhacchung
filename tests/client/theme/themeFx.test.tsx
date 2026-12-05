import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeQuickPick } from '../../../src/client/features/theme/ThemeQuickPick';
import { ThemeFx } from '../../../src/client/features/theme/ThemeFx';
import { THEME_PRESETS } from '../../../src/client/features/theme/themes';
import { setPersonalTheme } from '../../../src/client/features/theme/themeStore';

describe('interactive themes', () => {
  afterEach(() => {
    setPersonalTheme('vinyl');
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('adds five cursor-reactive presets next to the seven basic ones', () => {
    expect(THEME_PRESETS.filter((p) => p.fx).map((p) => p.id)).toEqual(['aurora', 'smoke', 'water', 'stars', 'stage']);
    expect(THEME_PRESETS.filter((p) => !p.fx)).toHaveLength(7);
  });

  it('keeps each group on its own tab and switches the effect layer on and off', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const user = userEvent.setup();
    render(
      <>
        <ThemeQuickPick />
        <ThemeFx />
      </>
    );
    expect(screen.getByTestId('quick-theme-ocean')).toBeInTheDocument();
    expect(screen.queryByTestId('quick-theme-water')).not.toBeInTheDocument();
    expect(screen.queryByTestId('theme-fx')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('quick-group-tab-interactive'));
    expect(screen.queryByTestId('quick-theme-ocean')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('quick-theme-water'));
    expect(screen.getByTestId('theme-fx')).toHaveAttribute('data-fx', 'water');
    expect(document.documentElement.dataset.fx).toBe('water');

    await user.click(screen.getByTestId('quick-group-tab-basic'));
    await user.click(screen.getByTestId('quick-theme-ocean'));
    expect(screen.queryByTestId('theme-fx')).not.toBeInTheDocument();
    expect(document.documentElement.dataset.fx).toBeUndefined();
  });
});
