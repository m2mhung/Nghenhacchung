import React from 'react';
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { App } from '../../../src/client/App';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext';
import { THEME_PRESETS } from '../../../src/client/features/theme';
import type { RoomSnapshot } from '../../../src/shared/types';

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

describe('T-21 Mobile Shell UX — Header Subtitle Removal, Mobile Footer/Safe-Area & WCAG AA Theme Contrast', () => {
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
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('removes "Phòng nghe chung #..." / room.name subtitle from active room header while keeping single-row brand + # roomId + mobile controls intact', () => {
    const defaultNamedRoom = createRoomSnapshot('007', 'Phòng nghe chung #007');
    const { rerender, container } = render(
      <RoomContext.Provider value={buildRoomCtx(defaultNamedRoom)}>
        <App />
      </RoomContext.Provider>
    );

    const header = container.querySelector('header.sticky') as HTMLElement;
    expect(header).toBeTruthy();

    // Subtitle line must be completely gone (both default "Phòng nghe chung #007" and empty fallback "Phòng nghe #007")
    expect(within(header).queryByText(/Phòng nghe chung/i)).toBeNull();
    expect(within(header).queryByText(/Phòng nghe #/i)).toBeNull();
    expect(header.querySelector('p')).toBeNull();

    // Brand emblem, title, # roomId badge, mobile online count, compact QR button, and ⋯ menu button remain intact
    expect(within(header).getByTestId('now-playing-emblem')).toBeInTheDocument();
    expect(within(header).getByText('Nghe Nhạc Chung')).toBeInTheDocument();
    expect(within(header).getByTestId('active-room-id')).toHaveTextContent('007');
    expect(within(header).getByTestId('online-count-mobile')).toHaveTextContent('1');
    expect(within(header).getByTestId('invite-qr-btn-compact')).toBeInTheDocument();
    expect(within(header).getByTestId('header-menu-btn')).toBeInTheDocument();

    // T-24 + T-25: Sleep Timer relocated solely into #room-header-controls (0 inside player-workspace-pane), player-header-strip & vinyl-artwork removed, and player-pinned-main precedes player-scrollable-lower inside viewport-locked room shell
    const headerControls = within(header).getByTestId('room-header-controls');
    expect(within(headerControls).getByTestId('sleep-timer-btn')).toBeInTheDocument();
    const playerPane = screen.getByTestId('player-workspace-pane');
    expect(within(playerPane).queryByTestId('sleep-timer-btn')).toBeNull();
    expect(screen.queryByTestId('player-header-strip')).toBeNull();
    expect(screen.queryByTestId('vinyl-artwork')).toBeNull();
    expect(within(playerPane).getByTestId('player-pinned-main')).toContainElement(
      within(playerPane).getByTestId('now-playing-card')
    );
    expect(within(playerPane).getByTestId('player-scrollable-lower')).toContainElement(
      within(playerPane).getByTestId('add-music-bar')
    );
    const roomRoot = container.firstElementChild as HTMLElement;
    expect(roomRoot.className).toContain('[@media(min-height:560px)]:h-[100dvh]');
    expect(roomRoot.className).toContain('[@media(min-height:560px)]:overflow-hidden');

    // Brand title + room badge container must NOT flex-wrap onto a second line on 375/390/430px phones
    const brandRow = within(header).getByText('Nghe Nhạc Chung').parentElement as HTMLElement;
    expect(brandRow.className).toContain('flex');
    expect(brandRow.className).not.toContain('flex-wrap');

    // Also verify when room.name is empty string (fallback case)
    const emptyNameRoom = createRoomSnapshot('r-7k2', '');
    rerender(
      <RoomContext.Provider value={buildRoomCtx(emptyNameRoom)}>
        <App />
      </RoomContext.Provider>
    );
    expect(within(header).getByTestId('active-room-id')).toHaveTextContent('r-7k2');
    expect(within(header).queryByText(/Phòng nghe #/i)).toBeNull();
    expect(header.querySelector('p')).toBeNull();
  });

  it('hides the decorative active-room footer on mobile (<640px) via hidden sm:block and adds generous bottom safe-area clearance on <main>', () => {
    const room = createRoomSnapshot('r-7k2', 'Phòng nghe chung #r-7k2');
    const { container } = render(
      <RoomContext.Provider value={buildRoomCtx(room)}>
        <App />
      </RoomContext.Provider>
    );

    const footer = screen.getByTestId('active-room-footer');
    expect(footer.className).toContain('hidden');
    expect(footer.className).toContain('sm:block');

    const main = container.querySelector('main') as HTMLElement;
    expect(main).toBeTruthy();
    expect(main.className).toContain('px-3');
    expect(main.className).toContain('pt-3.5');
    expect(main.className).toContain('pb-[calc(1.5rem+env(safe-area-inset-bottom))]');
    expect(main.className).toContain('sm:px-6');
    expect(main.className).toContain('sm:pb-6');
  });

  it('ensures all 12 theme presets achieve WCAG AA (>= 4.5:1) contrast against #ffffff on --nnc-primary-500 and --nnc-primary-600', async () => {
    const themeGenUrl = pathToFileURL(
      path.resolve(process.cwd(), 'scripts/generate-themes.mjs')
    ).href;
    const themeGen = (await import(themeGenUrl)) as {
      PRESETS: Array<{ id: string; primary: string; secondary: string }>;
      WHITE: string;
      palette: (name: string) => Record<number, string>;
      shifted: (pal: Record<number, string>, shift: number) => Record<number, string>;
      autoShift: (pal: Record<number, string>) => number;
      contrast: (a: string, b: string) => number;
      generateThemesCss: () => { css: string };
    };

    expect(themeGen.PRESETS).toHaveLength(12);
    expect(THEME_PRESETS).toHaveLength(12);

    const generatedCssPath = path.resolve(process.cwd(), 'src/client/themes.generated.css');
    const diskCss = readFileSync(generatedCssPath, 'utf8');
    expect(diskCss.replace(/\r\n/g, '\n')).toBe(themeGen.generateThemesCss().css.replace(/\r\n/g, '\n'));

    for (const preset of themeGen.PRESETS) {
      const primaryBase = themeGen.palette(preset.primary);
      const primaryPal = themeGen.shifted(primaryBase, themeGen.autoShift(primaryBase));
      const secondaryBase = themeGen.palette(preset.secondary);
      const secondaryPal = themeGen.shifted(secondaryBase, themeGen.autoShift(secondaryBase));

      expect(
        themeGen.contrast(primaryPal[500], '#ffffff'),
        `${preset.id} primary-500 contrast`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        themeGen.contrast(primaryPal[600], '#ffffff'),
        `${preset.id} primary-600 contrast`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        themeGen.contrast(secondaryPal[500], '#ffffff'),
        `${preset.id} secondary-500 contrast`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        themeGen.contrast(secondaryPal[600], '#ffffff'),
        `${preset.id} secondary-600 contrast`
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
