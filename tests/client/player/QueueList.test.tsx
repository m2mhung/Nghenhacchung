import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueueList } from '../../../src/client/features/player/QueueList.js';
import type { TrackItem } from '../../../src/shared/types.js';

const ROW = 50;
const STEP = 56;
const track = (id: string): TrackItem => ({ id, title: `Song ${id}`, url: `https://x.test/${id}.mp3`, sourceType: 'html5' as TrackItem['sourceType'], addedBy: 'Lan', addedAt: 1 });
const queue = ['a', 'b', 'c', 'd'].map(track);
const order = () => screen.getAllByTestId(/^queue-item-/).map((row) => row.dataset.testid!.slice('queue-item-'.length)).join('');
const onMove = vi.fn<(id: string, to: number) => Promise<boolean>>();
const onPlay = vi.fn();

beforeEach(() => {
  onMove.mockReset().mockResolvedValue(true);
  onPlay.mockReset();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const rows = Array.from(document.querySelectorAll('[data-queue-row]'));
    const top = Math.max(0, rows.indexOf(this)) * STEP;
    return { top, height: ROW, bottom: top + ROW, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) };
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(items = queue, canControl = true) {
  const view = (next: TrackItem[]) => (
    <QueueList queue={next} canControl={canControl} onPlay={onPlay} onRemove={vi.fn()} onMove={onMove} />
  );
  const { rerender } = render(view(items));
  return (next: TrackItem[]) => rerender(view(next));
}

function press(target: HTMLElement, y: number, pointerType = 'mouse') {
  fireEvent.pointerDown(target, { button: 0, pointerId: 1, pointerType, clientY: y });
}
const drag = (y: number) => fireEvent.pointerMove(window, { pointerId: 1, clientY: y });
const drop = (y: number) => fireEvent.pointerUp(window, { pointerId: 1, clientY: y });

it('drags a song to another place and shows the new order at once', async () => {
  const update = show();
  press(screen.getByText('Song a'), 20);
  drag(20 + STEP * 2);
  expect(screen.getByTestId('queue-item-a')).toHaveAttribute('data-dragging', 'true');
  expect(screen.getByTestId('queue-drag-b')).toHaveTextContent('1');
  expect(screen.getByTestId('queue-drag-a')).toHaveTextContent('3');
  expect(onMove).not.toHaveBeenCalled();
  await act(async () => { drop(20 + STEP * 2); });
  expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 2);
  expect(order()).toBe('bcad');
  update(['b', 'c', 'a', 'd', 'e'].map(track));
  expect(order()).toBe('bcade');
});

it('goes back to the order of the room when the move is refused', async () => {
  onMove.mockResolvedValue(false);
  show();
  press(screen.getByText('Song d'), 190);
  drag(-200);
  await act(async () => { drop(-200); });
  expect(onMove).toHaveBeenCalledExactlyOnceWith('d', 0);
  expect(order()).toBe('abcd');
});

it('does nothing for a click, a small shake, Escape, or a queue that changed during the drag', async () => {
  const update = show();
  press(screen.getByText('Song a'), 20);
  drag(23);
  drop(23);
  press(screen.getByText('Song a'), 20);
  drag(150);
  fireEvent.keyDown(window, { key: 'Escape' });
  drop(150);
  press(screen.getByText('Song b'), 80);
  drag(190);
  update(queue.slice(1));
  await act(async () => { drop(190); });
  expect(onMove).not.toHaveBeenCalled();
  expect(document.querySelector('[data-dragging]')).toBeNull();
  press(screen.getByTestId('queue-play-b'), 20);
  drag(150);
  drop(150);
  fireEvent.click(screen.getByTestId('queue-play-b'));
  expect(onPlay).toHaveBeenCalledWith('b');
  expect(onMove).not.toHaveBeenCalled();
});

it('lets a finger scroll the page on the row and drag on the handle', async () => {
  show();
  press(screen.getByText('Song a'), 20, 'touch');
  drag(150);
  drop(150);
  expect(onMove).not.toHaveBeenCalled();
  press(screen.getByTestId('queue-drag-a'), 20, 'touch');
  drag(20 + STEP);
  await act(async () => { drop(20 + STEP); });
  expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 1);
});

it('moves with the arrow keys, keeps the focus and tells the new place', async () => {
  show();
  const handle = screen.getByTestId('queue-drag-b');
  handle.focus();
  await act(async () => { fireEvent.keyDown(handle, { key: 'ArrowDown' }); });
  expect(order()).toBe('acbd');
  expect(screen.getByTestId('queue-drag-b')).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent('Song b: 3/4');
  await act(async () => { fireEvent.keyDown(screen.getByTestId('queue-drag-b'), { key: 'ArrowDown' }); });
  await act(async () => { fireEvent.keyDown(screen.getByTestId('queue-drag-b'), { key: 'ArrowDown' }); });
  expect(onMove.mock.calls).toEqual([['b', 2], ['b', 3]]);
  expect(order()).toBe('acdb');
});

it('has no handles in a locked room or for a single song', () => {
  show(queue, false);
  expect(screen.queryByTestId('queue-drag-a')).toBeNull();
  press(screen.getByText('Song a'), 20);
  drag(150);
  drop(150);
  expect(onMove).not.toHaveBeenCalled();
  cleanup();
  show(queue.slice(0, 1));
  expect(screen.queryByTestId('queue-drag-a')).toBeNull();
});
