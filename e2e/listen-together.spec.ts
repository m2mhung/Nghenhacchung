import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';

interface AudioElementSnapshot {
  exists: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  readyState: number;
  src: string;
}

export interface VerifyUiMetrics {
  baseUrl: string;
  roomId: string;
  onlineCountHost: string;
  onlineCountGuest: string;
  initialSync: {
    hostTimeSec: number;
    guestTimeSec: number;
    driftSec: number;
    hostPaused: boolean;
    guestPaused: boolean;
  };
  seekSync: {
    targetSec: number;
    hostTimeSec: number;
    guestTimeSec: number;
    driftSec: number;
    elapsedMs: number;
  };
  queuedTrackTextHost: string;
  queuedTrackTextGuest: string;
  chatVerified: {
    hostSent: string;
    guestReplied: string;
    reactionEmoji: string;
  };
  voiceWebRtc: {
    hostConnectedPeers: string;
    guestConnectedPeers: string;
    connectElapsedMs: number;
    minhMutedOnGuest: boolean;
  };
  consoleErrors: string[];
  pageErrors: string[];
  screenshots: Array<{ name: string; path: string; bytes: number }>;
}

async function readMusicAudioState(page: Page): Promise<AudioElementSnapshot> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLAudioElement>('audio[data-testid="html5-audio-element"]');
    if (!el) {
      return {
        exists: false,
        paused: true,
        currentTime: 0,
        duration: 0,
        readyState: 0,
        src: '',
      };
    }
    return {
      exists: true,
      paused: el.paused,
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      readyState: el.readyState,
      src: el.currentSrc || el.src || '',
    };
  });
}

async function seekRangeSlider(page: Page, targetSec: number): Promise<void> {
  await page.getByTestId('seek-slider').evaluate((el, nextVal) => {
    const input = el as HTMLInputElement;
    const descriptor = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    );
    descriptor?.set?.call(input, String(nextVal));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, targetSec);
}

let standaloneServer: AppServerInstance | null = null;
let standaloneTempDir: string | null = null;
let resolvedBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';

