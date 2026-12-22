import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { createDefaultRoomWhiteboard } from '../../../src/shared/whiteboardEngine';
import { WhiteboardModal } from '../../../src/client/features/whiteboard';

const upsert = vi.fn(),
  close = vi.fn();
const room = {
  roomId: 'abc',
  participants: [{ userId: 'u', role: 'host' }],
  whiteboard: createDefaultRoomWhiteboard(),
};
vi.mock('../../../src/client/context/RoomContext.js', () => ({
  useRoom: () => ({
    room,
    userId: 'u',
    nickname: 'Lan',
    socket: { on: vi.fn(), off: vi.fn() },
    upsertWhiteboardElement: upsert,
  }),
}));
const id = (s: string) => screen.getByTestId('whiteboard-' + s);
const click = (s: string) => fireEvent.click(id(s));
const modal = <WhiteboardModal open onClose={close} />;
const open = () => click('color-picker-btn');
const saved = () => JSON.parse(localStorage.getItem('nnc_wb_recent_colors') || '[]');
function enter(value: string) {
  const input = id('custom-hex-input');
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => vi.fn() }) as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('keeps the ink controls together and preserves quick color indices', () => {
  render(modal);
  expect(id('tool-highlighter').nextElementSibling).toBe(id('color-picker-btn'));
  expect(id('color-picker-btn').textContent).toContain('Màu');
  expect(id('tool-pen').contains(id('pen-color-indicator'))).toBe(true);
  [
    '#f8fafc',
    '#fbbf24',
    '#38bdf8',
    '#34d399',
    '#f43f5e',
    '#a78bfa',
    '#fb923c',
    '#0f172a',
    '#ef4444',
    '#ec4899',
  ].forEach((hex, i) => {
    const chip = id('color-' + i);
    expect(chip.getAttribute('aria-label')).toBe(hex);
    click('color-' + i);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    for (const key of [
      'pen-color-indicator',
      'highlighter-color-indicator',
      'active-color-preview',
    ])
      expect(id(key).style.background).toBe(chip.querySelector('i')!.style.background);
  });
  for (const tool of ['eraser', 'pan', 'laser']) {
    click('tool-' + tool);
    click('color-2');
    expect(id('tool-pen').getAttribute('aria-pressed')).toBe('true');
  }
});
it('validates HEX and restores eight distinct custom inks after remount', () => {
  const view = render(modal);
  open();
  expect(id('color-popover').getAttribute('aria-label')).toBe('Chọn màu bút vẽ');
  expect(screen.getAllByTestId(/^whiteboard-popover-color-/)).toHaveLength(12);
  click('popover-color-11');
  expect((id('custom-color-input') as HTMLInputElement).value).toBe('#3b82f6');
  enter('#nope');
  expect(saved()).toEqual([]);
  enter('#F0a');
  expect(saved()).toEqual(['#ff00aa']);
  for (let i = 0; i < 9; i++) enter('12345' + i);
  enter('#123454');
  expect(saved()).toEqual([
    '#123454',
    '#123458',
    '#123457',
    '#123456',
    '#123455',
    '#123453',
    '#123452',
    '#123451',
  ]);
  view.unmount();
  render(modal);
  open();
  click('recent-color-0');
  expect((id('custom-color-input') as HTMLInputElement).value).toBe('#123454');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('whiteboard-color-popover')).toBeNull();
  expect(close).not.toHaveBeenCalled();
});
it('commits native and typed colors to ink, shapes and text on the first canvas press', () => {
  render(modal);
  open();
  fireEvent.change(id('custom-color-input'), { target: { value: '#123abc' } });
  expect(saved()).toEqual(['#123abc']);
  fireEvent.change(id('custom-hex-input'), { target: { value: '12abef' } });
  click('custom-color-apply-btn');
  expect(saved()[0]).toBe('#12abef');
  for (const tool of ['pen', 'highlighter', 'line', 'arrow', 'rect', 'ellipse', 'text']) {
    click('tool-' + tool);
    open();
    enter('#f0a');
    expect(id('tool-' + tool).getAttribute('aria-pressed')).toBe('true');
    const point = (x: number) => ({ pointerId: 1, pointerType: 'mouse', clientX: x, clientY: x });
    fireEvent.pointerDown(id('canvas'), point(10));
    expect(screen.queryByTestId('whiteboard-color-popover')).toBeNull();
    fireEvent.pointerMove(id('canvas'), point(50));
    fireEvent.pointerUp(id('canvas'), point(90));
    if (tool === 'text') {
      fireEvent.change(id('text-input'), { target: { value: 'Nhạc' } });
      fireEvent.keyDown(id('text-input'), { key: 'Enter' });
    }
    expect(upsert.mock.calls.at(-1)?.[0].element.color).toBe('#ff00aa');
    upsert.mockClear();
  }
});
