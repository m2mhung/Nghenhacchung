import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App, extractRoomCodeFromInput } from '../../../src/client/App';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext';
import type { RoomSnapshot } from '../../../src/shared/types';

function createMockSocket(): TypedClientSocket {
  const emitter = {
    id: 'sock-host-1',
    connected: true,
    on: vi.fn().mockReturnThis(),
    off: vi.fn().mockReturnThis(),
    once: vi.fn().mockReturnThis(),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  return emitter as unknown as TypedClientSocket;
}

function createSampleRoom(roomId = 'phong-vinyl-01'): RoomSnapshot {
  return {
    roomId,
    name: 'Phòng nghe đêm mưa',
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
      {
        socketId: 'sock-guest-2',
        userId: 'u-lan',
        nickname: 'Lan',
        joinedAt: 1700000000500,
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [
      {
        id: 'track-1',
        url: '/demo-tracks/dem-mua-sai-gon.wav',
        title: 'Đêm Mưa Sài Gòn',
        artist: 'Acoustic Trio',
        sourceType: 'audio',
        durationSec: 16,
        addedBy: 'Minh',
        addedAt: 1700000001000,
      },
    ],
    playback: {
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      updatedAtServerMs: 1700000001000,
      playbackRate: 1,
    },
    messages: [
      {
        id: 'msg-1',
        roomId,
        senderId: 'u-lan',
        senderName: 'Lan',
        text: 'Mở bài acoustic chill đi Minh ơi!',
        createdAt: 1700000002000,
        kind: 'user',
      },
    ],
    activeTabStreamerSocketId: null,
  };
}

function buildContextValue(overrides: Partial<RoomContextValue> = {}): RoomContextValue {
  return {
    socket: createMockSocket(),
    connected: true,
    reconnecting: false,
    roomId: null,
    userId: 'u-minh',
    nickname: 'Minh',
    room: null,
    clockOffsetMs: 0,
    rttMs: 12,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn().mockResolvedValue({ ok: true, room: createSampleRoom() }),
    createRoom: vi
      .fn()
      .mockResolvedValue({ ok: true, roomId: 'phong-vinyl-01', room: createSampleRoom() }),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
    ...overrides,
  };
}

describe('App — Room Invite Onboarding & Studio Vinyl Lounge Layout', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', 'http://localhost:3000/');

    // Safe jsdom stubs for child PlayerWorkspace / CommsPanel media & fetch APIs
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      Promise.resolve()
    );
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, tracks: [] }),
    } as Response);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('extractRoomCodeFromInput', () => {
    it('extracts room code from plain code, #hash code, and full or relative ?room= invite URLs', () => {
      expect(extractRoomCodeFromInput('phong-ab12cd')).toBe('phong-ab12cd');
      expect(extractRoomCodeFromInput('  #phong-ab12cd  ')).toBe('phong-ab12cd');
      expect(extractRoomCodeFromInput('http://localhost:3000/?room=phong-ab12cd')).toBe(
        'phong-ab12cd'
      );
      expect(
        extractRoomCodeFromInput(
          'https://listen.trycloudflare.com/?utm_source=share&room=studio-lounge-99'
        )
      ).toBe('studio-lounge-99');
      expect(extractRoomCodeFromInput('/?room=phong-lan-07')).toBe('phong-lan-07');
      expect(extractRoomCodeFromInput('192.168.1.15:3000/?room=phong-noi-bo')).toBe(
        'phong-noi-bo'
      );
    });
  });

  describe('Landing & Invite-Link Onboarding', () => {
    it('reads ?room=<roomId> from window.location.search on mount and joins invited room with persisted nickname', async () => {
      window.history.replaceState({}, '', 'http://localhost:3000/?room=phong-moi-88');
      const joinRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, room: createSampleRoom('phong-moi-88') });
      const ctx = buildContextValue({ nickname: '', joinRoom });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      expect(screen.getByTestId('invited-room-code')).toHaveTextContent('#phong-moi-88');
      const submitBtn = screen.getByTestId('join-room-submit');
      expect(submitBtn).toHaveTextContent('Vào phòng phong-moi-88 & Bật âm thanh');

      const nickInput = screen.getByTestId('nickname-input');
      fireEvent.change(nickInput, { target: { value: 'Lan Acoustic' } });
      expect(window.localStorage.getItem('nnc_nickname')).toBe('Lan Acoustic');

      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(joinRoom).toHaveBeenCalledWith('phong-moi-88', 'Lan Acoustic');
      });
    });

    it('extracts room query param automatically when a full invite URL is pasted into room-code-input', async () => {
      const joinRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, room: createSampleRoom('phong-ab12cd') });
      const createRoom = vi.fn().mockResolvedValue({ ok: true, roomId: 'new-room' });
      const ctx = buildContextValue({ nickname: 'Minh', joinRoom, createRoom });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      expect(screen.getByTestId('create-room-btn')).toHaveTextContent('Tạo phòng nghe nhạc mới');

      const codeInput = screen.getByTestId('room-code-input');
      fireEvent.change(codeInput, {
        target: { value: 'https://chill.example.com/?room=phong-ab12cd&invite=1' },
      });

      fireEvent.click(screen.getByTestId('join-room-submit'));

      await waitFor(() => {
        expect(joinRoom).toHaveBeenCalledWith('phong-ab12cd', 'Minh');
      });
    });

    it('creates a new room immediately when clicking create-room-btn', async () => {
      const createRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, roomId: 'phong-moi-01', room: createSampleRoom('phong-moi-01') });
      const ctx = buildContextValue({ nickname: 'Hải', createRoom });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      fireEvent.click(screen.getByTestId('create-room-btn'));

      await waitFor(() => {
        expect(createRoom).toHaveBeenCalledWith('Hải');
      });
    });
  });

  describe('Active Room Header, Invite Link Clipboard & URL Sync', () => {
    it('syncs ?room= in URL, copies ${origin}/?room=${roomId} on copy-invite-btn click, and clears ?room= on leave', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const sampleRoom = createSampleRoom('phong-vinyl-01');
      const leaveRoom = vi.fn();
      const updateNickname = vi.fn();
      const ctx = buildContextValue({
        roomId: sampleRoom.roomId,
        room: sampleRoom,
        nickname: 'Minh',
        leaveRoom,
        updateNickname,
      });

      const { rerender } = render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      // URL synced to ?room=phong-vinyl-01
      expect(window.location.search).toBe('?room=phong-vinyl-01');

      // Header badges & listener count
      expect(screen.getByText('Nghe Nhạc Chung')).toBeInTheDocument();
      expect(screen.getByTestId('active-room-id')).toHaveTextContent('phong-vinyl-01');
      expect(screen.getByTestId('online-count')).toHaveTextContent('2');

      // Copy invite link writes exact URL & shows Vietnamese toast
      fireEvent.click(screen.getByTestId('copy-invite-btn'));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/?room=phong-vinyl-01`);
      });
      expect(screen.getByTestId('copy-invite-toast')).toHaveTextContent('Đã sao chép link mời!');

      // Inline nickname edit
      fireEvent.click(screen.getByTestId('edit-nickname-btn'));
      const editInput = screen.getByTestId('edit-nickname-input');
      fireEvent.change(editInput, { target: { value: 'Minh Vinyl' } });
      fireEvent.click(screen.getByTestId('save-nickname-btn'));
      expect(updateNickname).toHaveBeenCalledWith('Minh Vinyl');

      // Leave room clears ?room= query param
      fireEvent.click(screen.getByTestId('leave-room-btn'));
      expect(leaveRoom).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe('');

      rerender(
        <RoomContext.Provider value={{ ...ctx, room: null, roomId: null }}>
          <App />
        </RoomContext.Provider>
      );
      expect(window.location.search).toBe('');
    });

    it('displays amber reconnection banner when reconnecting without unmounting workspace panels', () => {
      const sampleRoom = createSampleRoom('phong-vinyl-01');
      const ctx = buildContextValue({
        roomId: sampleRoom.roomId,
        room: sampleRoom,
        connected: false,
        reconnecting: true,
      });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      expect(screen.getByTestId('reconnecting-banner')).toBeInTheDocument();
      expect(screen.getByTestId('player-workspace-pane').firstElementChild).not.toBeNull();
      expect(screen.getByTestId('comms-panel-pane').firstElementChild).not.toBeNull();
    });
  });

  describe('Responsive Mobile Tab Switch (Zero Unmount)', () => {
    it('toggles CSS display classes between mobile-tab-player and mobile-tab-comms while keeping BOTH PlayerWorkspace and CommsPanel continuously mounted', () => {
      const sampleRoom = createSampleRoom('phong-vinyl-01');
      const ctx = buildContextValue({
        roomId: sampleRoom.roomId,
        room: sampleRoom,
      });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      const playerTabBtn = screen.getByTestId('mobile-tab-player');
      const commsTabBtn = screen.getByTestId('mobile-tab-comms');
      expect(playerTabBtn).toHaveTextContent('🎵 Nghe nhạc');
      expect(commsTabBtn).toHaveTextContent('💬 Trò chuyện & Voice');

      const playerPane = screen.getByTestId('player-workspace-pane');
      const commsPane = screen.getByTestId('comms-panel-pane');

      const playerRootBefore = playerPane.firstElementChild;
      const commsRootBefore = commsPane.firstElementChild;
      expect(playerRootBefore).not.toBeNull();
      expect(commsRootBefore).not.toBeNull();

      // Default tab is player: player is block, comms is hidden on mobile (lg:block on desktop)
      expect(playerPane.className).toContain('block');
      expect(playerPane.className).not.toContain('hidden');
      expect(commsPane.className).toContain('hidden');
      expect(commsPane.className).toContain('lg:block');

      // Switch to Comms tab on mobile
      fireEvent.click(commsTabBtn);

      expect(commsPane.className).toContain('block');
      expect(commsPane.className).not.toContain('hidden');
      expect(playerPane.className).toContain('hidden');
      expect(playerPane.className).toContain('lg:block');

      // CRITICAL: Both child trees remain mounted in DOM with identical DOM node references!
      expect(document.body.contains(playerRootBefore)).toBe(true);
      expect(document.body.contains(commsRootBefore)).toBe(true);
      expect(playerPane.firstElementChild).toBe(playerRootBefore);
      expect(commsPane.firstElementChild).toBe(commsRootBefore);

      // Switch back to Player tab on mobile
      fireEvent.click(playerTabBtn);

      expect(playerPane.className).toContain('block');
      expect(playerPane.className).not.toContain('hidden');
      expect(commsPane.className).toContain('hidden');
      expect(commsPane.className).toContain('lg:block');
      expect(playerPane.firstElementChild).toBe(playerRootBefore);
      expect(commsPane.firstElementChild).toBe(commsRootBefore);
    });
  });

  describe('M5 PWA Wiring & Room Role Badges', () => {
    it('wires manifest & apple-touch-icon in index.html, renders InstallAppControl on beforeinstallprompt, and displays role badges + DJ toggle', async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
      expect(indexHtml).toContain('href="/manifest.webmanifest"');
      expect(indexHtml).toContain('href="/icons/apple-touch-icon.png"');
      expect(indexHtml).toContain('name="apple-mobile-web-app-capable"');

      const sampleRoom = createSampleRoom('phong-pwa-role');
      sampleRoom.participants[0].role = 'host';
      sampleRoom.participants[1].role = 'member';

      const setParticipantRole = vi.fn().mockResolvedValue({ ok: true });
      const ctx = buildContextValue({
        roomId: sampleRoom.roomId,
        room: sampleRoom,
        userId: 'u-minh',
        nickname: 'Minh',
        setParticipantRole,
      });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      // Host sees own role badge "Chủ phòng" and can promote Lan to DJ in CommsPanel
      expect(screen.getByTestId('my-role-badge')).toHaveTextContent('Chủ phòng');
      expect(screen.getByTestId('participant-role-sock-host-1')).toHaveTextContent('Chủ phòng');
      expect(screen.getByTestId('participant-role-sock-guest-2')).toHaveTextContent('Thành viên');

      const promoteBtn = screen.getByTestId('toggle-dj-btn-sock-guest-2');
      expect(promoteBtn).toHaveTextContent('+ DJ');
      fireEvent.click(promoteBtn);
      expect(setParticipantRole).toHaveBeenCalledWith('sock-guest-2', 'dj');

      // Simulate Chromium beforeinstallprompt -> pwa-install-btn appears in room header
      const promptSpy = vi.fn().mockResolvedValue(undefined);
      const bipEvent = Object.assign(
        new Event('beforeinstallprompt', { cancelable: true }),
        {
          prompt: promptSpy,
          userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
        }
      );
      await waitFor(() => {
        window.dispatchEvent(bipEvent);
        expect(screen.getByTestId('pwa-install-btn')).toHaveTextContent('Cài App');
      });
    });
  });
});