test.beforeAll(async () => {
  if (resolvedBaseUrl) {
    return;
  }

  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');
  if (!fs.existsSync(path.join(clientDistDir, 'index.html'))) {
    const viteBin = path.resolve(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
    const buildRes = spawnSync(process.execPath, [viteBin, 'build'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (buildRes.status !== 0) {
      throw new Error(`Vite build failed with exit code ${String(buildRes.status)}`);
    }
  }

  standaloneTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-playwright-'));
  standaloneServer = createAppServer({
    uploadsDir: path.join(standaloneTempDir, 'uploads'),
    demoTracksDir: path.join(standaloneTempDir, 'demo-tracks'),
    clientDistDir,
  });
  const started = await standaloneServer.start(0, '127.0.0.1');
  resolvedBaseUrl = started.url;
});

test.afterAll(async () => {
  if (standaloneServer) {
    await standaloneServer.close();
    standaloneServer = null;
  }
  if (standaloneTempDir) {
    fs.rmSync(standaloneTempDir, { recursive: true, force: true });
    standaloneTempDir = null;
  }
});

test('2-browser real-app sync: invite join, WAV play & seek (<1s drift), YouTube queue, chat + reaction, WebRTC P2P voice & mute sync', async ({
  browser,
}) => {
  const screenshotDir =
    process.env.VERIFY_UI_OUTPUT_DIR ?? path.resolve(process.cwd(), 'test-results', 'verify-ui');
  fs.mkdirSync(screenshotDir, { recursive: true });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const attachErrorWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`[${label} console.error] ${msg.text()}`);
      }
    });
  };

  const assertZeroBrowserErrors = () => {
    expect(pageErrors, `Unexpected pageerror(s):\n${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Unexpected console.error(s):\n${consoleErrors.join('\n')}`).toEqual([]);
  };

  const hostContext = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const guestContext = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });

  const hostPage = await hostContext.newPage();
  const guestPage = await guestContext.newPage();

  attachErrorWatchers(hostPage, 'Host:Minh');
  attachErrorWatchers(guestPage, 'Guest:Lan');

  try {
    // =========================================================================
    // 1. Room Creation & Invite Link Join (Host "Minh" + Guest "Lan")
    // =========================================================================
    await hostPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await expect(hostPage.getByTestId('nickname-input')).toBeVisible();
    await expect(hostPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();

    await hostPage.getByTestId('nickname-input').fill('Minh');

    const landingPngPath = path.join(screenshotDir, '01-landing.png');
    await hostPage.screenshot({ path: landingPngPath, fullPage: true });

    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();

    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();
    expect(roomId.length).toBeGreaterThan(2);
    await expect(hostPage.getByTestId('online-count')).toHaveText('1');

    // Verify 1-click copy invite control works cleanly
    await hostPage.getByTestId('copy-invite-btn').click();
    await expect(hostPage.getByTestId('copy-invite-toast')).toBeVisible();

    const inviteUrl = `${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`;
    await guestPage.goto(inviteUrl, { waitUntil: 'domcontentloaded' });
    await expect(guestPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
    await expect(guestPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();

    await guestPage.getByTestId('nickname-input').fill('Lan');
    await guestPage.getByTestId('join-room-submit').click();

    await expect(guestPage.getByTestId('active-room-id')).toHaveText(roomId);
    await expect(hostPage.getByTestId('online-count')).toHaveText('2');
    await expect(guestPage.getByTestId('online-count')).toHaveText('2');

    await expect(
      hostPage.getByTestId('participants-list').locator('[data-participant-name="Minh"]')
    ).toBeVisible();
    await expect(
      hostPage.getByTestId('participants-list').locator('[data-participant-name="Lan"]')
    ).toBeVisible();
    await expect(
      guestPage.getByTestId('participants-list').locator('[data-participant-name="Minh"]')
    ).toBeVisible();
    await expect(
      guestPage.getByTestId('participants-list').locator('[data-participant-name="Lan"]')
    ).toBeVisible();

    assertZeroBrowserErrors();

    // =========================================================================
    // 2. Synced Music Link Playback, Seek (<1s drift) & YouTube Queue Add
    // =========================================================================
    const demoWavUrl = `${resolvedBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await hostPage.getByTestId('music-url-input').fill(demoWavUrl);
    await hostPage.getByTestId('play-now-btn').click();

    await expect(hostPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(guestPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    // Wait ~1.5s for real HTML5 audio playback to advance on both endpoints
    await hostPage.waitForTimeout(1500);

    const [initialHostAudio, initialGuestAudio] = await Promise.all([
      readMusicAudioState(hostPage),
      readMusicAudioState(guestPage),
    ]);

    expect(initialHostAudio.exists).toBe(true);
    expect(initialGuestAudio.exists).toBe(true);
    expect(initialHostAudio.paused).toBe(false);
    expect(initialGuestAudio.paused).toBe(false);
    expect(initialHostAudio.currentTime).toBeGreaterThan(0.4);
    expect(initialGuestAudio.currentTime).toBeGreaterThan(0.4);

    const initialDriftSec = Math.abs(initialHostAudio.currentTime - initialGuestAudio.currentTime);
    expect(initialDriftSec).toBeLessThan(1.0);

    // Minh seeks to 8s -> within 1.5s Lan's <audio>.currentTime >= 7.3 and synced (<1.0s drift)
    const seekStartedAt = Date.now();
    await seekRangeSlider(hostPage, 8);

    let postSeekHostAudio = initialHostAudio;
    let postSeekGuestAudio = initialGuestAudio;
    await expect
      .poll(
        async () => {
          const [h, g] = await Promise.all([
            readMusicAudioState(hostPage),
            readMusicAudioState(guestPage),
          ]);
          postSeekHostAudio = h;
          postSeekGuestAudio = g;
          return (
            !h.paused &&
            !g.paused &&
            g.currentTime >= 7.3 &&
            Math.abs(h.currentTime - g.currentTime) < 1.0
          );
        },
        {
          timeout: 1500,
          intervals: [80, 120, 150, 200],
          message: 'Guest <audio> should reach >= 7.3s within 1.5s after Host seeks to 8s',
        }
      )
      .toBe(true);
    const seekElapsedMs = Date.now() - seekStartedAt;
    const seekDriftSec = Math.abs(postSeekHostAudio.currentTime - postSeekGuestAudio.currentTime);

    // Minh adds YouTube link via add-queue-btn -> appears in both browsers' track-queue-list
    const youtubeUrl = 'https://youtu.be/jfKfPfyJRdk';
    await hostPage.getByTestId('music-url-input').fill(youtubeUrl);
    await hostPage.getByTestId('add-queue-btn').click();

    await expect(
      hostPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(1);
    await expect(
      guestPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(1);
    await expect(hostPage.getByTestId('track-queue-list')).toContainText('YouTube');
    await expect(guestPage.getByTestId('track-queue-list')).toContainText('YouTube');

    const queuedTrackTextHost = (
      await hostPage.getByTestId('track-queue-list').innerText()
    ).trim();
    const queuedTrackTextGuest = (
      await guestPage.getByTestId('track-queue-list').innerText()
    ).trim();

    const hostPlayingPngPath = path.join(screenshotDir, '02-host-playing-synced.png');
    await hostPage.screenshot({ path: hostPlayingPngPath, fullPage: true });

    // Safety guard for slow CI machines: only rewind if the 15s WAV track is close to ending
    if ((await readMusicAudioState(hostPage)).currentTime > 11.5) {
      await seekRangeSlider(hostPage, 2);
    }

    assertZeroBrowserErrors();

    // =========================================================================
    // 3. Real-Time Text Chat & Floating Emoji Reactions
    // =========================================================================
    const hostChatMsg = 'Nghe đoạn guitar này chill ghê!';
    const guestReplyMsg = 'Chuẩn luôn, nghe rõ nét hai bên!';

    await hostPage.getByTestId('chat-input').fill(hostChatMsg);
    await hostPage.getByTestId('chat-send-btn').click();

    await expect(hostPage.getByTestId('chat-message-list')).toContainText(hostChatMsg);
    await expect(guestPage.getByTestId('chat-message-list')).toContainText(hostChatMsg);

    await guestPage.getByTestId('chat-input').fill(guestReplyMsg);
    await guestPage.getByTestId('chat-send-btn').click();

    await guestPage.getByTestId('reaction-btn-❤️').click();

    await expect(guestPage.getByTestId('floating-reaction').first()).toContainText('❤️');
    await expect(hostPage.getByTestId('floating-reaction').first()).toContainText('❤️');
    await expect(hostPage.getByTestId('chat-message-list')).toContainText(guestReplyMsg);
    await expect(guestPage.getByTestId('chat-message-list')).toContainText(guestReplyMsg);

    // Allow floating emoji CSS keyframe fade-in (~250ms) to reach peak opacity for screenshot
    await guestPage.waitForTimeout(250);

    const guestChatPngPath = path.join(screenshotDir, '03-guest-synced-and-chat.png');
    await guestPage.screenshot({ path: guestChatPngPath, fullPage: true });

    if ((await readMusicAudioState(hostPage)).currentTime > 11.5) {
      await seekRangeSlider(hostPage, 2);
    }

    assertZeroBrowserErrors();

    // =========================================================================
    // 4. Real WebRTC P2P Voice Chat & Mic Mute Sync
    // =========================================================================
    const voiceStartedAt = Date.now();

    await hostPage.getByTestId('voice-join-btn').click();
    await expect(hostPage.getByTestId('voice-mute-btn')).toBeVisible();

    await guestPage.getByTestId('voice-join-btn').click();
    await expect(guestPage.getByTestId('voice-mute-btn')).toBeVisible();

    // Within 6s BOTH browsers reach data-voice-connected-peers="1" (real WebRTC ICE/DTLS peer connection)
    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );
    await expect(guestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );
    const voiceConnectElapsedMs = Date.now() - voiceStartedAt;

    // Minh toggles voice-mute-btn -> Lan's participants-list reflects Minh's muted state
    await hostPage.getByTestId('voice-mute-btn').click();
    await expect(hostPage.getByTestId('voice-mute-btn')).toHaveAttribute('aria-pressed', 'true');

    const minhChipOnGuest = guestPage
      .getByTestId('participants-list')
      .locator('[data-participant-name="Minh"]');
    await expect(minhChipOnGuest).toHaveAttribute('data-muted', 'true');
    await expect(minhChipOnGuest).toContainText('Tắt mic');

    const voiceConnectedPngPath = path.join(screenshotDir, '04-voice-webrtc-connected.png');
    await guestPage.screenshot({ path: voiceConnectedPngPath, fullPage: true });

    assertZeroBrowserErrors();

    // =========================================================================
    // 5. Verify All 4 Screenshots Are Non-Empty PNG Files & Emit Telemetry
    // =========================================================================
    const expectedScreenshots = [
      '01-landing.png',
      '02-host-playing-synced.png',
      '03-guest-synced-and-chat.png',
      '04-voice-webrtc-connected.png',
    ];

    const screenshotStats = expectedScreenshots.map((name) => {
      const fullPath = path.join(screenshotDir, name);
      expect(fs.existsSync(fullPath), `Missing screenshot: ${fullPath}`).toBe(true);
      const stat = fs.statSync(fullPath);
      expect(stat.size, `Screenshot ${name} should be non-empty`).toBeGreaterThan(2048);
      return {
        name,
        path: fullPath,
        bytes: stat.size,
      };
    });

    const metrics: VerifyUiMetrics = {
      baseUrl: resolvedBaseUrl,
      roomId,
      onlineCountHost: (await hostPage.getByTestId('online-count').innerText()).trim(),
      onlineCountGuest: (await guestPage.getByTestId('online-count').innerText()).trim(),
      initialSync: {
        hostTimeSec: Number(initialHostAudio.currentTime.toFixed(3)),
        guestTimeSec: Number(initialGuestAudio.currentTime.toFixed(3)),
        driftSec: Number(initialDriftSec.toFixed(3)),
        hostPaused: initialHostAudio.paused,
        guestPaused: initialGuestAudio.paused,
      },
      seekSync: {
        targetSec: 8,
        hostTimeSec: Number(postSeekHostAudio.currentTime.toFixed(3)),
        guestTimeSec: Number(postSeekGuestAudio.currentTime.toFixed(3)),
        driftSec: Number(seekDriftSec.toFixed(3)),
        elapsedMs: seekElapsedMs,
      },
      queuedTrackTextHost,
      queuedTrackTextGuest,
      chatVerified: {
        hostSent: hostChatMsg,
        guestReplied: guestReplyMsg,
        reactionEmoji: '❤️',
      },
      voiceWebRtc: {
        hostConnectedPeers:
          (await hostPage.getByTestId('voice-status-bar').getAttribute('data-voice-connected-peers')) ?? '0',
        guestConnectedPeers:
          (await guestPage.getByTestId('voice-status-bar').getAttribute('data-voice-connected-peers')) ?? '0',
        connectElapsedMs: voiceConnectElapsedMs,
        minhMutedOnGuest: (await minhChipOnGuest.getAttribute('data-muted')) === 'true',
      },
      consoleErrors,
      pageErrors,
      screenshots: screenshotStats,
    };

    if (process.env.VERIFY_UI_METRICS_FILE) {
      fs.writeFileSync(
        process.env.VERIFY_UI_METRICS_FILE,
        JSON.stringify(metrics, null, 2),
        'utf8'
      );
    }
  } finally {
    await Promise.allSettled([hostContext.close(), guestContext.close()]);
  }
});
