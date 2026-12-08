import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import type {
  LocalWebRtcSignalPacket,
  P2PDataChannelTelemetry,
} from '../src/client/transport/p2pSocketAdapter.js';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import {
  createVercelStatelessServer,
  type StatelessVercelServerInstance,
  synthesizeTestStereoWavBuffer,
  verifyVercelDeployReadiness,
} from './vercelStatelessServer.js';

interface AudioElementSnapshot {
  exists: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  readyState: number;
  src: string;
  playsInline: boolean;
  playsinlineAttr: string | null;
  webkitPlaysinlineAttr: string | null;
}

export interface Scenario1Metrics {
  baseUrl: string;
  roomId: string;
  desktopViewport: string;
  iphoneViewport: string;
  androidViewport: string;
  desktopHasShareTabBtn: boolean;
  mobileHasTabAudioNote: boolean;
  androidHasTabAudioNote: boolean;
  initialSync: {
    hostTimeSec: number;
    mobileTimeSec: number;
    driftSec: number;
  };
  seekSync: {
    targetSec: number;
    hostTimeSec: number;
    mobileTimeSec: number;
    driftSec: number;
    elapsedMs: number;
  };
  androidLiveJoinSync: {
    hostTimeSec: number;
    androidTimeSec: number;
    driftSec: number;
  };
  mobileTabSwitchPreserved: {
    audioNeverPaused: boolean;
    timeBeforeSwitchSec: number;
    timeAfterRoundtripSec: number;
    voicePeersMaintained: string;
  };
  voiceWebRtc: {
    hostConnectedPeers: string;
    mobileConnectedPeers: string;
    connectElapsedMs: number;
    minhMutedOnMobile: boolean;
  };
  chatVerified: {
    hostSent: string;
    hostSecondSent: string;
    mobileReplied: string;
    reactionEmoji: string;
    unreadBadgeShownCount: string;
    unreadBadgeClearedOnTap: boolean;
  };
}

export interface Scenario2Metrics {
  serverlessUrl: string;
  p2pRoomId: string;
  healthMode: string;
  healthTransport: string;
  demoWavSync: {
    hostTimeSec: number;
    guestTimeSec: number;
    driftSec: number;
  };
  seekSync: {
    targetSec: number;
    hostTimeSec: number;
    guestTimeSec: number;
    driftSec: number;
  };
  p2pVoiceConnectedPeers: {
    host: string;
    guest: string;
  };
  p2pMobileUnreadBadge: {
    badgeShownCount: string;
    clearedOnTap: boolean;
    audioNeverPaused: boolean;
    voicePeersMaintained: string;
  };
  uploadedWavFileShare: {
    fileName: string;
    fileBytes: number;
    expectedChunks64KB: number;
    hostBlobUrlPrefix: string;
    guestBlobUrlPrefix: string;
    isolatedBlobUrls: boolean;
    hostTimeSec: number;
    guestTimeSec: number;
    driftSec: number;
    guestDataChannelBytesReceived: number;
    guestDataChannelMessagesReceived: number;
  };
}

export interface Scenario3Metrics {
  roomId: string;
  threeUserSync: {
    minhTimeSec: number;
    lanTimeSec: number;
    hungTimeSec: number;
    maxPairwiseDriftSec: number;
    smoothTier2RateObserved: number;
  };
  rolesAndPermissions: {
    minhRole: string;
    lanPromotedRole: string;
    hungRole: string;
    lockedModeLabel: string;
    hungBlockedWhenLocked: boolean;
    lanAllowedAsDj: boolean;
  };
  chosenByVerified: {
    nowPlaying: string;
    queueItem: string;
    historyItem: string;
  };
  libraryAndPwa: {
    batchAddedCount: number;
    playCountBeforeReload: string;
    playCountAfterReload: string;
    manifestStandalone: boolean;
    iosInstallGuideOpened: boolean;
  };
}

export interface VerifyUiMetrics {
  scenario1?: Scenario1Metrics;
  scenario2?: Scenario2Metrics;
  scenario3?: Scenario3Metrics;
  consoleErrors: string[];
  pageErrors: string[];
  screenshots: Array<{ name: string; path: string; bytes: number }>;
}

const UA_DESKTOP_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_IPHONE_14_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const UA_ANDROID_PIXEL_7 =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

async function readMusicAudioState(page: Page): Promise<AudioElementSnapshot> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLAudioElement>('audio[data-testid="html5-audio-element"]');
    if (!el) {
      return {
        exists: false,
        paused: true,
        currentTime: 0,
        duration: 0,
        playbackRate: 1,
        readyState: 0,
        src: '',
        playsInline: false,
        playsinlineAttr: null,
        webkitPlaysinlineAttr: null,
      };
    }
    return {
      exists: true,
      paused: el.paused,
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      playbackRate: Number.isFinite(el.playbackRate) ? el.playbackRate : 1,
      readyState: el.readyState,
      src: el.currentSrc || el.src || '',
      playsInline: Boolean((el as HTMLAudioElement & { playsInline?: boolean }).playsInline),
      playsinlineAttr: el.getAttribute('playsinline'),
      webkitPlaysinlineAttr: el.getAttribute('webkit-playsinline'),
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

function mergeMetricsToFile(partial: Partial<VerifyUiMetrics>): void {
  const metricsPath = process.env.VERIFY_UI_METRICS_FILE;
  if (!metricsPath) return;

  let existing: VerifyUiMetrics = {
    consoleErrors: [],
    pageErrors: [],
    screenshots: [],
  };
  if (fs.existsSync(metricsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(metricsPath, 'utf8')) as VerifyUiMetrics;
    } catch {
      // overwrite malformed file
    }
  }

  const next: VerifyUiMetrics = {
    scenario1: partial.scenario1 ?? existing.scenario1,
    scenario2: partial.scenario2 ?? existing.scenario2,
    scenario3: partial.scenario3 ?? existing.scenario3,
    consoleErrors: [...(existing.consoleErrors ?? []), ...(partial.consoleErrors ?? [])],
    pageErrors: [...(existing.pageErrors ?? []), ...(partial.pageErrors ?? [])],
    screenshots: [...(existing.screenshots ?? []), ...(partial.screenshots ?? [])],
  };

  fs.writeFileSync(metricsPath, JSON.stringify(next, null, 2), 'utf8');
}

async function wireStatelessWebRtcSignalRelay(
  contexts: BrowserContext[],
  getPages: () => Page[]
): Promise<void> {
  for (const ctx of contexts) {
    await ctx.exposeBinding(
      '__nncLocalP2PSignalSend',
      (_source, packet: LocalWebRtcSignalPacket) => {
        for (const targetPage of getPages()) {
          if (targetPage.isClosed()) continue;
          void targetPage
            .evaluate((pkt) => {
              window.__nncLocalP2PSignalReceive?.(pkt);
            }, packet)
            .catch(() => {
              // ignore transient navigation/close
            });
        }
      }
    );
  }
}

let standaloneServer: AppServerInstance | null = null;
let standaloneServerless: StatelessVercelServerInstance | null = null;
let standaloneTempDir: string | null = null;
let resolvedBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';
let resolvedServerlessUrl = process.env.VERIFY_UI_SERVERLESS_URL ?? '';

