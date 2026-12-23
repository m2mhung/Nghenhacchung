import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { App } from '../../../src/client/App';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext';
import type { RoomSnapshot } from '../../../src/shared/types';

let inVoice = true;

vi.mock('../../../src/client/features/comms/useVoiceChat.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/client/features/comms/useVoiceChat.js')>();
  return {
    ...original,
    useVoiceChat: () => ({
      ...original.useVoiceChat(),
      inVoice,
      voiceDspEnabled: true,
      voiceDspMode: 'wasm-worklet',
    }),
  };
});

function createMockSocket(): TypedClientSocket {
  return {
    id: 'sock-host-1',
    connected: true,
    on: vi.fn().mockReturnThis(),
    off: vi.fn().mockReturnThis(),
    once: vi.fn().mockReturnThis(),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as TypedClientSocket;
}

function createRoomSnapshot(roomId: string, name: string): RoomSnapshot {
  return {
    roomId,
    name,
    createdAt: 1700000000000,
    participants: [
      {
        socketId: 'sock-host-1',
        userId: 'u-minh',
        nickname: 'Minh',
        joinedAt: 1700000000100,
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      updatedAtServerMs: 1700000001000,
      playbackRate: 1,
    },
    messages: [],
    activeTabStreamerSocketId: null,
  };
}

function buildRoomCtx(room: RoomSnapshot): RoomContextValue {
  return {
    socket: createMockSocket(),
    connected: true,
    reconnecting: false,
    roomId: room.roomId,
    userId: 'u-minh',
    nickname: 'Minh',
    room,
    clockOffsetMs: 0,
    rttMs: 10,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn().mockResolvedValue({ ok: true, room }),
    createRoom: vi.fn().mockResolvedValue({ ok: true, roomId: room.roomId, room }),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
  };
}

describe('Active voice chat and room utilities', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', 'http://localhost:3000/');
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, tracks: [] }),
    } as Response);
  });

  afterEach(() => {
    inVoice = true;
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function renderRoom() {
    const room = createRoomSnapshot('123', 'Studio');
    const [host] = room.participants;
    room.participants = [host, ...['Ana', 'Sam'].map(nickname => ({
      ...host, nickname, socketId: nickname, userId: nickname, inVoice: true,
    }))];
    render(<RoomContext.Provider value={buildRoomCtx(room)}><App /></RoomContext.Provider>);
  }

  it('groups idle voice, mixer, broadcasts, workspace and minutes without duplicate actions', () => {
    inVoice = false;
    vi.stubGlobal('navigator', { userAgent: 'Desktop', mediaDevices: { getDisplayMedia: vi.fn() } });
    renderRoom();
    const group = (id: string, ...children: string[]) => {
      const row = screen.getByTestId(id);
      for (const child of children) expect(row).toContainElement(screen.getByTestId(child));
      return row;
    };
    expect(screen.getByTestId('comms-panel-header')).toBeVisible();
    expect(group('voice-primary-row', 'voice-join-btn', 'voice-dsp-toggle-btn')).toHaveClass('flex-nowrap');
    expect(group('voice-mixer-row', 'voice-volume-slider', 'auto-duck-toggle')).toHaveClass('sm:flex-nowrap');
    group('comms-tools', 'comms-media-row', 'comms-workspace-row', 'meeting-record-toggle-btn',
      'meeting-open-modal-btn', 'meeting-livestream-record-btn');
    group('comms-media-row', 'toggle-camera-btn', 'toggle-screen-share-btn', 'share-tab-audio-btn');
    const workspace = screen.getByTestId('comms-workspace-row');
    expect(workspace).toHaveTextContent('Bảng trắng');
    expect(workspace).toHaveTextContent('Kho file');
  });

  it('reserves chat space below three participants, WASM voice and meeting controls', () => {
    renderRoom();
    const panel = screen.getByTestId('comms-panel');
    expect(panel).toHaveClass('min-h-full');
    expect(panel).not.toHaveClass('h-full');
    expect(panel).not.toHaveClass('overflow-hidden');
    expect(screen.getByTestId('online-count')).toHaveTextContent('3');
    const controls = screen.getByTestId('voice-mute-btn').parentElement;
    expect(controls).toHaveClass('grid-cols-3');
    expect(controls).toContainElement(screen.getByTestId('voice-deafen-btn'));
    expect(controls).toContainElement(screen.getByTestId('voice-dsp-toggle-btn'));
    expect(screen.getByTestId('voice-dsp-status')).toBeVisible();
    expect(screen.getByTestId('voice-dsp-status')).toHaveTextContent('Rust WASM');
    expect(screen.getByTestId('meeting-open-modal-btn')).toBeVisible();
    const list = screen.getByTestId('chat-message-list');
    expect(list.parentElement).toHaveClass('min-h-[210px]', 'sm:min-h-[220px]');
    expect(list).toHaveClass('min-h-[120px]');
    expect(list).toBeVisible();
    expect(screen.getAllByTestId(/^reaction-btn-/)[0]).toBeVisible();
    expect(screen.getByTestId('chat-input')).toBeVisible();
    expect(screen.getByTestId('chat-send-btn')).toBeVisible();
  });

  it('keeps one set of utilities mounted and allows interaction in the timer portal', () => {
    renderRoom();
    const header = screen.getByTestId('room-header-controls');
    const button = screen.getByTestId('room-utilities-menu-btn');
    const panel = screen.getByTestId('room-utilities-popover');
    expect(header).toHaveClass('sm:flex-nowrap');
    expect(panel.parentElement).toBe(header);
    expect(panel).toHaveClass('sm:hidden');
    const timer = screen.getByTestId('sleep-timer-btn');
    expect(panel).toContainElement(screen.getByTestId('wake-lock-toggle'));
    fireEvent.click(button);
    expect(panel).toHaveClass('sm:flex');
    fireEvent.click(button);
    expect(panel).toHaveClass('sm:hidden');
    fireEvent.click(button);
    fireEvent.click(timer);
    const portal = screen.getByTestId('sleep-timer-popover');
    expect(panel).not.toContainElement(portal);
    fireEvent.click(portal);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(panel).toHaveClass('sm:hidden');
    fireEvent.click(button);
    fireEvent.click(document.body);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('sleep-timer-btn')).toBe(timer);
  });
});
