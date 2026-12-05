import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import type { ChatMessage, ReactionEvent, RoomSnapshot } from '../../../src/shared/types.js';

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id = 'socket-self';
  public connected = true;
  private listeners = new Map<string, Set<EventHandler>>();

  public emit = vi.fn((_event: string, ..._args: unknown[]) => this);

  public on = vi.fn((event: string, handler: EventHandler) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return this;
  });

  public off = vi.fn((event: string, handler?: EventHandler) => {
    if (!handler) {
      this.listeners.delete(event);
      return this;
    }
    this.listeners.get(event)?.delete(handler);
    return this;
  });

  public triggerServerEvent(event: string, payload: unknown): void {
    const handlers = Array.from(this.listeners.get(event) ?? []);
    for (const fn of handlers) {
      fn(payload);
    }
  }
}

function createRoomSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  const baseTime = new Date(2026, 11, 5, 21, 30, 0).getTime();
  return {
    roomId: 'phong-chill-01',
    name: 'Phòng của Minh',
    createdAt: baseTime,
    participants: [
      {
        socketId: 'socket-self',
        userId: 'user-self',
        nickname: 'Minh',
        joinedAt: baseTime,
        inVoice: false,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: 'socket-peer',
        userId: 'user-peer',
        nickname: 'Lan',
        joinedAt: baseTime + 1000,
        inVoice: true,
        isMuted: true,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      updatedAtServerMs: baseTime,
      playbackRate: 1,
    },
    messages: [
      {
        id: 'msg-sys-1',
        roomId: 'phong-chill-01',
        senderId: 'system',
        senderName: 'Hệ thống',
        text: 'Minh đã tham gia phòng nghe nhạc.',
        createdAt: baseTime,
        kind: 'system',
      },
      {
        id: 'msg-user-1',
        roomId: 'phong-chill-01',
        senderId: 'user-self',
        senderName: 'Minh',
        text: 'Chào Lan nhé!',
        createdAt: baseTime + 5000,
        kind: 'user',
      },
      {
        id: 'msg-user-2',
        roomId: 'phong-chill-01',
        senderId: 'user-peer',
        senderName: 'Lan',
        text: 'Mở bản lofi mưa Sài Gòn đi Minh!',
        createdAt: baseTime + 15000,
        kind: 'user',
      },
    ],
    activeTabStreamerSocketId: null,
    ...overrides,
  };
}

function renderCommsWithMockRoom(mockSocket: MockSocket, roomOverrides: Partial<RoomSnapshot> = {}) {
  const room = createRoomSnapshot(roomOverrides);
  const setAudioDuckingFactor = vi.fn();

  const ctxValue: RoomContextValue = {
    socket: mockSocket as unknown as TypedClientSocket,
    connected: true,
    reconnecting: false,
    roomId: room.roomId,
    userId: 'user-self',
    nickname: 'Minh',
    room,
    clockOffsetMs: 0,
    rttMs: 12,
    audioDuckingFactor: 1,
    setAudioDuckingFactor,
    joinRoom: vi.fn(),
    createRoom: vi.fn(),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
  };

  const view = render(
    <RoomContext.Provider value={ctxValue}>
      <CommsPanel />
    </RoomContext.Provider>
  );

  return { ...view, room, setAudioDuckingFactor, ctxValue };
}

