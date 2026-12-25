import React from 'react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  App,
  extractRoomCodeFromInput,
  readInviteRoomFromLocation,
  readInviteRoomFromPathname,
  readInviteRoomFromSearch,
} from '../../../src/client/App';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext';
import type { ChatMessage, RoomSnapshot } from '../../../src/shared/types';
import { ROOM_LAYOUT_STORAGE_KEY, resetRoomLayoutForTests, setRoomLayout } from '../../../src/client/features/living-room/layoutStore';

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

  describe('extractRoomCodeFromInput & location room parsers', () => {
    it('extracts room code from short r-xxx, #hash, /r-xxx path links, bare hosts, and legacy ?room= URLs', () => {
      expect(extractRoomCodeFromInput('r-7k2')).toBe('r-7k2');
      expect(extractRoomCodeFromInput('  #r-7k2  ')).toBe('r-7k2');
      expect(extractRoomCodeFromInput('/r-7k2')).toBe('r-7k2');
      expect(extractRoomCodeFromInput('https://nghenhacchung.vercel.app/r-7k2')).toBe('r-7k2');
      expect(extractRoomCodeFromInput('http://localhost:3000/r-7k2?transport=p2p-local')).toBe(
        'r-7k2'
      );
      expect(extractRoomCodeFromInput('nghenhacchung.vercel.app/r-7k2')).toBe('r-7k2');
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
      expect(extractRoomCodeFromInput('/?room=r-7k2')).toBe('r-7k2');
      expect(extractRoomCodeFromInput('192.168.1.15:3000/?room=phong-noi-bo')).toBe(
        'phong-noi-bo'
      );
    });

    it('reads single-segment room slugs from pathname while rejecting reserved routes and static files', () => {
      expect(readInviteRoomFromPathname('/r-7k2')).toBe('r-7k2');
      expect(readInviteRoomFromPathname('/phong-moi-88/')).toBe('phong-moi-88');
      expect(readInviteRoomFromPathname('/')).toBe('');
      expect(readInviteRoomFromPathname('/api')).toBe('');
      expect(readInviteRoomFromPathname('/API')).toBe('');
      expect(readInviteRoomFromPathname('/assets')).toBe('');
      expect(readInviteRoomFromPathname('/demo-tracks')).toBe('');
      expect(readInviteRoomFromPathname('/icons')).toBe('');
      expect(readInviteRoomFromPathname('/uploads')).toBe('');
      expect(readInviteRoomFromPathname('/socket.io')).toBe('');
      expect(readInviteRoomFromPathname('/sw.js')).toBe('');
      expect(readInviteRoomFromPathname('/manifest.webmanifest')).toBe('');
      expect(readInviteRoomFromPathname('/index.html')).toBe('');
      expect(readInviteRoomFromPathname('/favicon.ico')).toBe('');
      expect(readInviteRoomFromPathname('/robots.txt')).toBe('');
      expect(readInviteRoomFromPathname('/track.wav')).toBe('');
      expect(readInviteRoomFromPathname('/r-7k2/extra')).toBe('');

      expect(readInviteRoomFromSearch('?room=phong-moi-88')).toBe('phong-moi-88');
      expect(
        readInviteRoomFromLocation({ pathname: '/r-7k2', search: '?transport=p2p-local' })
      ).toBe('r-7k2');
      expect(
        readInviteRoomFromLocation({ pathname: '/', search: '?room=phong-moi-88' })
      ).toBe('phong-moi-88');
    });
  });

  describe('Landing & Invite-Link Onboarding', () => {
    it('reads short /r-7k2 from window.location.pathname on mount and joins invited room', async () => {
      window.history.replaceState({}, '', 'http://localhost:3000/r-7k2?transport=p2p-local');
      const joinRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, room: createSampleRoom('r-7k2') });
      const ctx = buildContextValue({ nickname: 'Minh', joinRoom });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      expect(screen.getByTestId('invited-room-code')).toHaveTextContent('#r-7k2');
      const submitBtn = screen.getByTestId('join-room-submit');
      expect(submitBtn).toHaveTextContent('Vào phòng r-7k2 & Bật âm thanh');

      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(joinRoom).toHaveBeenCalledWith('r-7k2', 'Minh');
      });
    });

    it('preserves legacy ?room=<roomId> from window.location.search on mount and joins invited room with persisted nickname', async () => {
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

    it('extracts room code automatically when a short /r-xxx or legacy ?room= invite URL is pasted into room-code-input', async () => {
      const joinRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, room: createSampleRoom('r-7k2') });
      const createRoom = vi.fn().mockResolvedValue({ ok: true, roomId: 'r-9x3' });
      const ctx = buildContextValue({ nickname: 'Minh', joinRoom, createRoom });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      expect(screen.getByTestId('create-room-btn')).toHaveTextContent('Tạo phòng nghe nhạc mới');

      const codeInput = screen.getByTestId('room-code-input');
      expect(codeInput).toHaveAttribute('placeholder', 'Mã phòng hoặc link mời');
      fireEvent.change(codeInput, {
        target: { value: 'https://nghenhacchung.vercel.app/r-7k2' },
      });

      fireEvent.click(screen.getByTestId('join-room-submit'));

      await waitFor(() => {
        expect(joinRoom).toHaveBeenCalledWith('r-7k2', 'Minh');
      });
    });

    it('creates a new room immediately when clicking create-room-btn', async () => {
      const createRoom = vi
        .fn()
        .mockResolvedValue({ ok: true, roomId: 'r-m4p', room: createSampleRoom('r-m4p') });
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
    it('syncs /<roomId> in pathname (clearing ?room= while preserving other params), copies ${origin}/${roomId} on copy-invite-btn click, and resets pathname to / on leave', async () => {
      window.history.replaceState(
        {},
        '',
        'http://localhost:3000/?room=r-7k2&transport=p2p-local'
      );
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const sampleRoom = createSampleRoom('r-7k2');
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

      // URL synced to /r-7k2 with redundant ?room= deleted and ?transport=p2p-local preserved
      expect(window.location.pathname).toBe('/r-7k2');
      expect(window.location.search).toBe('?transport=p2p-local');

      // Header badges & listener count (redundant room.name / 'Phòng nghe #...' subtitle removed per T-21)
      expect(screen.getByText('Nghe Nhạc Chung')).toBeInTheDocument();
      expect(screen.getByTestId('active-room-id')).toHaveTextContent('r-7k2');
      expect(screen.queryByText('Phòng nghe đêm mưa')).toBeNull();
      expect(screen.queryByText(/Phòng nghe #/i)).toBeNull();
      expect(screen.getByTestId('online-count')).toHaveTextContent('2');
      expect(screen.getByTestId('active-room-footer').className).toContain('hidden');
      expect(screen.getByTestId('active-room-footer').className).toContain('sm:block');

      // Copy invite link writes exact ultra-short URL & shows Vietnamese toast
      fireEvent.click(screen.getByTestId('copy-invite-btn'));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/r-7k2`);
      });
      expect(screen.getByTestId('copy-invite-toast')).toHaveTextContent('Đã sao chép link mời!');

      // Inline nickname edit
      fireEvent.click(screen.getByTestId('edit-nickname-btn'));
      const editInput = screen.getByTestId('edit-nickname-input');
      fireEvent.change(editInput, { target: { value: 'Minh Vinyl' } });
      fireEvent.click(screen.getByTestId('save-nickname-btn'));
      expect(updateNickname).toHaveBeenCalledWith('Minh Vinyl');

      // Leave room resets pathname to / while preserving non-room query params
      fireEvent.click(screen.getByTestId('leave-room-btn'));
      expect(leaveRoom).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?transport=p2p-local');

      rerender(
        <RoomContext.Provider value={{ ...ctx, room: null, roomId: null }}>
          <App />
        </RoomContext.Provider>
      );
      expect(window.location.pathname).toBe('/');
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
    it('changes to the living room and back without unmounting the player or the chat, and leaves the theme alone', () => {
      resetRoomLayoutForTests();
      const inRoom = buildContextValue({ roomId: 'phong-vinyl-01', room: createSampleRoom() });
      const ui = (value: RoomContextValue) => (
        <RoomContext.Provider value={value}>
          <App />
        </RoomContext.Provider>
      );
      const { rerender } = render(ui(inRoom));
      const html = document.documentElement;
      const theme = html.dataset.theme;
      const panes = ['player-workspace-pane', 'comms-panel-pane', 'player-adapter-stage', 'comms-panel'];
      const before = panes.map((id) => screen.getByTestId(id));
      expect(screen.queryByTestId('living-room')).toBeNull();
      expect(html).not.toHaveAttribute('data-room-layout');

      fireEvent.click(screen.getByTestId('theme-picker-btn'));
      fireEvent.click(screen.getByTestId('room-layout-living'));
      expect(window.localStorage.getItem(ROOM_LAYOUT_STORAGE_KEY)).toBe('living');
      expect(html).toHaveAttribute('data-room-layout', 'living');
      expect(screen.getByTestId('living-room')).toBeInTheDocument();
      expect(panes.map((id) => screen.getByTestId(id))).toEqual(before);
      panes.forEach((id, i) => expect(screen.getByTestId(id), id).toBe(before[i]));
      for (const gone of ['mobile-tab-player', 'active-room-footer']) expect(screen.queryByTestId(gone)).toBeNull();

      const chat = screen.getByTestId('comms-panel-pane');
      expect(chat).toHaveAttribute('data-open', 'false');
      fireEvent.click(screen.getByTestId('living-open-chat'));
      expect(chat).toHaveAttribute('data-open', 'true');
      expect(screen.getByTestId('player-workspace-pane')).toHaveAttribute('data-open', 'false');
      fireEvent.click(screen.getByTestId('living-close-panel'));
      expect(chat).toHaveAttribute('data-open', 'false');

      // The first screen has the ordinary look, whatever the room looks like.
      rerender(ui(buildContextValue()));
      expect(html).not.toHaveAttribute('data-room-layout');
      expect(html.dataset.theme).toBe(theme);
      expect(screen.getByTestId('quick-layout-living')).toHaveAttribute('aria-checked', 'true');
      rerender(ui(inRoom));
      expect(html).toHaveAttribute('data-room-layout', 'living');

      act(() => setRoomLayout('classic'));
      expect(html).not.toHaveAttribute('data-room-layout');
      expect(screen.getByTestId('mobile-tab-player')).toBeInTheDocument();
    });

    it('counts unread messages in the living room until the chat panel is opened', () => {
      window.localStorage.setItem(ROOM_LAYOUT_STORAGE_KEY, 'living');
      resetRoomLayoutForTests();
      const room = createSampleRoom();
      const ui = (messages: ChatMessage[]) => (
        <RoomContext.Provider value={buildContextValue({ roomId: room.roomId, room: { ...room, messages } })}>
          <App />
        </RoomContext.Provider>
      );
      const { rerender } = render(ui(room.messages));
      expect(screen.queryByText('1 tin mới')).toBeNull();
      const next = [...room.messages, { ...room.messages[0], id: 'msg-2', text: 'Hay quá' }];
      rerender(ui(next));
      expect(screen.getByLabelText('1 tin mới')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('living-open-chat'));
      expect(screen.queryByLabelText('1 tin mới')).toBeNull();
      act(() => setRoomLayout('classic'));
    });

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

  describe('Mobile Unread Chat Message Counter Badge & Tab-Reveal Auto-Scroll (T-12)', () => {
    it('hides badge initially at 0 (seeding pre-existing & system join notices), increments 1 -> 2 -> 99+ only on peer user messages while on non-comms tab, ignores self/system messages, and resets to 0 on opening mobile-tab-comms without unmounting', () => {
      const initialRoom = createSampleRoom('phong-unread-01');
      initialRoom.messages = [
        {
          id: 'seed-sys-1',
          roomId: 'phong-unread-01',
          senderId: 'system',
          senderName: 'Hệ thống',
          text: 'Minh đã tham gia phòng nghe nhạc.',
          createdAt: 1700000001000,
          kind: 'system',
        },
        ...initialRoom.messages,
      ];

      const ctx = buildContextValue({
        roomId: initialRoom.roomId,
        room: initialRoom,
        userId: 'u-minh',
        nickname: 'Minh',
      });

      const { rerender } = render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      const playerPane = screen.getByTestId('player-workspace-pane');
      const commsPane = screen.getByTestId('comms-panel-pane');
      const playerRootBefore = playerPane.firstElementChild;
      const commsRootBefore = commsPane.firstElementChild;

      // 1. Pre-existing history and system join notice are seeded -> badge is hidden (null)
      expect(screen.getByTestId('mobile-tab-player')).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();

      // 2. Incoming system notice & self messages (matching userId or socket.id) MUST NOT increment badge
      const ignoredMessages: ChatMessage[] = [
        ...initialRoom.messages,
        {
          id: 'sys-join-2',
          roomId: 'phong-unread-01',
          senderId: 'system',
          senderName: 'Hệ thống',
          text: 'Hải đã tham gia phòng nghe nhạc.',
          createdAt: 1700000003000,
          kind: 'system',
        },
        {
          id: 'self-by-userid',
          roomId: 'phong-unread-01',
          senderId: 'u-minh',
          senderName: 'Minh',
          text: 'Mình vừa bật bài mới nhé!',
          createdAt: 1700000003100,
          kind: 'user',
        },
        {
          id: 'self-by-socketid',
          roomId: 'phong-unread-01',
          senderId: 'sock-host-1',
          senderName: 'Minh',
          text: 'Nghe rõ không mọi người?',
          createdAt: 1700000003200,
          kind: 'user',
        },
      ];

      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            room: { ...initialRoom, messages: ignoredMessages },
          }}
        >
          <App />
        </RoomContext.Provider>
      );
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();

      // 3. First peer user message while on mobile-tab-player -> badge shows "1"
      const withOnePeerMsg: ChatMessage[] = [
        ...ignoredMessages,
        {
          id: 'peer-msg-1',
          roomId: 'phong-unread-01',
          senderId: 'u-lan',
          senderName: 'Lan',
          text: 'Bài acoustic này chill quá Minh ơi!',
          createdAt: 1700000004000,
          kind: 'user',
        },
      ];

      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            room: { ...initialRoom, messages: withOnePeerMsg },
          }}
        >
          <App />
        </RoomContext.Provider>
      );

      const badgeAfter1 = screen.getByTestId('mobile-comms-unread-badge');
      expect(badgeAfter1).toHaveTextContent('1');
      expect(badgeAfter1).toHaveAttribute('data-unread-count', '1');
      expect(badgeAfter1).toHaveAttribute('aria-label', '1 tin nhắn chưa đọc');

      // 4. Second peer user message -> badge shows "2"
      const withTwoPeerMsgs: ChatMessage[] = [
        ...withOnePeerMsg,
        {
          id: 'peer-msg-2',
          roomId: 'phong-unread-01',
          senderId: 'u-lan',
          senderName: 'Lan',
          text: 'Cho thêm bài Lofi Chiều Cuối Tuần vào hàng chờ nhé!',
          createdAt: 1700000004500,
          kind: 'user',
        },
      ];

      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            room: { ...initialRoom, messages: withTwoPeerMsgs },
          }}
        >
          <App />
        </RoomContext.Provider>
      );

      const badgeAfter2 = screen.getByTestId('mobile-comms-unread-badge');
      expect(badgeAfter2).toHaveTextContent('2');
      expect(badgeAfter2).toHaveAttribute('data-unread-count', '2');
      expect(badgeAfter2).toHaveAttribute('aria-label', '2 tin nhắn chưa đọc');

      // 5. Clicking mobile-tab-comms immediately resets unreadChatCount to 0 & hides badge WITHOUT unmounting
      fireEvent.click(screen.getByTestId('mobile-tab-comms'));
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();
      expect(playerPane.firstElementChild).toBe(playerRootBefore);
      expect(commsPane.firstElementChild).toBe(commsRootBefore);

      // Peer message arriving WHILE user is actively viewing mobile-tab-comms stays read (0)
      const whileOnCommsMsgs: ChatMessage[] = [
        ...withTwoPeerMsgs,
        {
          id: 'peer-msg-while-open',
          roomId: 'phong-unread-01',
          senderId: 'u-lan',
          senderName: 'Lan',
          text: 'Đang xem chung tab chat luôn nè!',
          createdAt: 1700000005000,
          kind: 'user',
        },
      ];
      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            room: { ...initialRoom, messages: whileOnCommsMsgs },
          }}
        >
          <App />
        </RoomContext.Provider>
      );
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();

      // Switch back to mobile-tab-player -> previously viewed messages remain seen (badge stays hidden)
      fireEvent.click(screen.getByTestId('mobile-tab-player'));
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();

      // 6. >99 peer messages while on mobile-tab-player -> caps badge label at "99+"
      const burst102PeerMsgs: ChatMessage[] = Array.from({ length: 102 }, (_, idx) => ({
        id: `peer-burst-${idx + 1}`,
        roomId: 'phong-unread-01',
        senderId: 'u-lan',
        senderName: 'Lan',
        text: `Tin nhắn nhanh #${idx + 1}`,
        createdAt: 1700000010000 + idx,
        kind: 'user' as const,
      }));

      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            room: { ...initialRoom, messages: burst102PeerMsgs },
          }}
        >
          <App />
        </RoomContext.Provider>
      );

      const cappedBadge = screen.getByTestId('mobile-comms-unread-badge');
      expect(cappedBadge).toHaveTextContent('99+');
      expect(cappedBadge).toHaveAttribute('data-unread-count', '102');

      // Resets cleanly when switching rooms
      const nextRoom = createSampleRoom('phong-unread-02');
      rerender(
        <RoomContext.Provider
          value={{
            ...ctx,
            roomId: nextRoom.roomId,
            room: nextRoom,
          }}
        >
          <App />
        </RoomContext.Provider>
      );
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();
    });

    it('auto-scrolls chat-message-list via ResizeObserver when hidden mobile CommsPanel becomes visible', () => {
      const resizeCallbacks: ResizeObserverCallback[] = [];
      class MockResizeObserver {
        private cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb;
          resizeCallbacks.push(cb);
        }
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      }
      vi.stubGlobal('ResizeObserver', MockResizeObserver);

      const room = createSampleRoom('phong-scroll-01');
      const ctx = buildContextValue({
        roomId: room.roomId,
        room,
        userId: 'u-minh',
      });

      const { rerender } = render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      const listEl = screen.getByTestId('chat-message-list') as HTMLDivElement;
      let currentClientHeight = 0;
      let currentScrollHeight = 0;
      Object.defineProperty(listEl, 'clientHeight', {
        get: () => currentClientHeight,
        configurable: true,
      });
      Object.defineProperty(listEl, 'scrollHeight', {
        get: () => currentScrollHeight,
        configurable: true,
      });

      // Receive unread message while CommsPanel is hidden (clientHeight = 0)
      listEl.scrollTop = 0;
      const updatedRoom: RoomSnapshot = {
        ...room,
        messages: [
          ...room.messages,
          {
            id: 'msg-hidden-arrival',
            roomId: room.roomId,
            senderId: 'u-lan',
            senderName: 'Lan',
            text: 'Tin nhắn gửi khi tab chat đang ẩn trên điện thoại',
            createdAt: 1700000009000,
            kind: 'user',
          },
        ],
      };

      rerender(
        <RoomContext.Provider value={{ ...ctx, room: updatedRoom }}>
          <App />
        </RoomContext.Provider>
      );
      expect(screen.getByTestId('mobile-comms-unread-badge')).toHaveTextContent('1');

      // User taps mobile-tab-comms -> layout reveals chat-message-list (clientHeight > 0) & ResizeObserver fires
      fireEvent.click(screen.getByTestId('mobile-tab-comms'));
      currentClientHeight = 280;
      currentScrollHeight = 760;

      act(() => {
        for (const cb of resizeCallbacks) {
          cb([], {} as ResizeObserver);
        }
      });

      expect(listEl.scrollTop).toBe(760);
      expect(screen.queryByTestId('mobile-comms-unread-badge')).toBeNull();
      vi.unstubAllGlobals();
    });
  });
});