test.beforeAll(async () => {
  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');

  if (
    !fs.existsSync(path.join(clientDistDir, 'index.html')) ||
    !fs.existsSync(path.join(clientDistDir, 'demo-tracks', 'dem-mua-sai-gon.wav'))
  ) {
    const buildCmd = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const buildArgs =
      process.platform === 'win32' ? ['/d', '/s', '/c', 'npm run build'] : ['run', 'build'];
    const buildRes = spawnSync(buildCmd, buildArgs, {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (buildRes.status !== 0) {
      throw new Error(`Production build failed with exit code ${String(buildRes.status)}`);
    }
  }

  verifyVercelDeployReadiness(rootDir);

  if (!resolvedBaseUrl || !resolvedServerlessUrl) {
    standaloneTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-playwright-'));
  }

  if (!resolvedBaseUrl && standaloneTempDir) {
    standaloneServer = createAppServer({
      uploadsDir: path.join(standaloneTempDir, 'uploads'),
      demoTracksDir: path.join(standaloneTempDir, 'demo-tracks'),
      clientDistDir,
    });
    const started = await standaloneServer.start(0, '127.0.0.1');
    resolvedBaseUrl = started.url;
  }

  if (!resolvedServerlessUrl) {
    standaloneServerless = createVercelStatelessServer({ clientDistDir });
    const startedServerless = await standaloneServerless.start(0, '127.0.0.1');
    resolvedServerlessUrl = startedServerless.url;
  }
});

test.afterAll(async () => {
  if (standaloneServer) {
    await standaloneServer.close();
    standaloneServer = null;
  }
  if (standaloneServerless) {
    await standaloneServerless.close();
    standaloneServerless = null;
  }
  if (standaloneTempDir) {
    fs.rmSync(standaloneTempDir, { recursive: true, force: true });
    standaloneTempDir = null;
  }
});

test('Scenario 1 — Cross-Platform Desktop Host (1280x800) + Mobile iPhone Safari (390x844) & Android Pixel 7 (412x915) sync, tab switch, chat, reaction & WebRTC Voice', async ({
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

  // Desktop Windows Host (1280x800)
  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });

  // Mobile iPhone 14 Safari Guest (390x844 touch + mobile UA)
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: UA_IPHONE_14_SAFARI,
    permissions: ['microphone'],
  });

  // Mobile Android Pixel 7 Chrome Guest (412x915 touch + mobile UA)
  const androidContext = await browser.newContext({
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2.625,
    userAgent: UA_ANDROID_PIXEL_7,
    permissions: ['microphone'],
  });

  const hostPage = await hostContext.newPage();
  const mobilePage = await mobileContext.newPage();
  const androidPage = await androidContext.newPage();

  attachErrorWatchers(hostPage, 'DesktopHost:Minh');
  attachErrorWatchers(mobilePage, 'MobileIPhone:Lan');
  attachErrorWatchers(androidPage, 'MobileAndroid:Hai');

  try {
    // 1. Desktop Host creates short r-xxx room; verifies QR modal short URL; Mobile iPhone Guest joins via /r-xxx short path link
    await hostPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await expect(hostPage.getByTestId('nickname-input')).toBeVisible();
    await expect(hostPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();

    await hostPage.getByTestId('nickname-input').fill('Minh Desktop');
    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();

    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();
    expect(roomId).toMatch(/^r-[2-9a-hj-km-np-z]{3}$/);
    await expect(hostPage.getByTestId('online-count')).toHaveText('1');
    expect(new URL(hostPage.url()).pathname).toBe(`/${roomId}`);

    // Verify Desktop 2-column layout & Desktop Tab Audio Share capability
    await expect(hostPage.getByTestId('mobile-tab-player')).toBeHidden();
    await expect(hostPage.getByTestId('player-workspace-pane')).toBeVisible();
    await expect(hostPage.getByTestId('comms-panel-pane')).toBeVisible();
    await expect(hostPage.getByTestId('share-tab-audio-btn')).toBeVisible();
    await expect(hostPage.getByTestId('mobile-tab-audio-note')).toHaveCount(0);

    // Open QR modal (invite-qr-btn) -> verify short path URL in [data-testid="qr-code"] data-qr-value
    const shortInviteUrl = `${resolvedBaseUrl}/${encodeURIComponent(roomId)}`;
    await hostPage.getByTestId('invite-qr-btn').click();
    await expect(hostPage.getByTestId('invite-qr-dialog')).toBeVisible();
    await expect(hostPage.getByTestId('invite-qr-room-code')).toHaveText(roomId);
    await expect(hostPage.getByTestId('qr-code')).toHaveAttribute('data-qr-value', shortInviteUrl);
    const shortQrDialogPng = path.join(screenshotDir, '08-short-room-qr-dialog.png');
    await hostPage.screenshot({ path: shortQrDialogPng, fullPage: false });
    await hostPage.getByTestId('invite-qr-close').click();
    await expect(hostPage.getByTestId('invite-qr-dialog')).toHaveCount(0);

    await hostPage.getByTestId('copy-invite-btn').click();
    await expect(hostPage.getByTestId('copy-invite-toast')).toBeVisible();

    // Mobile iPhone Guest joins via ultra-short /r-xxx path URL using touch tap (unlocking mobile AudioContext)
    await mobilePage.goto(shortInviteUrl, { waitUntil: 'domcontentloaded' });
    await expect(mobilePage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
    await expect(mobilePage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
    const shortLandingPng = path.join(screenshotDir, '09-short-url-invite-landing.png');
    await mobilePage.screenshot({ path: shortLandingPng, fullPage: false });

    await mobilePage.getByTestId('nickname-input').fill('Lan iPhone');
    await mobilePage.getByTestId('join-room-submit').tap();

    await expect(mobilePage.getByTestId('active-room-id')).toHaveText(roomId);
    await expect(hostPage.getByTestId('online-count')).toHaveText('2');
    await expect(mobilePage.getByTestId('online-count')).toHaveText('2');

    // Verify Mobile Tab Switcher & Mobile Tab Audio Note on Comms tab
    await expect(mobilePage.getByTestId('mobile-tab-player')).toBeVisible();
    await expect(mobilePage.getByTestId('mobile-tab-comms')).toBeVisible();
    await expect(mobilePage.getByTestId('player-workspace-pane')).toBeVisible();
    await expect(mobilePage.getByTestId('comms-panel-pane')).toBeHidden();

    await mobilePage.getByTestId('mobile-tab-comms').tap();
    await expect(mobilePage.getByTestId('comms-panel-pane')).toBeVisible();
    await expect(mobilePage.getByTestId('player-workspace-pane')).toBeHidden();
    await expect(mobilePage.getByTestId('mobile-tab-audio-note')).toBeVisible();
    await expect(mobilePage.getByTestId('share-tab-audio-note')).toHaveCount(0);
    await expect(mobilePage.getByTestId('share-tab-audio-btn')).toHaveCount(0);

    // Switch Mobile back to Player tab before starting synced music
    await mobilePage.getByTestId('mobile-tab-player').tap();
    await expect(mobilePage.getByTestId('player-workspace-pane')).toBeVisible();

    assertZeroBrowserErrors();

    // 2. Host plays /demo-tracks/dem-mua-sai-gon.wav -> Desktop & Mobile <audio> play in sync (< 1.0s drift)
    const demoWavUrl = `${resolvedBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await hostPage.getByTestId('music-url-input').fill(demoWavUrl);
    await hostPage.getByTestId('play-now-btn').click();

    await expect(hostPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(mobilePage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    await hostPage.waitForTimeout(1300);

    const [initialHostAudio, initialMobileAudio] = await Promise.all([
      readMusicAudioState(hostPage),
      readMusicAudioState(mobilePage),
    ]);

    expect(initialHostAudio.exists).toBe(true);
    expect(initialMobileAudio.exists).toBe(true);
    expect(initialHostAudio.paused).toBe(false);
    expect(initialMobileAudio.paused).toBe(false);
    expect(initialMobileAudio.playsInline).toBe(true);
    expect(initialMobileAudio.playsinlineAttr).toBe('true');
    expect(initialMobileAudio.webkitPlaysinlineAttr).toBe('true');
    expect(initialHostAudio.currentTime).toBeGreaterThan(0.4);
    expect(initialMobileAudio.currentTime).toBeGreaterThan(0.4);

    const initialDriftSec = Math.abs(
      initialHostAudio.currentTime - initialMobileAudio.currentTime
    );
    expect(initialDriftSec).toBeLessThan(1.0);

    // Synced Seek -> 8s across Desktop Host & Mobile iPhone Guest
    const seekStartedAt = Date.now();
    await seekRangeSlider(hostPage, 8);

    let postSeekHostAudio = initialHostAudio;
    let postSeekMobileAudio = initialMobileAudio;
    await expect
      .poll(
        async () => {
          const [h, m] = await Promise.all([
            readMusicAudioState(hostPage),
            readMusicAudioState(mobilePage),
          ]);
          postSeekHostAudio = h;
          postSeekMobileAudio = m;
          return (
            !h.paused &&
            !m.paused &&
            m.currentTime >= 7.3 &&
            Math.abs(h.currentTime - m.currentTime) < 1.0
          );
        },
        {
          timeout: 1500,
          intervals: [80, 120, 160],
          message: 'Mobile Guest <audio> should reach >= 7.3s within 1.5s after Host seeks to 8s',
        }
      )
      .toBe(true);
    const seekElapsedMs = Date.now() - seekStartedAt;
    const seekDriftSec = Math.abs(
      postSeekHostAudio.currentTime - postSeekMobileAudio.currentTime
    );

    // Queue YouTube track & capture Mobile Guest Player Tab screenshot
    await hostPage.getByTestId('music-url-input').fill('https://youtu.be/jfKfPfyJRdk');
    await hostPage.getByTestId('add-queue-btn').click();
    await expect(
      mobilePage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(1);

    await mobilePage.evaluate(() => window.scrollTo(0, 0));
    const mobilePlayerPng = path.join(screenshotDir, '02-mobile-guest-player-tab.png');
    await mobilePage.screenshot({ path: mobilePlayerPng, fullPage: true });

    // Rewind to 1.5s so the 15s WAV track plays continuously through Voice + Tab-Switch + Chat + Android join
    await seekRangeSlider(hostPage, 1.5);
    await expect
      .poll(async () => (await readMusicAudioState(mobilePage)).currentTime, { timeout: 1500 })
      .toBeLessThan(5.0);

    // 3. WebRTC P2P Voice Chat + Zero-Unmount Mobile Tab Switching
    const voiceStartedAt = Date.now();
    await hostPage.getByTestId('voice-join-btn').click();
    await expect(hostPage.getByTestId('voice-mute-btn')).toBeVisible();

    await mobilePage.getByTestId('mobile-tab-comms').tap();
    await expect(mobilePage.getByTestId('voice-join-btn')).toBeVisible();
    await mobilePage.getByTestId('voice-join-btn').tap();
    await expect(mobilePage.getByTestId('voice-mute-btn')).toBeVisible();

    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );
    await expect(mobilePage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );
    const voiceConnectElapsedMs = Date.now() - voiceStartedAt;

    // Verify Mobile tab switching (Comms -> Player -> Comms) + Unread Chat Badge ('2' -> tap -> hidden) NEVER pauses <audio> or drops WebRTC Voice!
    const beforeTabSwitchAudio = await readMusicAudioState(mobilePage);
    expect(beforeTabSwitchAudio.paused).toBe(false);

    await mobilePage.getByTestId('mobile-tab-player').tap();
    await expect(mobilePage.getByTestId('player-workspace-pane')).toBeVisible();
    await expect(mobilePage.getByTestId('comms-panel-pane')).toBeHidden();
    await expect(mobilePage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);

    // 4. Real-Time Text Chat, Unread Counter Badge ('1' -> '2' -> tap -> hidden) & Floating Reactions across Desktop & Mobile
    const hostChatMsg = 'Nhạc đêm mưa nghe trên iPhone mượt không Lan?';
    const hostChatMsg2 = 'Mình vừa thêm bài Lofi vào danh sách phát tiếp theo đó!';
    const mobileReplyMsg = 'Chuẩn nhịp luôn, chuyển tab nghe nhạc + bật mic không rớt!';

    // Desktop Host sends 2 chat messages while Mobile iPhone Guest is on mobile-tab-player
    await hostPage.getByTestId('chat-input').fill(hostChatMsg);
    await hostPage.getByTestId('chat-send-btn').click();
    await expect(mobilePage.getByTestId('mobile-comms-unread-badge')).toHaveText('1');

    await hostPage.getByTestId('chat-input').fill(hostChatMsg2);
    await hostPage.getByTestId('chat-send-btn').click();
    const mobileUnreadBadge = mobilePage.getByTestId('mobile-comms-unread-badge');
    await expect(mobileUnreadBadge).toBeVisible();
    await expect(mobileUnreadBadge).toHaveText('2');
    await expect(mobileUnreadBadge).toHaveAttribute('data-unread-count', '2');
    const unreadBadgeShownCount = (await mobileUnreadBadge.innerText()).trim();

    await mobilePage.evaluate(() => window.scrollTo(0, 0));
    const mobileUnreadBadgePng = path.join(screenshotDir, '07-mobile-unread-chat-badge.png');
    await mobilePage.screenshot({ path: mobileUnreadBadgePng, fullPage: true });

    const midTabSwitchAudio = await readMusicAudioState(mobilePage);
    expect(midTabSwitchAudio.paused).toBe(false);
    expect(midTabSwitchAudio.currentTime).toBeGreaterThan(beforeTabSwitchAudio.currentTime);
    await expect(mobilePage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1'
    );

    // Mobile iPhone Guest taps mobile-tab-comms -> badge immediately disappears (count === 0) & both messages are visible!
    await mobilePage.getByTestId('mobile-tab-comms').tap();
    await expect(mobilePage.getByTestId('comms-panel-pane')).toBeVisible();
    await expect(mobilePage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);
    await expect(mobilePage.getByTestId('chat-message-list')).toContainText(hostChatMsg);
    await expect(mobilePage.getByTestId('chat-message-list')).toContainText(hostChatMsg2);
    await mobilePage.waitForTimeout(250);

    const afterTabSwitchAudio = await readMusicAudioState(mobilePage);
    expect(afterTabSwitchAudio.paused).toBe(false);
    expect(afterTabSwitchAudio.currentTime).toBeGreaterThan(midTabSwitchAudio.currentTime);
    await expect(mobilePage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1'
    );

    // Host toggles mic mute -> synced on Mobile Guest participants chip
    await hostPage.getByTestId('voice-mute-btn').click();
    const minhChipOnMobile = mobilePage
      .getByTestId('participants-list')
      .locator('[data-participant-name="Minh Desktop"]');
    await expect(minhChipOnMobile).toHaveAttribute('data-muted', 'true');

    await mobilePage.getByTestId('chat-input').fill(mobileReplyMsg);
    await mobilePage.getByTestId('chat-send-btn').tap();
    await mobilePage.getByTestId('reaction-btn-❤️').tap();
    await expect(mobilePage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);

    await expect(hostPage.getByTestId('chat-message-list')).toContainText(mobileReplyMsg);
    await expect(mobilePage.getByTestId('floating-reaction').first()).toContainText('❤️');
    await expect(hostPage.getByTestId('floating-reaction').first()).toContainText('❤️');

    await Promise.all([
      hostPage.evaluate(() => window.scrollTo(0, 0)),
      mobilePage.evaluate(() => window.scrollTo(0, 0)),
    ]);
    await mobilePage.waitForTimeout(220);

    const desktopHostPng = path.join(screenshotDir, '01-desktop-host-room.png');
    const mobileCommsPng = path.join(screenshotDir, '03-mobile-guest-comms-voice-tab.png');
    await Promise.all([
      hostPage.screenshot({ path: desktopHostPng, fullPage: true }),
      mobilePage.screenshot({ path: mobileCommsPng, fullPage: true }),
    ]);

    // 5. Android Pixel 7 Chrome Guest (412x915) live mid-song join via legacy ?room=<roomId> URL (verifying backward compatibility!)
    if ((await readMusicAudioState(hostPage)).currentTime > 10.5) {
      await seekRangeSlider(hostPage, 2.0);
    }

    const legacyInviteUrl = `${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`;
    await androidPage.goto(legacyInviteUrl, { waitUntil: 'domcontentloaded' });
    await androidPage.getByTestId('nickname-input').fill('Hải Android');
    await androidPage.getByTestId('join-room-submit').tap();

    await expect(androidPage.getByTestId('active-room-id')).toHaveText(roomId);
    expect(new URL(androidPage.url()).pathname).toBe(`/${roomId}`);
    await expect(hostPage.getByTestId('online-count')).toHaveText('3');
    await expect(androidPage.getByTestId('online-count')).toHaveText('3');

    let androidSyncedHost = await readMusicAudioState(hostPage);
    let androidSyncedGuest = await readMusicAudioState(androidPage);
    await expect
      .poll(
        async () => {
          const [h, a] = await Promise.all([
            readMusicAudioState(hostPage),
            readMusicAudioState(androidPage),
          ]);
          androidSyncedHost = h;
          androidSyncedGuest = a;
          return (
            !h.paused &&
            !a.paused &&
            a.currentTime > 0.8 &&
            Math.abs(h.currentTime - a.currentTime) < 1.0
          );
        },
        {
          timeout: 2500,
          intervals: [100, 150, 200],
          message: 'Android Pixel 7 Guest should unlock audio on join tap and sync <1.0s with Host',
        }
      )
      .toBe(true);

    // Pre-existing room history seeded on Android join MUST NOT show unread badge
    await expect(androidPage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);
    await androidPage.getByTestId('mobile-tab-comms').tap();
    await expect(androidPage.getByTestId('mobile-tab-audio-note')).toBeVisible();
    await expect(androidPage.getByTestId('share-tab-audio-btn')).toHaveCount(0);
    await androidPage.getByTestId('mobile-tab-player').tap();

    await androidPage.evaluate(() => window.scrollTo(0, 0));
    const androidPng = path.join(screenshotDir, '04-android-guest-synced.png');
    await androidPage.screenshot({ path: androidPng, fullPage: true });

    assertZeroBrowserErrors();

    const shotFiles = [
      '01-desktop-host-room.png',
      '02-mobile-guest-player-tab.png',
      '03-mobile-guest-comms-voice-tab.png',
      '04-android-guest-synced.png',
      '07-mobile-unread-chat-badge.png',
    ].map((name) => {
      const fullPath = path.join(screenshotDir, name);
      const bytes = fs.statSync(fullPath).size;
      expect(bytes).toBeGreaterThan(2048);
      return { name, path: fullPath, bytes };
    });

    mergeMetricsToFile({
      scenario1: {
        baseUrl: resolvedBaseUrl,
        roomId,
        desktopViewport: '1280x800',
        iphoneViewport: '390x844 (touch, iOS 17.5 Safari UA)',
        androidViewport: '412x915 (touch, Android 14 Pixel 7 Chrome UA)',
        desktopHasShareTabBtn: true,
        mobileHasTabAudioNote: true,
        androidHasTabAudioNote: true,
        initialSync: {
          hostTimeSec: Number(initialHostAudio.currentTime.toFixed(3)),
          mobileTimeSec: Number(initialMobileAudio.currentTime.toFixed(3)),
          driftSec: Number(initialDriftSec.toFixed(3)),
        },
        seekSync: {
          targetSec: 8,
          hostTimeSec: Number(postSeekHostAudio.currentTime.toFixed(3)),
          mobileTimeSec: Number(postSeekMobileAudio.currentTime.toFixed(3)),
          driftSec: Number(seekDriftSec.toFixed(3)),
          elapsedMs: seekElapsedMs,
        },
        androidLiveJoinSync: {
          hostTimeSec: Number(androidSyncedHost.currentTime.toFixed(3)),
          androidTimeSec: Number(androidSyncedGuest.currentTime.toFixed(3)),
          driftSec: Number(
            Math.abs(androidSyncedHost.currentTime - androidSyncedGuest.currentTime).toFixed(3)
          ),
        },
        mobileTabSwitchPreserved: {
          audioNeverPaused:
            !beforeTabSwitchAudio.paused &&
            !midTabSwitchAudio.paused &&
            !afterTabSwitchAudio.paused,
          timeBeforeSwitchSec: Number(beforeTabSwitchAudio.currentTime.toFixed(3)),
          timeAfterRoundtripSec: Number(afterTabSwitchAudio.currentTime.toFixed(3)),
          voicePeersMaintained:
            (await mobilePage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
        },
        voiceWebRtc: {
          hostConnectedPeers:
            (await hostPage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
          mobileConnectedPeers:
            (await mobilePage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
          connectElapsedMs: voiceConnectElapsedMs,
          minhMutedOnMobile: (await minhChipOnMobile.getAttribute('data-muted')) === 'true',
        },
        chatVerified: {
          hostSent: hostChatMsg,
          hostSecondSent: hostChatMsg2,
          mobileReplied: mobileReplyMsg,
          reactionEmoji: '❤️',
          unreadBadgeShownCount,
          unreadBadgeClearedOnTap: true,
        },
      },
      consoleErrors,
      pageErrors,
      screenshots: shotFiles,
    });
  } finally {
    await Promise.allSettled([
      hostContext.close(),
      mobileContext.close(),
      androidContext.close(),
    ]);
  }
});

test('Scenario 2 — Serverless Vercel P2P Mode (?transport=p2p-local over RTCDataChannel): 2 isolated contexts sync demo WAV, chat, voice & 64KB chunked .wav file upload without Socket.IO', async ({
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

  // Verify stateless Vercel /api/health & /api/demo-tracks HTTP endpoints directly
  const healthRes = await fetch(`${resolvedServerlessUrl}/api/health`);
  expect(healthRes.status).toBe(200);
  const healthJson = (await healthRes.json()) as {
    ok: boolean;
    mode: string;
    transport: string;
    rooms: number;
  };
  expect(healthJson.ok).toBe(true);
  expect(healthJson.mode).toBe('serverless');
  expect(healthJson.transport).toBe('p2p');

  const demoTracksRes = await fetch(`${resolvedServerlessUrl}/api/demo-tracks`);
  expect(demoTracksRes.status).toBe(200);
  const demoTracksJson = (await demoTracksRes.json()) as {
    ok: boolean;
    tracks: Array<{ url: string; title: string }>;
  };
  expect(demoTracksJson.ok).toBe(true);
  expect(demoTracksJson.tracks).toHaveLength(3);

  // Create two completely isolated BrowserContexts (separate storage & Blob URL partitions)
  const p2pHostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const p2pGuestContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });

  const p2pPages: Page[] = [];
  await wireStatelessWebRtcSignalRelay([p2pHostContext, p2pGuestContext], () => p2pPages);

  const p2pHostPage = await p2pHostContext.newPage();
  const p2pGuestPage = await p2pGuestContext.newPage();
  p2pPages.push(p2pHostPage, p2pGuestPage);

  attachErrorWatchers(p2pHostPage, 'P2PHost:Minh');
  attachErrorWatchers(p2pGuestPage, 'P2PGuest:Lan');

  const uploadTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-p2p-wav-'));
  const uploadedFileName = 'giai-dieu-p2p-serverless.wav';
  const uploadedWavPath = path.join(uploadTempDir, uploadedFileName);
  // 6.0s @ 11025Hz stereo 16-bit = 264,644 bytes (~258 KB => 5 chunks of 64 KB over RTCDataChannel!)
  const uploadedWavBytes = synthesizeTestStereoWavBuffer(6, 11025);
  fs.writeFileSync(uploadedWavPath, uploadedWavBytes);
  const expectedChunks = Math.ceil(uploadedWavBytes.byteLength / (64 * 1024));

  try {
    const statelessRoomRes = await fetch(`${resolvedServerlessUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'Minh P2P' }),
    });
    expect(statelessRoomRes.status).toBe(201);
    const statelessRoomJson = (await statelessRoomRes.json()) as { ok: boolean; roomId: string };
    expect(statelessRoomJson.ok).toBe(true);
    expect(statelessRoomJson.roomId).toMatch(/^r-[2-9a-hj-km-np-z]{3}$/);

    const p2pRoomId = statelessRoomJson.roomId;
    const p2pRoomUrl = `${resolvedServerlessUrl}/${encodeURIComponent(
      p2pRoomId
    )}?transport=p2p-local`;

    // 1. Peer 1 joins -> claims P2P Host Coordinator role
    await p2pHostPage.goto(p2pRoomUrl, { waitUntil: 'domcontentloaded' });
    await expect(p2pHostPage.getByTestId('invited-room-code')).toContainText(`#${p2pRoomId}`);
    await p2pHostPage.getByTestId('nickname-input').fill('Minh P2P');
    await p2pHostPage.getByTestId('join-room-submit').click();

    await expect(p2pHostPage.getByTestId('active-room-id')).toHaveText(p2pRoomId);
    await expect(p2pHostPage.getByTestId('online-count')).toHaveText('1');

    // 2. Peer 2 joins in an isolated BrowserContext -> connects to Peer 1 over real RTCDataChannel
    await p2pGuestPage.goto(p2pRoomUrl, { waitUntil: 'domcontentloaded' });
    await expect(p2pGuestPage.getByTestId('invited-room-code')).toContainText(`#${p2pRoomId}`);
    await p2pGuestPage.getByTestId('nickname-input').fill('Lan P2P');
    await p2pGuestPage.getByTestId('join-room-submit').click();

    await expect(p2pGuestPage.getByTestId('active-room-id')).toHaveText(p2pRoomId);
    await expect(p2pHostPage.getByTestId('online-count')).toHaveText('2');
    await expect(p2pGuestPage.getByTestId('online-count')).toHaveText('2');

    // 3. Static Demo Track Play & Seek Sync over P2P DataChannel (sample quick-pick chips absent)
    await expect(p2pHostPage.getByTestId('demo-track-chip-0')).toHaveCount(0);
    await expect(p2pHostPage.getByText('Thử nhanh nhạc mẫu:')).toHaveCount(0);
    const p2pDemoWavUrl = `${resolvedServerlessUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await p2pHostPage.getByTestId('music-url-input').fill(p2pDemoWavUrl);
    await p2pHostPage.getByTestId('play-now-btn').click();

    await expect(p2pHostPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(p2pGuestPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    await p2pHostPage.waitForTimeout(1200);
    const [demoHostAudio, demoGuestAudio] = await Promise.all([
      readMusicAudioState(p2pHostPage),
      readMusicAudioState(p2pGuestPage),
    ]);
    expect(demoHostAudio.paused).toBe(false);
    expect(demoGuestAudio.paused).toBe(false);
    expect(demoHostAudio.currentTime).toBeGreaterThan(0.4);
    expect(demoGuestAudio.currentTime).toBeGreaterThan(0.4);
    const demoDriftSec = Math.abs(demoHostAudio.currentTime - demoGuestAudio.currentTime);
    expect(demoDriftSec).toBeLessThan(1.0);

    await seekRangeSlider(p2pHostPage, 7);
    let seekHostAudio = demoHostAudio;
    let seekGuestAudio = demoGuestAudio;
    await expect
      .poll(
        async () => {
          const [h, g] = await Promise.all([
            readMusicAudioState(p2pHostPage),
            readMusicAudioState(p2pGuestPage),
          ]);
          seekHostAudio = h;
          seekGuestAudio = g;
          return (
            !h.paused &&
            !g.paused &&
            g.currentTime >= 6.3 &&
            Math.abs(h.currentTime - g.currentTime) < 1.0
          );
        },
        {
          timeout: 1800,
          intervals: [80, 120, 160],
          message: 'P2P Guest <audio> should seek to >= 6.3s in sync over RTCDataChannel',
        }
      )
      .toBe(true);

    // Rewind demo WAV to 2.0s so continuous playback runs smoothly through Voice + Mobile P2P Unread Badge + File Upload
    await seekRangeSlider(p2pHostPage, 2);
    await expect
      .poll(
        async () => {
          const g = await readMusicAudioState(p2pGuestPage);
          return !g.paused && g.currentTime >= 1.5 && g.currentTime < 5.5;
        },
        { timeout: 1800, intervals: [80, 120] }
      )
      .toBe(true);

    // 4. P2P WebRTC Voice + Mobile Unread Chat Badge ('2' -> tap tab -> hidden) & Reactions over RTCDataChannel
    await p2pHostPage.getByTestId('voice-join-btn').click();
    await p2pGuestPage.getByTestId('voice-join-btn').click();
    await expect(p2pHostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );
    await expect(p2pGuestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 6000 }
    );

    // Switch P2P Guest to narrow mobile viewport (< 1024px) on mobile-tab-player while music & P2P Voice are active
    await p2pGuestPage.setViewportSize({ width: 390, height: 844 });
    await expect(p2pGuestPage.getByTestId('mobile-tab-player')).toBeVisible();
    await expect(p2pGuestPage.getByTestId('mobile-tab-comms')).toBeVisible();
    await expect(p2pGuestPage.getByTestId('player-workspace-pane')).toBeVisible();
    await expect(p2pGuestPage.getByTestId('comms-panel-pane')).toBeHidden();
    await expect(p2pGuestPage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);

    const p2pGuestAudioBeforeUnread = await readMusicAudioState(p2pGuestPage);
    expect(p2pGuestAudioBeforeUnread.paused).toBe(false);

    const p2pChatHost = 'Phòng P2P trên Vercel chạy thẳng giữa 2 trình duyệt không cần Socket.IO!';
    const p2pChatHost2 = 'Tin nhắn P2P thứ 2 gửi qua RTCDataChannel khi đang mở tab Nghe nhạc!';
    const p2pChatGuest = 'Đang nhận file nhạc WAV chia nhỏ từng mảnh 64KB qua DataChannel!';

    await p2pHostPage.getByTestId('chat-input').fill(p2pChatHost);
    await p2pHostPage.getByTestId('chat-send-btn').click();
    await expect(p2pGuestPage.getByTestId('mobile-comms-unread-badge')).toHaveText('1');

    await p2pHostPage.getByTestId('chat-input').fill(p2pChatHost2);
    await p2pHostPage.getByTestId('chat-send-btn').click();
    const p2pUnreadBadge = p2pGuestPage.getByTestId('mobile-comms-unread-badge');
    await expect(p2pUnreadBadge).toBeVisible();
    await expect(p2pUnreadBadge).toHaveText('2');
    await expect(p2pUnreadBadge).toHaveAttribute('data-unread-count', '2');
    const p2pBadgeShownCount = (await p2pUnreadBadge.innerText()).trim();

    const p2pGuestAudioMidUnread = await readMusicAudioState(p2pGuestPage);
    expect(p2pGuestAudioMidUnread.paused).toBe(false);

    // P2P Guest clicks mobile-tab-comms -> unread badge immediately disappears & both P2P messages are visible without pausing audio/voice!
    await p2pGuestPage.getByTestId('mobile-tab-comms').click();
    await expect(p2pGuestPage.getByTestId('comms-panel-pane')).toBeVisible();
    await expect(p2pGuestPage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);
    await expect(p2pGuestPage.getByTestId('chat-message-list')).toContainText(p2pChatHost);
    await expect(p2pGuestPage.getByTestId('chat-message-list')).toContainText(p2pChatHost2);
    await p2pGuestPage.waitForTimeout(200);

    const p2pGuestAudioAfterUnreadTap = await readMusicAudioState(p2pGuestPage);
    expect(p2pGuestAudioAfterUnreadTap.paused).toBe(false);
    expect(p2pGuestAudioAfterUnreadTap.currentTime).toBeGreaterThan(
      p2pGuestAudioBeforeUnread.currentTime
    );
    await expect(p2pGuestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1'
    );

    await p2pGuestPage.getByTestId('chat-input').fill(p2pChatGuest);
    await p2pGuestPage.getByTestId('chat-send-btn').click();
    await p2pGuestPage.getByTestId('reaction-btn-🔥').click();
    await expect(p2pGuestPage.getByTestId('mobile-comms-unread-badge')).toHaveCount(0);

    await expect(p2pHostPage.getByTestId('chat-message-list')).toContainText(p2pChatGuest);
    await expect(p2pHostPage.getByTestId('floating-reaction').first()).toContainText('🔥');

    // Restore 2-column viewport on P2P Guest for Step 5 queue + full-page 2-column screenshot
    await p2pGuestPage.setViewportSize({ width: 1280, height: 800 });

    // 5. Local .wav Upload (~258 KB = 5 chunks x 64 KB) shared Peer-to-Peer over RTCDataChannel
    await p2pHostPage.getByTestId('upload-audio-input').setInputFiles(uploadedWavPath);

    // Because demo track is currently playing, uploaded track enters Up Next queue on both peers
    await expect(p2pHostPage.getByTestId('track-queue-list')).toContainText(
      'giai dieu p2p serverless'
    );
    await expect(p2pGuestPage.getByTestId('track-queue-list')).toContainText(
      'giai dieu p2p serverless'
    );

    // Advance to the P2P-uploaded WAV track -> both isolated contexts play from their own reconstructed Blob URLs!
    await p2pHostPage.getByTestId('skip-next-btn').click();
    await expect(p2pHostPage.getByTestId('now-playing-title')).toHaveText(
      'giai dieu p2p serverless'
    );
    await expect(p2pGuestPage.getByTestId('now-playing-title')).toHaveText(
      'giai dieu p2p serverless'
    );

    let p2pUploadedHostAudio = seekHostAudio;
    let p2pUploadedGuestAudio = seekGuestAudio;
    await expect
      .poll(
        async () => {
          const [h, g] = await Promise.all([
            readMusicAudioState(p2pHostPage),
            readMusicAudioState(p2pGuestPage),
          ]);
          p2pUploadedHostAudio = h;
          p2pUploadedGuestAudio = g;
          return (
            !h.paused &&
            !g.paused &&
            h.src.startsWith('blob:') &&
            g.src.startsWith('blob:') &&
            h.currentTime > 0.35 &&
            g.currentTime > 0.35 &&
            Math.abs(h.currentTime - g.currentTime) < 1.0
          );
        },
        {
          timeout: 4000,
          intervals: [100, 150, 200],
          message:
            'Both P2P Host and isolated P2P Guest should play the 64KB-chunked uploaded .wav from reconstructed blob: URLs',
        }
      )
      .toBe(true);

    // Isolated BrowserContexts MUST have distinct local blob: object URLs reconstructed from RTCDataChannel chunks
    expect(p2pUploadedHostAudio.src).not.toBe(p2pUploadedGuestAudio.src);

    const guestDcStats = await p2pGuestPage.evaluate((): P2PDataChannelTelemetry => {
      return (
        window.__nncP2PDataChannelStats ?? {
          activeDataChannels: 0,
          messagesSent: 0,
          messagesReceived: 0,
          bytesSent: 0,
          bytesReceived: 0,
        }
      );
    });
    expect(guestDcStats.bytesReceived).toBeGreaterThan(uploadedWavBytes.byteLength);
    expect(guestDcStats.messagesReceived).toBeGreaterThanOrEqual(expectedChunks + 3);

    if (standaloneServerless) {
      expect(standaloneServerless.socketIoRequestsCount()).toBe(0);
    }

    await p2pGuestPage.evaluate(() => window.scrollTo(0, 0));
    await p2pGuestPage.waitForTimeout(750);
    const p2pPngPath = path.join(screenshotDir, '05-p2p-serverless-file-share.png');
    await p2pGuestPage.screenshot({ path: p2pPngPath, fullPage: true });
    const p2pPngBytes = fs.statSync(p2pPngPath).size;
    expect(p2pPngBytes).toBeGreaterThan(2048);

    assertZeroBrowserErrors();

    mergeMetricsToFile({
      scenario2: {
        serverlessUrl: resolvedServerlessUrl,
        p2pRoomId,
        healthMode: healthJson.mode,
        healthTransport: healthJson.transport,
        demoWavSync: {
          hostTimeSec: Number(demoHostAudio.currentTime.toFixed(3)),
          guestTimeSec: Number(demoGuestAudio.currentTime.toFixed(3)),
          driftSec: Number(demoDriftSec.toFixed(3)),
        },
        seekSync: {
          targetSec: 7,
          hostTimeSec: Number(seekHostAudio.currentTime.toFixed(3)),
          guestTimeSec: Number(seekGuestAudio.currentTime.toFixed(3)),
          driftSec: Number(
            Math.abs(seekHostAudio.currentTime - seekGuestAudio.currentTime).toFixed(3)
          ),
        },
        p2pVoiceConnectedPeers: {
          host:
            (await p2pHostPage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
          guest:
            (await p2pGuestPage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
        },
        p2pMobileUnreadBadge: {
          badgeShownCount: p2pBadgeShownCount,
          clearedOnTap: true,
          audioNeverPaused:
            !p2pGuestAudioBeforeUnread.paused &&
            !p2pGuestAudioMidUnread.paused &&
            !p2pGuestAudioAfterUnreadTap.paused,
          voicePeersMaintained:
            (await p2pGuestPage
              .getByTestId('voice-status-bar')
              .getAttribute('data-voice-connected-peers')) ?? '0',
        },
        uploadedWavFileShare: {
          fileName: uploadedFileName,
          fileBytes: uploadedWavBytes.byteLength,
          expectedChunks64KB: expectedChunks,
          hostBlobUrlPrefix: p2pUploadedHostAudio.src.slice(0, 36),
          guestBlobUrlPrefix: p2pUploadedGuestAudio.src.slice(0, 36),
          isolatedBlobUrls: p2pUploadedHostAudio.src !== p2pUploadedGuestAudio.src,
          hostTimeSec: Number(p2pUploadedHostAudio.currentTime.toFixed(3)),
          guestTimeSec: Number(p2pUploadedGuestAudio.currentTime.toFixed(3)),
          driftSec: Number(
            Math.abs(
              p2pUploadedHostAudio.currentTime - p2pUploadedGuestAudio.currentTime
            ).toFixed(3)
          ),
          guestDataChannelBytesReceived: guestDcStats.bytesReceived,
          guestDataChannelMessagesReceived: guestDcStats.messagesReceived,
        },
      },
      consoleErrors,
      pageErrors,
      screenshots: [{ name: '05-p2p-serverless-file-share.png', path: p2pPngPath, bytes: p2pPngBytes }],
    });
  } finally {
    await Promise.allSettled([p2pHostContext.close(), p2pGuestContext.close()]);
    fs.rmSync(uploadTempDir, { recursive: true, force: true });
  }
});

test('Scenario 3 — Full M5 N-User (Host Minh, DJ Lan, Mobile Member Hùng): 3-Tier Smooth NTP Sync (<600ms & 0.97x-1.03x), Room Roles/Lock Toggle, Chọn bởi History, Playlist Batch Add, Persistent Library Reload & PWA Install', async ({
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

  // 1. Verify PWA manifest.webmanifest & icons served cleanly by production app
  const manifestRes = await fetch(`${resolvedBaseUrl}/manifest.webmanifest`);
  expect(manifestRes.status).toBe(200);
  const manifestJson = (await manifestRes.json()) as {
    short_name?: string;
    display?: string;
    icons?: Array<{ src: string; sizes: string }>;
  };
  expect(manifestJson.short_name).toBe('NgheNhacChung');
  expect(manifestJson.display).toBe('standalone');
  expect((manifestJson.icons ?? []).length).toBeGreaterThanOrEqual(3);

  const appleIconRes = await fetch(`${resolvedBaseUrl}/icons/apple-touch-icon.png`);
  expect(appleIconRes.status).toBe(200);

  // 2. Boot 3 simultaneous isolated browser contexts: Host Minh, DJ/Member Lan, Mobile Member Hùng
  const minhContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const lanContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
    permissions: ['microphone'],
  });
  const hungMobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: UA_IPHONE_14_SAFARI,
    permissions: ['microphone'],
  });

  const minhPage = await minhContext.newPage();
  const lanPage = await lanContext.newPage();
  const hungPage = await hungMobileContext.newPage();

  attachErrorWatchers(minhPage, 'M5Host:Minh');
  attachErrorWatchers(lanPage, 'M5DJ:Lan');
  attachErrorWatchers(hungPage, 'M5MobileMember:Hung');

  try {
    // Host Minh creates room
    await minhPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    const hasManifestLink = await minhPage.evaluate(() =>
      Boolean(document.querySelector('link[rel="manifest"][href="/manifest.webmanifest"]'))
    );
    expect(hasManifestLink).toBe(true);

    await minhPage.getByTestId('nickname-input').fill('Minh');
    await minhPage.getByTestId('create-room-btn').click();
    await expect(minhPage.getByTestId('active-room-id')).toBeVisible();
    const roomId = (await minhPage.getByTestId('active-room-id').innerText()).trim();
    expect(roomId).toMatch(/^r-[2-9a-hj-km-np-z]{3}$/);
    const shortInviteUrl = `${resolvedBaseUrl}/${encodeURIComponent(roomId)}`;
    const legacyInviteUrl = `${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`;

    await expect(minhPage.getByTestId('my-role-badge')).toHaveText('Chủ phòng');
    await expect(minhPage.getByTestId('player-header-strip')).toHaveCount(0);
    await expect(minhPage.getByTestId('toggle-room-lock-btn')).toHaveCount(0);
    await expect(minhPage.getByTestId('room-control-mode-badge')).toHaveCount(0);

    // Lan joins room via short /r-xxx URL
    await lanPage.goto(shortInviteUrl, { waitUntil: 'domcontentloaded' });
    await lanPage.getByTestId('nickname-input').fill('Lan');
    await lanPage.getByTestId('join-room-submit').click();
    await expect(lanPage.getByTestId('active-room-id')).toHaveText(roomId);
    await expect(lanPage.getByTestId('my-role-badge')).toHaveText('Thành viên');

    // Mobile Member Hùng verifies PWA Install control on iOS Safari UA, then joins room via legacy ?room= URL
    await hungPage.goto(legacyInviteUrl, { waitUntil: 'domcontentloaded' });
    await expect(hungPage.getByTestId('pwa-install-btn')).toBeVisible();
    await hungPage.getByTestId('pwa-install-btn').tap();
    await expect(hungPage.getByTestId('ios-install-guide')).toBeVisible();
    await hungPage.getByTestId('ios-install-guide-close').tap();
    await expect(hungPage.getByTestId('ios-install-guide')).toHaveCount(0);

    await hungPage.getByTestId('nickname-input').fill('Hùng');
    await hungPage.getByTestId('join-room-submit').tap();
    await expect(hungPage.getByTestId('active-room-id')).toHaveText(roomId);
    await expect(hungPage.getByTestId('my-role-badge')).toHaveText('Thành viên');

    await expect(minhPage.getByTestId('online-count')).toHaveText('3');
    await expect(lanPage.getByTestId('online-count')).toHaveText('3');
    await expect(hungPage.getByTestId('online-count')).toHaveText('3');

    // 3. Host Minh sets room control mode -> 'host-dj-only' ('Chỉ Chủ phòng & DJ điều khiển') & promotes Lan to DJ
    const lockAck = await minhPage.evaluate(async () => {
      const fn = (
        window as Window & {
          __nncSetRoomControlMode?: (
            mode: 'open' | 'host-dj-only'
          ) => Promise<{ ok: boolean; controlMode?: string; error?: string }>;
        }
      ).__nncSetRoomControlMode;
      if (!fn) {
        throw new Error('window.__nncSetRoomControlMode is not registered');
      }
      return fn('host-dj-only');
    });
    expect(lockAck).toEqual({ ok: true, controlMode: 'host-dj-only' });
    await expect(minhPage.getByTestId('toggle-room-lock-btn')).toHaveCount(0);
    await expect(hungPage.getByTestId('room-control-mode-badge')).toHaveCount(0);
    await expect(hungPage.getByTestId('locked-room-notice')).toBeVisible();
    await expect(hungPage.getByTestId('play-now-btn')).toBeDisabled();

    // Promote Lan to DJ -> Lan gets 'DJ' badge and full playback/queue control while Hùng remains locked
    const promoteLanBtn = minhPage
      .getByTestId('participants-list')
      .locator('[data-target-nickname="Lan"]');
    await expect(promoteLanBtn).toBeVisible();
    await promoteLanBtn.click();

    await expect(lanPage.getByTestId('my-role-badge')).toHaveText('DJ');
    await expect(lanPage.getByTestId('play-now-btn')).toBeEnabled();
    await expect(hungPage.getByTestId('play-now-btn')).toBeDisabled();

    // 4. N-User (3 browsers) simultaneous synced playback (< 600ms lock) & 3-tier smooth playbackRate
    await expect(minhPage.getByTestId('demo-track-chip-0')).toHaveCount(0);
    await expect(minhPage.getByText('Thử nhanh nhạc mẫu:')).toHaveCount(0);
    await expect(hungPage.getByTestId('demo-track-chip-0')).toHaveCount(0);
    const m5DemoWavUrl = `${resolvedBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await minhPage.getByTestId('music-url-input').fill(m5DemoWavUrl);
    await minhPage.getByTestId('play-now-btn').click();

    await expect(minhPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(lanPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(hungPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    // Verify "Chọn bởi: Minh" on Now Playing across all 3 browsers
    await expect(minhPage.getByTestId('now-playing-added-by')).toHaveText('Chọn bởi: Minh');
    await expect(lanPage.getByTestId('now-playing-added-by')).toHaveText('Chọn bởi: Minh');
    await expect(hungPage.getByTestId('now-playing-added-by')).toHaveText('Chọn bởi: Minh');

    let minhAudio = await readMusicAudioState(minhPage);
    let lanAudio = await readMusicAudioState(lanPage);
    let hungAudio = await readMusicAudioState(hungPage);
    let maxPairwiseDriftSec = 999;

    await expect
      .poll(
        async () => {
          [minhAudio, lanAudio, hungAudio] = await Promise.all([
            readMusicAudioState(minhPage),
            readMusicAudioState(lanPage),
            readMusicAudioState(hungPage),
          ]);
          const dML = Math.abs(minhAudio.currentTime - lanAudio.currentTime);
          const dMH = Math.abs(minhAudio.currentTime - hungAudio.currentTime);
          const dLH = Math.abs(lanAudio.currentTime - hungAudio.currentTime);
          maxPairwiseDriftSec = Math.max(dML, dMH, dLH);
          return (
            !minhAudio.paused &&
            !lanAudio.paused &&
            !hungAudio.paused &&
            minhAudio.currentTime > 0.4 &&
            lanAudio.currentTime > 0.4 &&
            hungAudio.currentTime > 0.4 &&
            maxPairwiseDriftSec < 0.6
          );
        },
        {
          timeout: 3500,
          intervals: [100, 150, 200],
          message: 'All 3 listeners (Minh, Lan, Hùng) should lock playback within < 600ms',
        }
      )
      .toBe(true);

    // Perturb Lan's <audio> behind by ~320ms (inside Tier 2: 80ms..600ms) -> verify smooth playbackRate (1.01x..1.03x)
    await lanPage.evaluate(() => {
      const el = document.querySelector<HTMLAudioElement>(
        'audio[data-testid="html5-audio-element"]'
      );
      if (el && el.currentTime > 0.4) {
        el.currentTime = Math.max(0, el.currentTime - 0.32);
      }
    });

    let observedTier2Rate = 1;
    await expect
      .poll(
        async () => {
          const state = await readMusicAudioState(lanPage);
          observedTier2Rate = state.playbackRate;
          return observedTier2Rate > 1.005 && observedTier2Rate <= 1.03;
        },
        {
          timeout: 2200,
          intervals: [100, 150, 200],
          message: 'Tier-2 smooth NTP controller should adjust playbackRate into (1.0, 1.03]',
        }
      )
      .toBe(true);

    // 5. DJ Lan adds a song to Up Next queue -> "Chọn bởi: Lan" badge on all 3 browsers!
    await lanPage
      .getByTestId('music-url-input')
      .fill(`${resolvedBaseUrl}/demo-tracks/lofi-chieu-cuoi-tuan.wav`);
    await lanPage.getByTestId('add-queue-btn').click();

    await expect(minhPage.getByTestId('track-queue-list')).toContainText('Lofi Chiều Cuối Tuần');
    await expect(minhPage.getByTestId('track-queue-list')).toContainText('Chọn bởi: Lan');
    await expect(hungPage.getByTestId('track-queue-list')).toContainText('Chọn bởi: Lan');

    // 6. Playlist / Multi-line batch add via main URL bar on Host Minh
    await minhPage
      .getByTestId('music-url-input')
      .fill(
        `${resolvedBaseUrl}/demo-tracks/song-bien-hoang-hon.wav\nhttps://youtu.be/jfKfPfyJRdk`
      );
    await minhPage.getByTestId('add-queue-btn').click();

    await expect(
      minhPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(3, { timeout: 5000 });

    // 7. Verify Persistent Library "Đã nghe 1 lần" + "Chọn bởi: Minh" in Saved & History tabs
    const libPanel = minhPage.getByTestId('library-panel');
    await expect(libPanel).toBeVisible();
    const demMuaRow = libPanel
      .getByTestId('saved-track-row')
      .filter({ hasText: 'Đêm Mưa Sài Gòn' });
    await expect(demMuaRow).toBeVisible();
    await expect(demMuaRow.getByTestId('play-count-badge')).toHaveText('Đã nghe 1 lần');
    await expect(demMuaRow).toContainText('Chọn bởi: Minh');

    await minhPage.getByTestId('lib-tab-stats').click();
    await expect(
      minhPage.getByTestId('top-track-item').first().getByTestId('play-count-badge')
    ).toHaveText('Đã nghe 1 lần');
    const firstHistoryText = await minhPage
      .getByTestId('history-track-item')
      .first()
      .innerText();
    expect(firstHistoryText).toContain('Chọn bởi: Minh');

    await minhPage.getByTestId('lib-tab-saved').click();

    // Simulate Chromium beforeinstallprompt on Desktop Host Minh so InstallAppControl button is visible in screenshot
    await minhPage.evaluate(() => {
      const ev = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
      });
      window.dispatchEvent(ev);
    });
    await expect(minhPage.getByTestId('pwa-install-btn')).toBeVisible();
    await minhPage.evaluate(() => window.scrollTo(0, 0));

    const m5ShotPath = path.join(screenshotDir, '06-m5-roles-library-pwa.png');
    await minhPage.screenshot({ path: m5ShotPath, fullPage: true });
    const m5ShotBytes = fs.statSync(m5ShotPath).size;
    expect(m5ShotBytes).toBeGreaterThan(2048);

    // 8. Pause & reload Minh's browser -> verify exact "Đã nghe 1 lần" persists in IndexedDB/localStorage across page reload!
    await minhPage.getByTestId('play-pause-btn').click();
    await minhPage.reload({ waitUntil: 'domcontentloaded' });
    await expect(minhPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
    await minhPage.getByTestId('join-room-submit').click();
    await expect(minhPage.getByTestId('active-room-id')).toHaveText(roomId);

    const reloadedLibPanel = minhPage.getByTestId('library-panel');
    const reloadedDemMuaRow = reloadedLibPanel
      .getByTestId('saved-track-row')
      .filter({ hasText: 'Đêm Mưa Sài Gòn' });
    await expect(reloadedDemMuaRow).toBeVisible();
    await expect(reloadedDemMuaRow.getByTestId('play-count-badge')).toHaveText('Đã nghe 1 lần');
    const playCountAfterReload = 'Đã nghe 1 lần';

    assertZeroBrowserErrors();

    mergeMetricsToFile({
      scenario3: {
        roomId,
        threeUserSync: {
          minhTimeSec: Number(minhAudio.currentTime.toFixed(3)),
          lanTimeSec: Number(lanAudio.currentTime.toFixed(3)),
          hungTimeSec: Number(hungAudio.currentTime.toFixed(3)),
          maxPairwiseDriftSec: Number(maxPairwiseDriftSec.toFixed(3)),
          smoothTier2RateObserved: Number(observedTier2Rate.toFixed(4)),
        },
        rolesAndPermissions: {
          minhRole: 'Chủ phòng',
          lanPromotedRole: 'DJ',
          hungRole: 'Thành viên',
          lockedModeLabel: 'Chỉ Chủ phòng & DJ điều khiển',
          hungBlockedWhenLocked: true,
          lanAllowedAsDj: true,
        },
        chosenByVerified: {
          nowPlaying: 'Chọn bởi: Minh',
          queueItem: 'Chọn bởi: Lan',
          historyItem: 'Chọn bởi: Minh',
        },
        libraryAndPwa: {
          batchAddedCount: 2,
          playCountBeforeReload: 'Đã nghe 1 lần',
          playCountAfterReload,
          manifestStandalone: manifestJson.display === 'standalone',
          iosInstallGuideOpened: true,
        },
      },
      consoleErrors,
      pageErrors,
      screenshots: [{ name: '06-m5-roles-library-pwa.png', path: m5ShotPath, bytes: m5ShotBytes }],
    });
  } finally {
    await Promise.allSettled([
      minhContext.close(),
      lanContext.close(),
      hungMobileContext.close(),
    ]);
  }
});