describe('CommsPanel — Real-Time Text Chat, Participants Strip & Floating Emoji Reactions', () => {
  let mockSocket: MockSocket;

  beforeEach(() => {
    window.localStorage.clear();
    mockSocket = new MockSocket();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders participants strip with voice/mute indicators, system notices, and aligned self/peer messages with HH:mm timestamps', () => {
    renderCommsWithMockRoom(mockSocket);

    const participantsList = screen.getByTestId('participants-list');
    expect(participantsList).toHaveTextContent('Minh');
    expect(participantsList).toHaveTextContent('Lan');

    const lanChip = screen.getByTestId('participant-chip-socket-peer');
    expect(lanChip).toHaveAttribute('data-in-voice', 'true');
    expect(lanChip).toHaveAttribute('data-muted', 'true');
    expect(within(lanChip).getByText('Tắt mic')).toBeInTheDocument();

    const msgList = screen.getByTestId('chat-message-list');
    expect(msgList).toHaveTextContent('Minh đã tham gia phòng nghe nhạc.');
    expect(msgList).toHaveTextContent('Chào Lan nhé!');
    expect(msgList).toHaveTextContent('Mở bản lofi mưa Sài Gòn đi Minh!');
    expect(msgList).toHaveTextContent('21:30');

    const userBubbles = msgList.querySelectorAll('[data-message-kind="user"]');
    expect(userBubbles).toHaveLength(2);
    expect(userBubbles[0]).toHaveAttribute('data-message-self', 'true');
    expect(userBubbles[1]).toHaveAttribute('data-message-self', 'false');
  });

  it('sends messages via chat-input + Enter and chat-send-btn while preventing empty/whitespace messages', async () => {
    const user = userEvent.setup();
    renderCommsWithMockRoom(mockSocket, { messages: [] });

    const input = screen.getByTestId('chat-input') as HTMLInputElement;
    const sendBtn = screen.getByTestId('chat-send-btn');

    expect(sendBtn).toBeDisabled();

    // Whitespace-only input must not emit chat:send on Enter or click
    await user.type(input, '    {Enter}');
    expect(mockSocket.emit).not.toHaveBeenCalledWith('chat:send', expect.anything());

    // Type message and send via Enter
    await user.clear(input);
    await user.type(input, '  Giai điệu guitar hay quá!  {Enter}');
    expect(mockSocket.emit).toHaveBeenCalledWith('chat:send', {
      text: 'Giai điệu guitar hay quá!',
    });
    expect(input.value).toBe('');

    // Type another message and send via clicking chat-send-btn
    await user.type(input, 'Chuẩn bài buổi tối luôn');
    expect(sendBtn).not.toBeDisabled();
    await user.click(sendBtn);
    expect(mockSocket.emit).toHaveBeenCalledWith('chat:send', {
      text: 'Chuẩn bài buổi tối luôn',
    });
    expect(input.value).toBe('');
  });

  it('renders incoming real-time chat:message events without duplicates and auto-scrolls', () => {
    renderCommsWithMockRoom(mockSocket, { messages: [] });

    const msgList = screen.getByTestId('chat-message-list');
    expect(msgList).toHaveTextContent('Chưa có tin nhắn nào trong phòng.');

    const incoming: ChatMessage = {
      id: 'msg-live-99',
      roomId: 'phong-chill-01',
      senderId: 'user-peer',
      senderName: 'Lan',
      text: 'Nghe rõ nét ở cả hai bên rồi!',
      createdAt: new Date(2026, 11, 5, 22, 5, 0).getTime(),
      kind: 'user',
    };

    act(() => {
      mockSocket.triggerServerEvent('chat:message', incoming);
      // Duplicate broadcast with same id must be ignored
      mockSocket.triggerServerEvent('chat:message', incoming);
    });

    expect(msgList).toHaveTextContent('Nghe rõ nét ở cả hai bên rồi!');
    expect(msgList).toHaveTextContent('22:05');
    expect(msgList.querySelectorAll('[data-message-kind="user"]')).toHaveLength(1);
  });

  it('emits chat:react on quick reaction click and spawns animated floating emoji bubbles in ReactionOverlay', () => {
    vi.useFakeTimers();
    renderCommsWithMockRoom(mockSocket);

    const heartBtn = screen.getByTestId('reaction-btn-❤️');
    fireEvent.click(heartBtn);

    expect(mockSocket.emit).toHaveBeenCalledWith('chat:react', { emoji: '❤️' });

    const overlay = screen.getByTestId('reaction-overlay');
    expect(within(overlay).getAllByTestId('floating-reaction')).toHaveLength(1);
    expect(overlay).toHaveTextContent('❤️');

    // Incoming reaction from peer spawns a second floating bubble
    const peerReaction: ReactionEvent = {
      id: 'react-peer-1',
      roomId: 'phong-chill-01',
      senderId: 'user-peer',
      senderName: 'Lan',
      emoji: '🔥',
      createdAt: Date.now(),
    };

    act(() => {
      mockSocket.triggerServerEvent('chat:reaction', peerReaction);
    });

    expect(within(overlay).getAllByTestId('floating-reaction')).toHaveLength(2);
    expect(overlay).toHaveTextContent('🔥');
    expect(overlay).toHaveTextContent('Lan');

    // Bubbles automatically expire and clean up after animation completes
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(within(overlay).queryAllByTestId('floating-reaction')).toHaveLength(0);
  });
});
