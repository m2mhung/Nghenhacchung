import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { createDefaultRoomWhiteboard } from '../../../src/shared/whiteboardEngine';
import {
  WhiteboardModal,
  WhiteboardRoom,
  hitTestCanvasElement,
} from '../../../src/client/features/whiteboard';
import type {
  WhiteboardElement,
  WhiteboardStickyElement,
  ParticipantRole,
} from '../../../src/shared/types';
const b = createDefaultRoomWhiteboard(),
  page = b.pages[0];
const upsert = vi.fn(),
  remove = vi.fn(),
  vote = vi.fn(),
  resolve = vi.fn(),
  config = vi.fn(),
  minutes = vi.fn(),
  add = vi.fn(),
  select = vi.fn(),
  on = vi.fn();
const member = { userId: 'u', role: 'host' as ParticipantRole };
const room = { roomId: 'abc', participants: [member], whiteboard: b };
vi.mock('../../../src/client/context/RoomContext.js', () => ({
  useRoom: () => ({
    room,
    userId: 'u',
    nickname: 'Lan',
    socket: { on, off: vi.fn() },
    upsertWhiteboardElement: upsert,
    deleteWhiteboardElement: remove,
    voteWhiteboardSticky: vote,
    resolveWhiteboardSticky: resolve,
    setWhiteboardConfig: config,
    addMeetingTranscriptEntry: minutes,
    addWhiteboardPage: add,
    selectWhiteboardPage: select,
  }),
}));
const id = (s: string) => screen.getByTestId('whiteboard-' + s),
  click = (s: string) => fireEvent.click(id(s));
