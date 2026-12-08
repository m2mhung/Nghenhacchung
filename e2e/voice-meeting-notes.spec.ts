import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import { CHROMIUM_MEDIA_LAUNCH_ARGS } from '../playwright.config.js';
import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import {
  createVercelStatelessServer,
  type StatelessVercelServerInstance,
} from './vercelStatelessServer.js';

interface MockSpeechPageGlobals {
  __nncEmitMockSpeech?: (text: string, isFinal: boolean) => boolean;
  __nncIsSpeechRecognitionActive?: () => boolean;
  __nncGetSpeechLang?: () => string | null;
}

interface MusicAudioDomState {
  exists: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  currentTime: number;
}

const UA_DESKTOP_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_MOBILE_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

async function installDeterministicMockSpeechRecognition(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    interface InternalSpeechRec {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      active: boolean;
      onstart: (() => void) | null;
      onresult: ((ev: unknown) => void) | null;
      onerror: ((ev: unknown) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
      abort: () => void;
    }

    let currentActive: InternalSpeechRec | null = null;

    class DeterministicSpeechRecognition implements InternalSpeechRec {
      public continuous = false;
      public interimResults = false;
      public lang = 'vi-VN';
      public active = false;
      public onstart: (() => void) | null = null;
      public onresult: ((ev: unknown) => void) | null = null;
      public onerror: ((ev: unknown) => void) | null = null;
      public onend: (() => void) | null = null;

      public start(): void {
        this.active = true;
        currentActive = this;
        this.onstart?.();
      }

      public stop(): void {
        const wasActive = this.active;
        this.active = false;
        if (currentActive === this) {
          currentActive = null;
        }
        if (wasActive) {
          this.onend?.();
        }
      }

      public abort(): void {
        const wasActive = this.active;
        this.active = false;
        if (currentActive === this) {
          currentActive = null;
        }
        if (wasActive) {
          this.onend?.();
        }
      }
    }

    const win = window as unknown as Record<string, unknown> & MockSpeechPageGlobals;
    win.SpeechRecognition = DeterministicSpeechRecognition;
    win.webkitSpeechRecognition = DeterministicSpeechRecognition;

    win.__nncIsSpeechRecognitionActive = () => Boolean(currentActive && currentActive.active);
    win.__nncGetSpeechLang = () => (currentActive ? currentActive.lang : null);
    win.__nncEmitMockSpeech = (text: string, isFinal: boolean): boolean => {
      if (!currentActive || !currentActive.active) {
        return false;
      }
      currentActive.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal,
            length: 1,
            0: {
              transcript: text,
              confidence: 0.98,
            },
          },
        },
      });
      return true;
    };
  });
}

async function installUnsupportedSpeechEnvironment(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    delete win.SpeechRecognition;
    delete win.webkitSpeechRecognition;
  });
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

async function readMusicAudioState(page: Page): Promise<MusicAudioDomState> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLAudioElement>(
      'audio[data-testid="html5-audio-element"]'
    );
    if (!el) {
      return {
        exists: false,
        paused: true,
        muted: false,
        volume: 0,
        currentTime: 0,
      };
    }
    return {
      exists: true,
      paused: el.paused,
      muted: el.muted,
      volume: Number.isFinite(el.volume) ? el.volume : 0,
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
    };
  });
}

async function assertZeroHorizontalOverflow(page: Page, contextLabel: string): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    dims.scrollWidth,
    `[${contextLabel}] Expected 0px horizontal overflow (scrollWidth=${dims.scrollWidth} <= innerWidth=${dims.innerWidth})`
  ).toBeLessThanOrEqual(dims.innerWidth);
}

