import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';

interface AudioSnapshot {
  totalAudioElements: number;
  playingAudioElements: number;
  exists: boolean;
  paused: boolean;
  currentTime: number;
  volume: number;
}

async function inspectAudioElements(page: Page): Promise<AudioSnapshot> {
  return page.evaluate(() => {
    const allAudios = Array.from(document.querySelectorAll<HTMLAudioElement>('audio'));
    const playingAudios = allAudios.filter((a) => !a.paused && !a.ended);
    const musicEl = document.querySelector<HTMLAudioElement>(
      'audio[data-testid="html5-audio-element"]'
    );
    if (!musicEl) {
      return {
        totalAudioElements: allAudios.length,
        playingAudioElements: playingAudios.length,
        exists: false,
        paused: true,
        currentTime: 0,
        volume: 0,
      };
    }
    return {
      totalAudioElements: allAudios.length,
      playingAudioElements: playingAudios.length,
      exists: true,
      paused: musicEl.paused,
      currentTime: Number.isFinite(musicEl.currentTime) ? musicEl.currentTime : 0,
      volume: Number.isFinite(musicEl.volume) ? musicEl.volume : 1,
    };
  });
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
  const merged = {
    ...existing,
    consoleErrors: [...prevConsole, ...consoleErrors],
    pageErrors: [...prevPage, ...pageErrors],
  };
  fs.writeFileSync(metricsPath, JSON.stringify(merged, null, 2), 'utf8');
}

let ephemeralServer: AppServerInstance | null = null;
let ephemeralTempDir: string | null = null;
let targetBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';

test.beforeAll(async () => {
  if (targetBaseUrl) {
    return;
  }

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

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-sleep-e2e-'));
  ephemeralServer = createAppServer({
    uploadsDir: path.join(ephemeralTempDir, 'uploads'),
    demoTracksDir: path.join(ephemeralTempDir, 'demo-tracks'),
    clientDistDir,
  });
  const started = await ephemeralServer.start(0, '127.0.0.1');
  targetBaseUrl = started.url;
});

test.afterAll(async () => {
  if (ephemeralServer) {
    await ephemeralServer.close();
    ephemeralServer = null;
  }
  if (ephemeralTempDir) {
    fs.rmSync(ephemeralTempDir, { recursive: true, force: true });
    ephemeralTempDir = null;
  }
});

