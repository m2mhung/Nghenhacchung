import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WakeLockControl } from '../../../src/client/features/wake-lock/index.js';
import { teardownPlatformAudioForSleep } from '../../../src/client/lib/platformAudio.js';

class FakeLock extends EventTarget {
  released = false;
  release = vi.fn(async () => {
    this.released = true;
    this.dispatchEvent(new Event('release'));
  });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'wakeLock');
  vi.restoreAllMocks();
});

it('acquires a screen lock, reacquires when visible, toggles off, and releases on sleep', async () => {
  const locks = [new FakeLock(), new FakeLock(), new FakeLock()];
  const request = vi.fn(async () => locks[request.mock.calls.length - 1]);
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
  const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

  render(<WakeLockControl />);
  const toggle = screen.getByTestId('wake-lock-toggle');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveTextContent('Đang giữ sáng'));
  expect(request).toHaveBeenCalledWith('screen');
  state.mockReturnValue('hidden');
  await act(async () => { await locks[0].release(); });
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(toggle).toHaveTextContent('Giữ sáng màn hình');

  state.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(toggle).toHaveTextContent('Đang giữ sáng');
  fireEvent.click(toggle);
  expect(locks[1].release).toHaveBeenCalledOnce();
  expect(toggle).toHaveAttribute('aria-pressed', 'false');

  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveTextContent('Đang giữ sáng'));
  act(teardownPlatformAudioForSleep);
  expect(locks[2].release).toHaveBeenCalledOnce();
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(request).toHaveBeenCalledTimes(3);
});

it('releases a lock that arrives after unmount', async () => {
  const lock = new FakeLock();
  let grant!: (lock: FakeLock) => void;
  const request = vi.fn(() => new Promise<FakeLock>((resolve) => { grant = resolve; }));
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const { unmount } = render(<WakeLockControl />);
  fireEvent.click(screen.getByTestId('wake-lock-toggle'));
  unmount();
  await act(async () => { grant(lock); });
  expect(lock.release).toHaveBeenCalledOnce();
});
