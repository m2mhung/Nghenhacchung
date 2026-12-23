import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SeekBar } from '../../../src/client/features/player/SeekBar.js';

const onSeek = vi.fn();
beforeEach(() => { vi.useFakeTimers(); onSeek.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const slider = () => screen.getByTestId<HTMLInputElement>('seek-slider');
const show = (positionSec = 10, disabled = false) =>
  <SeekBar positionSec={positionSec} durationSec={236} maxSec={236} disabled={disabled} onSeek={onSeek} />;

it('seeks the room once per drag, when the thumb is let go', () => {
  const { rerender } = render(show());
  for (const value of ['30', '60', '90.5']) fireEvent.input(slider(), { target: { value } });
  rerender(show(11));
  expect(screen.getByTestId('playback-time')).toHaveTextContent('01:30 / 03:56');
  expect(slider().value).toBe('90.5');
  expect(onSeek).not.toHaveBeenCalled();
  slider().dispatchEvent(new Event('change', { bubbles: true }));
  expect(onSeek).toHaveBeenCalledExactlyOnceWith(90.5);
});

it('follows the song again after the seek, and after a touch the system cancelled', () => {
  const { rerender } = render(show());
  fireEvent.change(slider(), { target: { value: '45' } });
  expect(onSeek).toHaveBeenCalledExactlyOnceWith(45);
  rerender(show(46));
  expect(slider().value).toBe('46');
  fireEvent.input(slider(), { target: { value: '100' } });
  fireEvent.pointerCancel(slider());
  expect(slider().value).toBe('46');
  expect(onSeek).toHaveBeenCalledTimes(1);
});

it('gathers held arrow keys into one seek of five seconds each', () => {
  render(show());
  for (let i = 0; i < 4; i++) fireEvent.keyDown(slider(), { key: 'ArrowRight' });
  fireEvent.keyDown(slider(), { key: 'ArrowLeft' });
  expect(slider().value).toBe('25');
  expect(onSeek).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(400); });
  expect(onSeek).toHaveBeenCalledExactlyOnceWith(25);
});

it('ignores the keys while it is disabled', () => {
  render(show(10, true));
  fireEvent.keyDown(slider(), { key: 'ArrowRight' });
  act(() => { vi.advanceTimersByTime(400); });
  expect(onSeek).not.toHaveBeenCalled();
});