const modal = <WhiteboardModal open onClose={() => {}} />;
const last = (): WhiteboardElement => upsert.mock.calls.at(-1)![0].element;
function pointer(event: string, x: number, pointerType = 'mouse', pointerId = 1, extra = {}) {
  const ev = new PointerEvent('pointer' + event, {
    pointerId,
    pointerType,
    clientX: x,
    clientY: x,
    bubbles: true,
    pressure: 0.3,
    ...extra,
  });
  Object.defineProperty(ev, 'getCoalescedEvents', {
    value: () => (event === 'move' ? [{ clientX: x - 5, clientY: x - 4, pressure: 0.8 }] : []),
  });
  fireEvent(id('canvas'), ev);
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  page.elements = [];
  b.pages = [page];
  b.locked = b.isShared = false;
  member.role = 'host';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => vi.fn() }) as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('throttles live ink, cancels a streamed stroke on pinch and commits only finished ink', () => {
  vi.useFakeTimers();
  render(modal);
  pointer('down', 1, 'touch');
  pointer('move', 12, 'touch');
  expect(upsert).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(85));
  pointer('move', 20, 'touch');
  pointer('move', 25, 'touch');
  expect(upsert).toHaveBeenCalledTimes(1);
  pointer('down', 45, 'touch', 2);
  expect(remove).toHaveBeenCalledWith({ pageId: page.id, elementId: last().id });
  pointer('up', 45, 'touch', 2);
  pointer('up', 25, 'touch');
  expect(upsert).toHaveBeenCalledTimes(1);
  click('tool-highlighter');
  pointer('down', 10);
  pointer('up', 32);
  expect(last()).toMatchObject({ mode: 'highlighter', opacity: 0.36 });
});
it('samples pressure, rejects palms and preserves mouse and two-finger gestures', () => {
  render(modal);
  pointer('down', 1, 'pen');
  pointer('move', 20, 'pen');
  pointer('down', 15, 'touch', 2);
  pointer('up', 15, 'touch', 2);
  pointer('up', 30, 'pen');
  expect(last()).toMatchObject({
    kind: 'stroke',
    points: expect.arrayContaining([{ x: 15, y: 16, p: 0.8 }]),
  });
  upsert.mockClear();
  pointer('down', 4, 'touch');
  pointer('up', 7, 'touch');
  expect(upsert).not.toHaveBeenCalled();
  click('pen-only-toggle');
  expect(localStorage.getItem('nnc_wb_pen_only')).toBe('true');
  pointer('down', 10, 'touch');
  pointer('down', 30, 'touch', 2);
  pointer('move', 50, 'touch', 2);
  expect(id('zoom-reset').textContent).toBe('200%');
  pointer('up', 50, 'touch', 2);
  pointer('up', 10, 'touch');
  expect(upsert).not.toHaveBeenCalled();
  click('zoom-reset');
  pointer('down', 1);
  pointer('up', 20);
  expect(last()).toMatchObject({
    kind: 'stroke',
    points: [
      { x: 1, y: 1 },
      { x: 20, y: 20 },
    ],
  });
});
it('draws touch ink, shapes, labels and deletes hit elements with pen eraser', () => {
  render(modal);
  pointer('down', 2, 'touch');
  pointer('up', 12, 'touch');
  expect(last().kind).toBe('stroke');
  for (const shape of ['line', 'arrow', 'rect', 'ellipse']) {
    click('tool-' + shape);
    pointer('down', 10);
    pointer('up', 110);
    expect(last()).toMatchObject({ kind: 'shape', shape, x1: 10, y2: 110 });
    expect(
      hitTestCanvasElement([last()], 60, shape === 'rect' || shape === 'ellipse' ? 10 : 60)?.id,
    ).toBe(last().id);
  }
  click('tool-text');
  pointer('down', 10);
  fireEvent.change(id('text-input'), { target: { value: 'Nhạc' } });
  fireEvent.keyDown(id('text-input'), { key: 'Enter' });
  expect(last()).toMatchObject({ kind: 'text', text: 'Nhạc' });
  page.elements = [last()];
  pointer('down', 15, 'pen', 5, { button: 5 });
  expect(remove).toHaveBeenCalledWith({ pageId: page.id, elementId: last().id });
});
it('creates, moves, votes, answers, exports, pushes minutes and switches pages', async () => {
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png,ok');
  b.pages.push({ ...page, id: 'second' });
  const view = render(modal);
  expect(id('modal').parentElement).toBe(document.body);
  expect(id('modal').getAttribute('aria-modal')).toBe('true');
  for (const category of ['idea', 'opinion', 'question']) {
    click('add-sticky-' + category);
    fireEvent.change(id('sticky-input'), { target: { value: 'Bài hát?' } });
    click('sticky-submit');
    expect(last()).toMatchObject({ kind: 'sticky', category });
  }
  const card = last() as WhiteboardStickyElement;
  page.elements = [card];
  view.rerender(<WhiteboardModal open onClose={() => {}} />);
  const handle = id('sticky-card').querySelector('strong')!;
  fireEvent.pointerDown(handle, { clientX: 5, clientY: 5 });
  fireEvent.pointerMove(handle, { clientX: 25, clientY: 15 });
  fireEvent.pointerUp(handle, { clientX: 25, clientY: 15 });
  expect(last()).toMatchObject({ x: card.x + 20, y: card.y + 10 });
  click('sticky-vote-btn');
  expect(vote).toHaveBeenCalledWith({ pageId: page.id, elementId: card.id });
  click('sticky-resolve-btn');
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ resolved: true }));
  fireEvent.change(id('sticky-answer-input'), { target: { value: 'Acoustic' } });
  click('sticky-answer-save');
  expect(resolve).toHaveBeenLastCalledWith(
    expect.objectContaining({ answer: 'Acoustic', resolved: true }),
  );
  click('export-png-btn');
  expect(download).toHaveBeenCalled();
  minutes.mockResolvedValue({ ok: true });
  await act(async () => {
    click('push-to-minutes-btn');
  });
  expect(minutes).toHaveBeenCalledWith({
    source: 'manual',
    text: expect.stringContaining('Bài hát?'),
  });
  click('add-page-btn');
  click('page-tab-1');
  expect(add).toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith('second');
  click('lock-toggle');
  expect(config).toHaveBeenCalledWith({ locked: true });
});
it('keeps voting and laser cursors available during a locked presentation', () => {
  vi.useFakeTimers();
  member.role = 'member';
  b.locked = true;
  page.elements = [
    {
      kind: 'sticky',
      category: 'idea',
      authorId: 'other',
      id: 'one',
      text: 'test',
      votes: [],
      resolved: false,
      x: 0,
      y: 0,
      width: 264,
      height: 240,
      authorName: 'An',
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  render(modal);
  expect(id('locked-banner')).toBeTruthy();
  click('sticky-vote-btn');
  expect(vote).toHaveBeenCalled();
  pointer('down', 1);
  pointer('up', 20);
  expect(upsert).not.toHaveBeenCalled();
  act(() =>
    on.mock.calls.find(([k]) => k === 'whiteboard:cursor')![1]({
      pageId: page.id,
      userId: 'other',
      nickname: 'An',
      tool: 'laser',
      x: 1,
      y: 2,
    }),
  );
  expect(id('remote-cursor').textContent).toBe('An');
  act(() => vi.advanceTimersByTime(6000));
  expect(screen.queryByTestId('whiteboard-remote-cursor')).toBeNull();
});
it('minimizes only this share and reopens on a new share', () => {
  b.isShared = true;
  b.sharedAt = 1;
  const view = render(<WhiteboardRoom />);
  click('close-btn');
  expect(id('live-shared-banner')).toBeTruthy();
  click('live-shared-banner');
  click('close-btn');
  view.rerender(<WhiteboardRoom />);
  expect(screen.queryByRole('dialog')).toBeNull();
  b.sharedAt = 2;
  view.rerender(<WhiteboardRoom />);
  expect(id('modal')).toBeTruthy();
});
