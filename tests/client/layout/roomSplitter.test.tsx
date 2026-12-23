import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomSplitter } from '../../../src/client/features/layout/RoomSplitter.js';

const show = () => render(<main data-testid="row"><div data-testid="left" /><RoomSplitter /><div data-testid="right" /></main>);
const share = () => screen.getByTestId('row').style.getPropertyValue('--nnc-split');

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.dataset.testid === 'left' ? { left: 100, right: 700 } : { left: 716, right: 1100 }) as DOMRect;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('drags within the readable widths, remembers the share and resets on double click', () => {
  const view = show();
  const handle = screen.getByTestId('room-splitter');
  expect(handle).toHaveAttribute('role', 'separator');
  expect(share()).toBe('62%');
  const resized = vi.fn();
  window.addEventListener('resize', resized);
  fireEvent.pointerMove(handle, { clientX: 600 });
  expect(share()).toBe('62%');
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
  expect(document.body).toHaveAttribute('data-splitting');
  fireEvent.pointerMove(handle, { clientX: 600 });
  expect(share()).toBe('50%');
  expect(resized).toHaveBeenCalled();
  fireEvent.pointerMove(handle, { clientX: 0 });
  expect(share()).toBe('48%');
  fireEvent.pointerMove(handle, { clientX: 2000 });
  expect(parseFloat(share())).toBeCloseTo(65.6);
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(document.body).not.toHaveAttribute('data-splitting');
  view.unmount();
  show();
  expect(parseFloat(share())).toBeCloseTo(65.6);
  fireEvent.keyDown(screen.getByTestId('room-splitter'), { key: 'ArrowLeft' });
  expect(parseFloat(share())).toBeCloseTo(63.6);
  fireEvent.doubleClick(screen.getByTestId('room-splitter'));
  expect(share()).toBe('62%');
  expect(window.localStorage.getItem('nnc_room_split')).toBeNull();
  window.removeEventListener('resize', resized);
});
