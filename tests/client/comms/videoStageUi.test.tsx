import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VideoControls, VideoStageDock, type StudioVideo } from '../../../src/client/features/comms/VideoStageDock';

import { WhiteboardModal } from '../../../src/client/features/whiteboard';
import { createDefaultRoomWhiteboard } from '../../../src/shared/whiteboardEngine';

const room = { roomId: 'studio', participants: [{ userId: 'u', socketId: 'me', nickname: 'Lan', role: 'host' }],
  whiteboard: createDefaultRoomWhiteboard() };
const socket = { id: 'me', emit: vi.fn(), on: vi.fn(), off: vi.fn() };
vi.mock('../../../src/client/context/RoomContext.js', () => ({
  useRoom: () => ({ room, socket, userId: 'u', nickname: 'Lan' }),
}));

const get = screen.getByTestId;
const click = (id: string) => fireEvent.click(get(id));
const camera = { socketId: 'me', nickname: 'Lan', updatedAt: 1, facingMode: 'user' as const };
const share = { presenterSocketId: 'other', presenterName: 'Kim', mode: 'detail' as const, hasAudio: false, startedAt: 1 };
function fixture() {
  return {
    self: 'me', speakers: new Set(['me']), pin: null, setPin: vi.fn(), activeCameraCount: 1,
    videoState: { cameras: { me: camera }, screenShare: null, updatedAt: 1 },
    localCameraStream: {} as MediaStream, localScreenStream: null, remoteCameraStreams: {},
    remoteScreenStream: null, canUseCamera: true, canShareScreen: true, hasAnyActiveRoomVideo: true,
    facingMode: 'user', screenMode: 'detail', error: null,
    toggleCamera: vi.fn(), flipCamera: vi.fn(), toggleScreenShare: vi.fn(), setScreenShareMode: vi.fn(),
    startCamera: vi.fn(), stopCamera: vi.fn(), startScreenShare: vi.fn(), stopScreenShare: vi.fn(),
  } satisfies StudioVideo;
}
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('leaves the idle workspace empty', () => {
  const video = { ...fixture(), activeCameraCount: 0, videoState: { cameras: {}, screenShare: null, updatedAt: 0 } };
  expect(render(<VideoStageDock video={video} />).container.childElementCount).toBe(0);
});

