import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { LANG_STORAGE_KEY, LanguageSwitch, resetLangForTests, t, useT } from '../../../src/client/i18n';
import { EN } from '../../../src/client/i18n/en';

function Label() {
  const tr = useT();
  return <span data-testid="label">{tr('Rời phòng')}</span>;
}

describe('i18n (Tiếng Việt / English)', () => {
  afterEach(() => {
    localStorage.clear();
    resetLangForTests('vi');
  });

  it('defaults to Vietnamese and returns the source text', () => {
    expect(t('Rời phòng')).toBe('Rời phòng');
    expect(t('Phòng nghe #{0}', { 0: 'abc' })).toBe('Phòng nghe #abc');
  });

  it('translates direct keys, placeholders and already-formatted server messages', () => {
    resetLangForTests('en');
    expect(t('Rời phòng')).toBe('Leave room');
    expect(t('Bộ giao diện: {name}', { name: 'Ocean' })).toBe('Theme: Ocean');
    // A message the server already formatted is matched against the {0} template.
    expect(t('Minh đã tạm dừng tại 01:23')).toBe('Minh paused at 01:23');
    expect(t('Lan đã rời phòng. Minh hiện là Chủ phòng.')).toBe('Lan left the room. Minh is now the host.');
    // Unknown text falls back to the original instead of going blank.
    expect(t('Một câu chưa dịch')).toBe('Một câu chưa dịch');
  });

  it('every English entry keeps the same placeholders as its Vietnamese key', () => {
    const names = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
    for (const [vi, en] of Object.entries(EN)) {
      expect(names(en), vi).toBe(names(vi));
      expect(en.trim().length, vi).toBeGreaterThan(0);
    }
  });

  it('has English for every text passed to t(), character for character', () => {
    const files = import.meta.glob(['../../../src/client/**/*.{ts,tsx}', '!**/i18n/*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const vietnamese = /[à-ỹđ]/i;
    const missing: string[] = [];
    resetLangForTests('en');
    for (const [file, source] of Object.entries(files)) {
      for (const [, single, template] of source.matchAll(/\bt\(\s*(?:'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g)) {
        const text = (single ?? template.replace(/\$\{[^{}]*\}/g, '7')).replace(/\\'/g, "'");
        if (vietnamese.test(text) && t(text) === text) missing.push(`${file.split('/').pop()}: ${text}`);
      }
    }
    expect(Object.keys(files).length).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });

  it('the switch changes language live, remembers it, and sets <html lang>', async () => {
    const user = userEvent.setup();
    render(
      <>
        <LanguageSwitch />
        <Label />
      </>
    );
    expect(screen.getByTestId('label')).toHaveTextContent('Rời phòng');
    await user.click(screen.getByTestId('lang-en'));
    expect(screen.getByTestId('label')).toHaveTextContent('Leave room');
    expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    await user.click(screen.getByTestId('lang-vi'));
    expect(screen.getByTestId('label')).toHaveTextContent('Rời phòng');
  });
});