function appendErrorsToVerifyMetricsIfPresent(
  consoleErrors: string[],
  pageErrors: string[]
): void {
  const metricsPath = process.env.VERIFY_UI_METRICS_FILE;
  if (!metricsPath || (consoleErrors.length === 0 && pageErrors.length === 0)) {
    return;
  }
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(metricsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(metricsPath, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const prevConsole = Array.isArray(existing.consoleErrors) ? existing.consoleErrors : [];
  const prevPage = Array.isArray(existing.pageErrors) ? existing.pageErrors : [];
  fs.writeFileSync(
    metricsPath,
    JSON.stringify(
      {
        ...existing,
        consoleErrors: [...prevConsole, ...consoleErrors],
        pageErrors: [...prevPage, ...pageErrors],
      },
      null,
      2
    ),
    'utf8'
  );
}

function isClientDistFresh(rootDir: string, clientDistDir: string): boolean {
  const indexHtml = path.join(clientDistDir, 'index.html');
  const demoWav = path.join(clientDistDir, 'demo-tracks', 'dem-mua-sai-gon.wav');
  if (!fs.existsSync(indexHtml) || !fs.existsSync(demoWav)) {
    return false;
  }
  const distMtime = fs.statSync(indexHtml).mtimeMs;
  const watchFiles = [
    path.join(rootDir, 'public', 'sw.js'),
    path.join(rootDir, 'src', 'shared', 'meetingMinutesEngine.ts'),
    path.join(rootDir, 'src', 'shared', 'types.ts'),
    path.join(rootDir, 'src', 'client', 'App.tsx'),
    path.join(rootDir, 'src', 'client', 'context', 'RoomContext.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'comms', 'VoiceChatBar.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'comms', 'CommsPanel.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'meeting-notes', 'useVoiceMeetingRecorder.ts'),
    path.join(rootDir, 'src', 'client', 'features', 'meeting-notes', 'MeetingNotesStrip.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'meeting-notes', 'MeetingMinutesModal.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'meeting-notes', 'index.ts'),
  ];
  return watchFiles.every((f) => !fs.existsSync(f) || fs.statSync(f).mtimeMs <= distMtime);
}

let ephemeralStatefulServer: AppServerInstance | null = null;
let ephemeralServerlessServer: StatelessVercelServerInstance | null = null;
let ephemeralTempDir: string | null = null;
let statefulBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';
let serverlessBaseUrl = process.env.VERIFY_UI_SERVERLESS_URL ?? '';

test.beforeAll(async () => {
  if (statefulBaseUrl && serverlessBaseUrl) {
    return;
  }

  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');

  if (!isClientDistFresh(rootDir, clientDistDir)) {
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

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-voice-meeting-notes-e2e-'));

  if (!statefulBaseUrl) {
    ephemeralStatefulServer = createAppServer({
      uploadsDir: path.join(ephemeralTempDir, 'uploads'),
      demoTracksDir: path.join(ephemeralTempDir, 'demo-tracks'),
      clientDistDir,
    });
    const startedStateful = await ephemeralStatefulServer.start(0, '127.0.0.1');
    statefulBaseUrl = startedStateful.url;
  }

  if (!serverlessBaseUrl) {
    ephemeralServerlessServer = createVercelStatelessServer({ clientDistDir });
    const startedServerless = await ephemeralServerlessServer.start(0, '127.0.0.1');
    serverlessBaseUrl = startedServerless.url;
  }
});

test.afterAll(async () => {
  if (ephemeralStatefulServer) {
    await ephemeralStatefulServer.close();
    ephemeralStatefulServer = null;
  }
  if (ephemeralServerlessServer) {
    await ephemeralServerlessServer.close();
    ephemeralServerlessServer = null;
  }
  if (ephemeralTempDir && fs.existsSync(ephemeralTempDir)) {
    fs.rmSync(ephemeralTempDir, { recursive: true, force: true });
    ephemeralTempDir = null;
  }
});

async function runDualClientVoiceMeetingFlow(params: {
  dedicatedBrowser: Browser;
  mode: 'socketio' | 'p2p';
  baseUrl: string;
  shotDir: string;
}): Promise<void> {
  const { dedicatedBrowser, mode, baseUrl, shotDir } = params;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const hostContext = await dedicatedBrowser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_CHROME,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const guestContext = await dedicatedBrowser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_MOBILE_IPHONE,
    hasTouch: true,
    isMobile: true,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const fallbackContext = await dedicatedBrowser.newContext({
    viewport: { width: 375, height: 812 },
    userAgent: UA_MOBILE_IPHONE,
    hasTouch: true,
    isMobile: true,
    permissions: ['microphone'],
  });

  await installDeterministicMockSpeechRecognition(hostContext);
  await installDeterministicMockSpeechRecognition(guestContext);
  await installUnsupportedSpeechEnvironment(fallbackContext);

  const relayPages: Page[] = [];
  if (mode === 'p2p') {
    await wireStatelessWebRtcSignalRelay(
      [hostContext, guestContext, fallbackContext],
      () => relayPages
    );
  }

  const hostPage = await hostContext.newPage();
  const guestPage = await guestContext.newPage();
  relayPages.push(hostPage, guestPage);

  const attachWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${mode}:${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`[${mode}:${label} console.error] ${msg.text()}`);
      }
    });
  };

  attachWatchers(hostPage, 'Host:Minh');
  attachWatchers(guestPage, 'Guest:Lan');

  try {
    // 1. Host (Minh, Desktop 1280x800) & Guest (Lan, Mobile 375x812) join the same room
    let roomId = '';
    if (mode === 'socketio') {
      await hostPage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await expect(hostPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
      await hostPage.getByTestId('nickname-input').fill('Minh');
      await hostPage.getByTestId('create-room-btn').click();
      await expect(hostPage.getByTestId('active-room-id')).toBeVisible();
      roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();

      await guestPage.goto(`${baseUrl}/${encodeURIComponent(roomId)}`, {
        waitUntil: 'domcontentloaded',
      });
      await expect(guestPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
      await guestPage.getByTestId('nickname-input').fill('Lan');
      await guestPage.getByTestId('join-room-submit').click();
    } else {
      const roomRes = await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: 'Minh' }),
      });
      expect(roomRes.status).toBe(201);
      const roomJson = (await roomRes.json()) as { ok: boolean; roomId: string };
      expect(roomJson.ok).toBe(true);
      roomId = roomJson.roomId;

      const p2pUrl = `${baseUrl}/${encodeURIComponent(roomId)}?transport=p2p-local`;
      await hostPage.goto(p2pUrl, { waitUntil: 'domcontentloaded' });
      await expect(hostPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
      await hostPage.getByTestId('nickname-input').fill('Minh');
      await hostPage.getByTestId('join-room-submit').click();
      await expect(hostPage.getByTestId('active-room-id')).toHaveText(roomId);

      await guestPage.goto(p2pUrl, { waitUntil: 'domcontentloaded' });
      await expect(guestPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
      await guestPage.getByTestId('nickname-input').fill('Lan');
      await guestPage.getByTestId('join-room-submit').click();
    }

    await expect(hostPage.getByTestId('online-count')).toHaveText('2');
    await expect(guestPage.getByTestId('online-count-mobile')).toHaveText('2');

    // Start playing a demo WAV track & set volume slider to 100%
    const demoWavUrl = `${baseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await hostPage.getByTestId('music-url-input').fill(demoWavUrl);
    await hostPage.getByTestId('play-now-btn').click();
    await hostPage.getByTestId('music-volume-slider').fill('100');

    await expect(hostPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(guestPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await guestPage.getByTestId('music-volume-slider').fill('100');

    // Both join Voice Chat (connectedCount >= 1)
    await hostPage.getByTestId('voice-join-btn').click();
    await guestPage.getByTestId('mobile-tab-comms').click();
    await expect(guestPage.getByTestId('voice-join-btn')).toBeVisible();
    await guestPage.getByTestId('voice-join-btn').click();

    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );
    await expect(guestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );

    await expect
      .poll(async () => {
        const [a, b] = await Promise.all([
          readMusicAudioState(hostPage),
          readMusicAudioState(guestPage),
        ]);
        return !a.paused && !b.paused && a.currentTime > 0.2 && b.currentTime > 0.2;
      })
      .toBe(true);

    // 2. Minh clicks "📝 Ghi biên bản" -> both Minh and Lan (on 375px mobile, 0px overflow) see privacy banner & header pill
    await hostPage.getByTestId('meeting-record-toggle-btn').click();

    await expect(hostPage.getByTestId('header-meeting-recording-pill')).toBeVisible();
    await expect(hostPage.getByTestId('meeting-recording-banner')).toBeVisible();
    await expect(hostPage.getByTestId('meeting-recording-banner')).toContainText(
      'Đang ghi biên bản · Bắt đầu bởi Minh'
    );

    await expect(guestPage.getByTestId('header-meeting-recording-pill')).toBeVisible();
    await expect(guestPage.getByTestId('mobile-comms-recording-dot')).toBeVisible();
    await expect(guestPage.getByTestId('meeting-recording-banner')).toBeVisible();
    await expect(guestPage.getByTestId('meeting-recording-banner')).toContainText(
      'Đang ghi biên bản · Bắt đầu bởi Minh'
    );
    await assertZeroHorizontalOverflow(guestPage, `${mode}:Lan-375px-recording-banner`);

    // Wait for both browsers' local SpeechRecognition sessions to become active
    await expect
      .poll(async () =>
        hostPage.evaluate(
          () =>
            Boolean(
              (window as unknown as MockSpeechPageGlobals).__nncIsSpeechRecognitionActive?.()
            )
        )
      )
      .toBe(true);
    await expect
      .poll(async () =>
        guestPage.evaluate(
          () =>
            Boolean(
              (window as unknown as MockSpeechPageGlobals).__nncIsSpeechRecognitionActive?.()
            )
        )
      )
      .toBe(true);

    // 3. Minh and Lan speak in Voice Chat -> live interim + finalized utterances sync to both browsers with speaker names & timestamps
    const minhUtterance =
      'Chúng ta chốt ra mắt tính năng mới vào tuần này. Giao cho Lan chuẩn bị tài liệu hướng dẫn trước thứ 6.';
    const lanUtterance = 'Mình sẽ kiểm tra giao diện mobile vào ngày mai.';

    const minhInterimSent = await hostPage.evaluate((txt) => {
      return Boolean(
        (window as unknown as MockSpeechPageGlobals).__nncEmitMockSpeech?.(txt, false)
      );
    }, 'Chúng ta chốt ra mắt tính năng mới');
    expect(minhInterimSent).toBe(true);
    await expect(hostPage.getByTestId('meeting-banner-live-line')).toContainText(
      'Chúng ta chốt ra mắt tính năng mới'
    );

    const minhFinalSent = await hostPage.evaluate((txt) => {
      return Boolean((window as unknown as MockSpeechPageGlobals).__nncEmitMockSpeech?.(txt, true));
    }, minhUtterance);
    expect(minhFinalSent).toBe(true);

    await expect(hostPage.getByTestId('meeting-banner-live-line')).toContainText('Minh:');
    await expect(guestPage.getByTestId('meeting-banner-live-line')).toContainText(
      'Giao cho Lan chuẩn bị tài liệu hướng dẫn trước thứ 6.'
    );

    const lanFinalSent = await guestPage.evaluate((txt) => {
      return Boolean((window as unknown as MockSpeechPageGlobals).__nncEmitMockSpeech?.(txt, true));
    }, lanUtterance);
    expect(lanFinalSent).toBe(true);

    await expect(hostPage.getByTestId('meeting-banner-live-line')).toContainText('Lan:');
    await expect(hostPage.getByTestId('meeting-banner-live-line')).toContainText(lanUtterance);
    await expect(guestPage.getByTestId('meeting-counts-badge')).toContainText('2 mục');

    if (mode === 'socketio') {
      await hostPage.screenshot({
        path: path.join(shotDir, '01-desktop-recording-banner.png'),
        fullPage: false,
      });
      await guestPage.screenshot({
        path: path.join(shotDir, '02-mobile-375px-recording-banner.png'),
        fullPage: false,
      });
    }

    // 4. Minh mutes mic -> SpeechRecognition stops listening immediately while muted ("🔇 Mic đang tắt")
    await hostPage.getByTestId('voice-mute-btn').click();
    await expect(hostPage.getByTestId('meeting-local-capture-state')).toContainText(
      '🔇 Mic đang tắt'
    );
    const activeWhileMuted = await hostPage.evaluate(() =>
      Boolean((window as unknown as MockSpeechPageGlobals).__nncIsSpeechRecognitionActive?.())
    );
    expect(activeWhileMuted).toBe(false);

    const blockedWhileMuted = await hostPage.evaluate(() =>
      Boolean(
        (window as unknown as MockSpeechPageGlobals).__nncEmitMockSpeech?.(
          'Lời nói khi tắt mic không được phép ghi',
          true
        )
      )
    );
    expect(blockedWhileMuted).toBe(false);

    // Also verify 3rd guest browser without Web Speech API degrades gracefully with manual note fallback & 0 console errors
    if (mode === 'socketio') {
      const fallbackPage = await fallbackContext.newPage();
      relayPages.push(fallbackPage);
      attachWatchers(fallbackPage, 'Fallback:Hung');

      await fallbackPage.goto(`${baseUrl}/${encodeURIComponent(roomId)}`, {
        waitUntil: 'domcontentloaded',
      });
      await fallbackPage.getByTestId('nickname-input').fill('Hùng');
      await fallbackPage.getByTestId('join-room-submit').click();
      await fallbackPage.getByTestId('mobile-tab-comms').click();
      await fallbackPage.getByTestId('voice-join-btn').click();

      await expect(fallbackPage.getByTestId('meeting-recording-banner')).toBeVisible();
      await expect(fallbackPage.getByTestId('meeting-local-capture-state')).toContainText(
        'Trình duyệt này chưa hỗ trợ nhận diện giọng nói tự động'
      );
      await fallbackPage.close();
    }

    // 5. Minh clicks "⏹ Dừng ghi & Lập biên bản" -> MeetingMinutesModal opens showing auto-organized Summary, Decision, and Task Table
    await hostPage.getByTestId('meeting-record-toggle-btn').click();

    const hostModal = hostPage.getByTestId('meeting-minutes-modal');
    await expect(hostModal).toBeVisible();
    await expect(hostModal).toHaveAttribute('role', 'dialog');
    await expect(hostModal).toHaveAttribute('aria-modal', 'true');

    await expect(hostPage.getByTestId('header-meeting-recording-pill')).toHaveCount(0);
    await expect(guestPage.getByTestId('header-meeting-recording-pill')).toHaveCount(0);

    await expect(hostPage.getByTestId('minutes-summary-input')).toHaveValue(/Minh, Lan/);
    await expect(hostPage.getByTestId('minutes-decisions-input')).toHaveValue(
      /chốt ra mắt tính năng mới/i
    );
    await expect(hostPage.getByTestId('task-assignee-select-0')).toHaveValue('Lan');
    await expect(hostPage.getByTestId('task-due-input-0')).toHaveValue(/thứ 6/i);
    await expect(hostPage.getByTestId('task-assignee-select-1')).toHaveValue('Lan');
    await expect(hostPage.getByTestId('task-due-input-1')).toHaveValue(/ngày mai/i);

    // Verify transcript tab on Host shows both timestamped entries with speaker names
    await hostPage.getByTestId('meeting-tab-transcript').click();
    await expect(hostModal.getByTestId('transcript-entry-item')).toHaveCount(2);
    await expect(hostModal).toContainText('Minh');
    await expect(hostModal).toContainText('Lan');
    await hostPage.getByTestId('meeting-tab-minutes').click();

    // 6. Lan opens MeetingMinutesModal on 375px mobile (0px horizontal overflow), reassigns task 0 to Minh & marks status 'in-progress'
    await guestPage.getByTestId('meeting-open-modal-btn').click();
    const guestModal = guestPage.getByTestId('meeting-minutes-modal');
    await expect(guestModal).toBeVisible();
    await assertZeroHorizontalOverflow(guestPage, `${mode}:Lan-375px-minutes-modal`);

    await guestPage.getByTestId('task-assignee-select-0').selectOption('Minh');
    await guestPage.getByTestId('task-status-select-0').selectOption('in-progress');

    // Minh sees assignee 'Minh' and 'in-progress' synced in real time!
    await expect(hostPage.getByTestId('task-assignee-select-0')).toHaveValue('Minh');
    await expect(hostPage.getByTestId('task-assignee-input-0')).toHaveValue('Minh');
    await expect(hostPage.getByTestId('task-status-select-0')).toHaveValue('in-progress');

    if (mode === 'socketio') {
      await hostPage.getByTestId('task-row-0').scrollIntoViewIfNeeded();
      await guestPage.getByTestId('task-row-0').scrollIntoViewIfNeeded();
      await hostPage.screenshot({
        path: path.join(shotDir, '03-desktop-minutes-and-tasks-modal.png'),
        fullPage: false,
      });
      await guestPage.screenshot({
        path: path.join(shotDir, '04-mobile-375px-minutes-and-tasks-modal.png'),
        fullPage: false,
      });
    } else {
      await hostPage.getByTestId('task-row-0').scrollIntoViewIfNeeded();
      await hostPage.screenshot({
        path: path.join(shotDir, '05-p2p-desktop-minutes-synced.png'),
        fullPage: false,
      });
    }

    // Minh clicks Copy Markdown & Download (.md) -> verify "# Biên bản họp" + "| 1 |" task row assigned to Minh
    await hostPage.getByTestId('meeting-copy-md-btn').click();
    await expect(hostPage.getByTestId('meeting-copied-badge')).toContainText('Đã sao chép!');

    const clipboardMarkdown = await hostPage.evaluate(() => navigator.clipboard.readText());
    expect(clipboardMarkdown).toContain('# Biên bản họp');
    expect(clipboardMarkdown).toMatch(/\|\s*1\s*\|.*\|\s*Minh\s*\|.*\|\s*Đang thực hiện\s*\|/);

    const downloadPromise = hostPage.waitForEvent('download');
    await hostPage.getByTestId('meeting-export-md-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`bien-ban-hop-${roomId}.md`);
    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    if (downloadedPath) {
      const downloadedMd = fs.readFileSync(downloadedPath, 'utf8');
      expect(downloadedMd).toContain('# Biên bản họp');
      expect(downloadedMd).toMatch(/\|\s*1\s*\|.*\|\s*Minh\s*\|.*\|\s*Đang thực hiện\s*\|/);
    }

    // Close modals on both clients before testing post-Voice-Leave T-26 audio recovery
    await hostPage.getByTestId('meeting-modal-close-btn').click();
    await guestPage.getByTestId('meeting-modal-close-btn').click();
    await expect(hostModal).toHaveCount(0);
    await expect(guestModal).toHaveCount(0);

    // 7. Both leave Voice Chat -> music remains playing uninterrupted at 100% volume (audio.volume === 1, audio.paused === false)
    // Rewind music to 1s first so the demo WAV does not reach track end right during the post-leave check
    await hostPage.getByTestId('seek-slider').evaluate((el) => {
      const input = el as HTMLInputElement;
      const descriptor = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      );
      descriptor?.set?.call(input, '1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await hostPage.waitForTimeout(250);

    const beforeLeaveHost = await readMusicAudioState(hostPage);
    expect(beforeLeaveHost.paused).toBe(false);

    await hostPage.getByTestId('voice-leave-btn').click();
    await guestPage.getByTestId('voice-leave-btn').click();

    await expect(hostPage.getByTestId('voice-join-btn')).toBeVisible();
    await expect(guestPage.getByTestId('voice-join-btn')).toBeVisible();

    // Wait past T-26 90ms and 260ms post-settle ticks
    await hostPage.waitForTimeout(380);

    const [afterLeaveHost, afterLeaveGuest] = await Promise.all([
      readMusicAudioState(hostPage),
      readMusicAudioState(guestPage),
    ]);

    expect(afterLeaveHost.exists).toBe(true);
    expect(afterLeaveHost.paused).toBe(false);
    expect(afterLeaveHost.muted).toBe(false);
    expect(afterLeaveHost.volume).toBe(1);
    expect(afterLeaveHost.currentTime).toBeGreaterThan(beforeLeaveHost.currentTime);

    expect(afterLeaveGuest.exists).toBe(true);
    expect(afterLeaveGuest.paused).toBe(false);
    expect(afterLeaveGuest.muted).toBe(false);
    expect(afterLeaveGuest.volume).toBe(1);

    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    expect(pageErrors, `Unexpected pageerror(s) in ${mode}:\n${pageErrors.join('\n')}`).toEqual([]);
    expect(
      consoleErrors,
      `Unexpected console.error(s) in ${mode}:\n${consoleErrors.join('\n')}`
    ).toEqual([]);
  } finally {
    await Promise.allSettled([
      hostContext.close(),
      guestContext.close(),
      fallbackContext.close(),
    ]);
  }
}

test.describe('T-28 Voice-Chat Web Speech Meeting Notes, Privacy Banner & Real-Time Task Assignment E2E', () => {
  test('Scenario A — Stateful Express + Socket.IO: 2-browser Desktop (1280x800) + Mobile (375x812) live Web Speech capture, mute guard, minutes generation, task reassignment, Markdown export & T-26 100% volume recovery', async () => {
    const shotDir = path.resolve(process.cwd(), 'test-results', 'voice-meeting-notes');
    fs.mkdirSync(shotDir, { recursive: true });

    const dedicatedBrowser = await chromium.launch({
      headless: true,
      args: CHROMIUM_MEDIA_LAUNCH_ARGS,
    });

    try {
      await runDualClientVoiceMeetingFlow({
        dedicatedBrowser,
        mode: 'socketio',
        baseUrl: statefulBaseUrl,
        shotDir,
      });
    } finally {
      await dedicatedBrowser.close();
    }
  });

  test('Scenario B — Stateless Vercel P2P (?transport=p2p-local): 2-browser Desktop (1280x800) + Mobile (375x812) live Web Speech capture, task reassignment & Markdown export over RTCDataChannel with 0 Socket.IO', async () => {
    const shotDir = path.resolve(process.cwd(), 'test-results', 'voice-meeting-notes');
    fs.mkdirSync(shotDir, { recursive: true });

    const dedicatedBrowser = await chromium.launch({
      headless: true,
      args: CHROMIUM_MEDIA_LAUNCH_ARGS,
    });

    try {
      await runDualClientVoiceMeetingFlow({
        dedicatedBrowser,
        mode: 'p2p',
        baseUrl: serverlessBaseUrl,
        shotDir,
      });
    } finally {
      await dedicatedBrowser.close();
    }
  });
});