it('controls capture without voice and dismisses the camera limit alert', () => {
  const video = { ...fixture(), localScreenStream: {} as MediaStream,
    error: 'Phòng đã đạt tối đa 6 webcam bật cùng lúc để giữ đường truyền mượt.' };
  render(<VideoControls video={video} />);
  click('toggle-camera-btn'); click('flip-camera-btn'); click('toggle-screen-share-btn'); click('screen-share-mode-toggle');
  for (const fn of [video.toggleCamera, video.flipCamera, video.toggleScreenShare]) expect(fn).toHaveBeenCalledOnce();
  expect(video.setScreenShareMode).toHaveBeenCalledWith('motion');
  expect(get('video-error-banner').textContent).toContain('6');
  fireEvent.click(screen.getByText('×'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('pins a speaker, unpins and suspends playback on collapse, background and offscreen', () => {
  let intersect!: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {}
    disconnect() {}
  });
  const v = fixture();
  const { rerender } = render(<VideoStageDock video={v} />);
  const tile = get('camera-tile-me') as HTMLVideoElement;
  expect(tile.muted).toBe(true);
  expect(get('video-pin-btn').className).toContain('ring-emerald');
  intersect([{ isIntersecting: false }]);
  expect(tile.pause).toHaveBeenCalledOnce();
  intersect([{ isIntersecting: true }]);
  expect(tile.play).toHaveBeenCalledTimes(2);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(tile.pause).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(tile.play).toHaveBeenCalledTimes(3);
  click('video-pin-btn');
  expect(v.setPin).toHaveBeenCalledWith('me');
  rerender(<VideoStageDock video={{ ...v, pin: 'me' }} />);
  get('pinned-camera-video'); get('video-fullscreen-btn'); get('video-bitrate-tier-badge');
  click('video-pin-btn');
  expect(v.setPin).toHaveBeenLastCalledWith(null);
  click('video-collapse-btn');
  expect(tile.srcObject).toBeNull();
  click('video-collapsed-bar');
  expect((get('camera-tile-me') as HTMLVideoElement).srcObject).toBe(v.localCameraStream);
});

it('keeps remote screen viewing available without broadcast support in both workspaces', () => {
  const v = fixture();
  const video = { ...v, canShareScreen: false, videoState: { ...v.videoState, screenShare: share },
    remoteScreenStream: { ...share, socketId: 'other', stream: {} as MediaStream } };
  const { rerender } = render(<><VideoControls video={video} /><VideoStageDock video={video} /></>);
  expect(get('toggle-screen-share-btn').hasAttribute('disabled')).toBe(true);
  expect((get('screen-share-video') as HTMLVideoElement).srcObject).toBe(video.remoteScreenStream.stream);
  rerender(<><VideoControls board video={video} /><VideoStageDock board video={video} /></>);
  get('whiteboard-video-strip'); get('screen-share-video');
  click('whiteboard-toggle-camera-btn');
  expect(v.toggleCamera).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('whiteboard-toggle-screen-btn')).toBeNull();
  click('video-collapse-btn'); get('video-collapsed-bar');
});

it('keeps the drawing canvas and split chat mounted while sharing and collapsing', () => {
  vi.stubGlobal('innerWidth', 1536);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => vi.fn() }) as CanvasRenderingContext2D);
  const video = { ...fixture(), pin: 'me' };
  const close = vi.fn();
  render(<WhiteboardModal open onClose={close} comms={{
    video, messages: [], onSendMessage: vi.fn(), onSendReaction: vi.fn(),
  }} />);
  const pinned = get('pinned-camera-video');
  click('video-zoom-3x');
  click('video-fullscreen-btn');
  expect(get('video-fullscreen-btn').textContent).toContain('Thoát Full');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  expect(get('video-zoom-viewport').dataset.fullView).toBe('false');
  expect(get('pinned-camera-video')).toBe(pinned);
  const canvas = get('whiteboard-canvas');
  const chat = get('whiteboard-chat-input');
  click('whiteboard-toggle-screen-btn');
  expect(video.toggleScreenShare).toHaveBeenCalledOnce();
  click('video-collapse-btn');
  expect(get('whiteboard-canvas')).toBe(canvas);
  expect(get('whiteboard-chat-input')).toBe(chat);
});

it('clamps pan across zoom steps and resets on target changes without replacing the feed', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const v = fixture();
  const video = { ...v, videoState: { ...v.videoState, screenShare: share } };
  const { rerender } = render(<VideoStageDock video={video} />);
  const feed = get('screen-share-video');
  const view = get('video-zoom-viewport');
  const transform = () => get('video-zoom-content').style.transform;
  for (const level of [1, 2, 3, 4]) {
    click('video-zoom-' + level + 'x');
    expect(transform()).toContain('scale(' + level + ')');
  }
  fireEvent.pointerDown(view, { clientX: 10, clientY: 10 });
  fireEvent.pointerMove(view, { clientX: 1000, clientY: -1000 });
  fireEvent.pointerUp(view);
  expect(transform()).toContain('480px, -270px');
  click('video-zoom-2x');
  expect(transform()).toContain('160px, -90px');
  expect(get('video-zoom-reset-pill').textContent).toContain('Đặt lại 1x');
  click('video-zoom-reset-pill');
  expect(transform()).toBe('translate3d(0px, 0px, 0) scale(1)');
  fireEvent.doubleClick(view);
  expect(view.dataset.zoom).toBe('2');
  fireEvent.doubleClick(view);
  expect(view.dataset.zoom).toBe('1');
  fireEvent.wheel(view, { deltaY: -1 });
  expect(view.dataset.zoom).toBe('1');
  fireEvent.wheel(view, { deltaY: -1, ctrlKey: true });
  expect(view.dataset.zoom).toBe('2');
  click('video-fullscreen-btn');
  expect(get('screen-share-video')).toBe(feed);
  fireEvent.wheel(view, { deltaY: -1 });
  expect(view.dataset.zoom).toBe('3');
  click('video-fullscreen-btn');
  expect(get('screen-share-video')).toBe(feed);
  rerender(<VideoStageDock video={{ ...video, pin: 'me' }} />);
  expect(view.dataset.zoom).toBe('1');
});
