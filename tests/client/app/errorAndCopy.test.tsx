import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from '../../../src/client/features/AppErrorBoundary.js';
import { copyText } from '../../../src/client/lib/copyText.js';

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'execCommand');
});

it('shows a way back instead of a blank page when a screen crashes', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const Broken = (): never => { throw new Error('boom'); };
  render(<AppErrorBoundary><Broken /></AppErrorBoundary>);
  expect(screen.getByTestId('app-error-screen')).toHaveTextContent('Ứng dụng vừa gặp lỗi');
  expect(screen.getByTestId('app-error-reload')).toBeEnabled();
});

describe('copyText', () => {
  const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value });

  it('uses the clipboard, then the older way, and says so when both fail', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    expect(await copyText('link')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('link');

    clipboard(undefined);
    expect(await copyText('link')).toBe(false);
    document.execCommand = vi.fn(() => true);
    expect(await copyText('link')).toBe(true);
    document.execCommand = vi.fn(() => false);
    expect(await copyText('link')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });
});