test('Sleep Timer (🌙 Hẹn giờ tắt) — User A fades out & shuts down locally (0 audio, disconnected from room & WebRTC voice) while User B keeps listening uninterrupted', async ({
  browser,
}) => {
  const evidenceShotDir = path.resolve(process.cwd(), 'test-results', 'sleep-timer');
  fs.mkdirSync(evidenceShotDir, { recursive: true });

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

  const contextA = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const contextB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone'],
  });

  const userAPage = await contextA.newPage();
  const userBPage = await contextB.newPage();

  attachErrorWatchers(userAPage, 'UserA:SleepingHost');
  attachErrorWatchers(userBPage, 'UserB:AwakeListener');

  try {
    // 1. User A creates room; User B joins the same room
    await userAPage.goto(`${targetBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await expect(userAPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
    await userAPage.getByTestId('nickname-input').fill('Minh Đêm Khuya');
    await userAPage.getByTestId('create-room-btn').click();
    await expect(userAPage.getByTestId('active-room-id')).toBeVisible();

    const roomId = (await userAPage.getByTestId('active-room-id').innerText()).trim();
    expect(roomId.length).toBeGreaterThan(2);

    await userBPage.goto(`${targetBaseUrl}/?room=${encodeURIComponent(roomId)}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(userBPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
    await userBPage.getByTestId('nickname-input').fill('Lan Đang Thức');
    await userBPage.getByTestId('join-room-submit').click();

    await expect(userAPage.getByTestId('online-count')).toHaveText('2');
    await expect(userBPage.getByTestId('online-count')).toHaveText('2');

    // 2. Both User A and User B join WebRTC Voice Chat
    await userAPage.getByTestId('voice-join-btn').click();
    await userBPage.getByTestId('voice-join-btn').click();

    await expect(userAPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );
    await expect(userBPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );

    // 3. User A starts synced music (/demo-tracks/dem-mua-sai-gon.wav)
    const demoWavUrl = `${targetBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await userAPage.getByTestId('music-url-input').fill(demoWavUrl);
    await userAPage.getByTestId('play-now-btn').click();

    await expect(userAPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(userBPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    await userAPage.waitForTimeout(1000);

    const [initialAudioA, initialAudioB] = await Promise.all([
      inspectAudioElements(userAPage),
      inspectAudioElements(userBPage),
    ]);
    expect(initialAudioA.exists).toBe(true);
    expect(initialAudioA.paused).toBe(false);
    expect(initialAudioB.exists).toBe(true);
    expect(initialAudioB.paused).toBe(false);
    expect(initialAudioB.currentTime).toBeGreaterThan(0.3);

    // 4. User A opens Sleep Timer popover (mounted in #room-header-controls, 0 in player-workspace-pane, player-header-strip removed) and starts a 0.05-minute (3-second) custom timer
    await expect(userAPage.getByTestId('player-header-strip')).toHaveCount(0);
    await expect(
      userAPage.getByTestId('player-workspace-pane').getByTestId('sleep-timer-btn')
    ).toHaveCount(0);
    await expect(
      userAPage.getByTestId('room-header-controls').getByTestId('sleep-timer-btn')
    ).toHaveCount(1);
    await userAPage.getByTestId('room-utilities-menu-btn').click();
    await userAPage.getByTestId('sleep-timer-btn').click();
    await expect(userAPage.getByTestId('sleep-timer-popover')).toBeVisible();
    const isPortalledToBody = await userAPage.evaluate(
      () =>
        document.querySelector('[data-testid="sleep-timer-popover"]')?.parentElement ===
        document.body
    );
    expect(isPortalledToBody).toBe(true);

    await userAPage.getByTestId('sleep-custom-minutes-input').fill('0.05');
    await userAPage.getByTestId('sleep-custom-start-btn').click();

    await expect(userAPage.getByTestId('sleep-timer-countdown')).toBeVisible();
    await expect(userAPage.getByTestId('sleep-timer-countdown')).toContainText('🌙 00:0');

    await userAPage.screenshot({
      path: path.join(evidenceShotDir, '01-sleep-timer-active.png'),
      fullPage: false,
    });

    // Verify smooth volume fade-out is actively lowering User A's volume (< 0.85) during final seconds
    await expect
      .poll(async () => (await inspectAudioElements(userAPage)).volume, { timeout: 2500 })
      .toBeLessThan(0.75);

    const userBTimeBeforeShutdown = (await inspectAudioElements(userBPage)).currentTime;

    // 5. Wait for User A's 3-second countdown to finish (~4s total) -> local shutdown screen
    await expect(userAPage.getByTestId('sleep-shutdown-screen')).toBeVisible({ timeout: 6000 });
    await expect(
      userAPage.getByText('🌙 Đã tự động tắt chương trình theo hẹn giờ')
    ).toBeVisible();

    await userAPage.screenshot({
      path: path.join(evidenceShotDir, '02-sleep-shutdown-screen.png'),
      fullPage: false,
    });

    // Assert User A has 0 <audio> elements mounted/playing and disconnected from room & WebRTC voice
    const shutdownAudioA = await inspectAudioElements(userAPage);
    expect(shutdownAudioA.totalAudioElements).toBe(0);
    expect(shutdownAudioA.playingAudioElements).toBe(0);

    await expect(userBPage.getByTestId('online-count')).toHaveText('1', { timeout: 6000 });
    await expect(userBPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '0',
      { timeout: 6000 }
    );

    // CRITICAL: User B's music is STILL actively playing without interruption!
    await userBPage.waitForTimeout(600);
    const afterShutdownAudioB = await inspectAudioElements(userBPage);
    expect(afterShutdownAudioB.exists).toBe(true);
    expect(afterShutdownAudioB.paused).toBe(false);
    expect(afterShutdownAudioB.currentTime).toBeGreaterThan(userBTimeBeforeShutdown + 0.3);

    // 6. User A taps "Mở lại chương trình" -> returns cleanly to room entry screen with ?room= preserved
    await userAPage.getByTestId('wake-from-sleep-btn').click();
    await expect(userAPage.getByTestId('sleep-shutdown-screen')).toHaveCount(0);
    await expect(userAPage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
    await expect(userAPage.getByTestId('join-room-submit')).toBeVisible();

    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    expect(pageErrors, `Unexpected pageerror(s):\n${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Unexpected console.error(s):\n${consoleErrors.join('\n')}`).toEqual([]);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
