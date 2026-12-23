import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';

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

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-t19-e2e-'));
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

const VIEWPORTS = [
  // Two rows where the bar is narrow (phones, and the 1024px two-column view); one row elsewhere.
  { width: 375, height: 812, rows: 2, filename: 'add-music-bar-375.png' },
  { width: 768, height: 1024, rows: 1, filename: 'add-music-bar-768.png' },
  { width: 1024, height: 768, rows: 2, filename: 'add-music-bar-1024.png' },
  { width: 1280, height: 800, rows: 1, filename: 'add-music-bar-1280.png' },
  { width: 1920, height: 1080, rows: 1, filename: 'add-music-bar-1920.png' },
] as const;

test('T-19 Add Music Bar — sample chips removed & compact layout (input beside the 3 action buttons when wide, above them when narrow, zero overflow) across 375/768/1024/1280/1920px', async ({
  browser,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  const screenshotOutDir =
    process.env.VERIFY_UI_OUTPUT_DIR ?? path.resolve(process.cwd(), 'test-results', 'verify-ui');
  fs.mkdirSync(screenshotOutDir, { recursive: true });

  try {
    await page.goto(targetBaseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nickname-input').fill('Minh');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('active-room-id')).toBeVisible();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(120);

      // 1. Sample track quick-pick chips & label must be completely absent
      await expect(page.getByTestId('demo-track-chip-0')).toHaveCount(0);
      await expect(page.getByText('Thử nhanh nhạc mẫu:')).toHaveCount(0);
      await expect(page.getByText(/bấm nhạc mẫu phía trên/i)).toHaveCount(0);

      const addMusicBar = page.getByTestId('add-music-bar');
      const urlInput = page.getByTestId('music-url-input');
      const playBtn = page.getByTestId('play-now-btn');
      const queueBtn = page.getByTestId('add-queue-btn');
      const uploadBtn = page.getByTestId('upload-audio-btn');

      await expect(addMusicBar).toBeVisible();
      await expect(urlInput).toBeVisible();
      await expect(playBtn).toBeVisible();
      await expect(queueBtn).toBeVisible();
      await expect(uploadBtn).toBeVisible();

      const [inputBox, playBox, queueBox, uploadBox] = await Promise.all([
        urlInput.boundingBox(),
        playBtn.boundingBox(),
        queueBtn.boundingBox(),
        uploadBtn.boundingBox(),
      ]);

      expect(inputBox, `inputBox @ ${vp.width}px`).not.toBeNull();
      expect(playBox, `playBox @ ${vp.width}px`).not.toBeNull();
      expect(queueBox, `queueBox @ ${vp.width}px`).not.toBeNull();
      expect(uploadBox, `uploadBox @ ${vp.width}px`).not.toBeNull();

      // 2. URL input strictly above the buttons (2 rows) or strictly beside them (1 row)
      if (vp.rows === 2) {
        expect(
          inputBox!.y + inputBox!.height,
          `Row 1 bottom <= Row 2 top @ ${vp.width}px`
        ).toBeLessThanOrEqual(playBox!.y + 2);
      } else {
        expect(
          Math.abs(inputBox!.y - playBox!.y),
          `|input.y - play.y| <= 2 @ ${vp.width}px`
        ).toBeLessThanOrEqual(2);
        expect(
          inputBox!.x + inputBox!.width,
          `input ends before play-now-btn @ ${vp.width}px`
        ).toBeLessThanOrEqual(playBox!.x + 1);
        expect(inputBox!.width, `input stays roomy @ ${vp.width}px`).toBeGreaterThanOrEqual(240);
      }

      // 3. All 3 buttons share the exact same horizontal row (|Δy| <= 2px)
      expect(
        Math.abs(playBox!.y - queueBox!.y),
        `|play.y - queue.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(playBox!.y - uploadBox!.y),
        `|play.y - upload.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);

      // Buttons must also be strictly ordered left-to-right without overlapping
      expect(playBox!.x + playBox!.width).toBeLessThanOrEqual(queueBox!.x + 1);
      expect(queueBox!.x + queueBox!.width).toBeLessThanOrEqual(uploadBox!.x + 1);

      // 4. Full-width input when it has its own row & zero horizontal overflow across document, card, input, and buttons
      const geometry = await page.evaluate(() => {
        const doc = document.documentElement;
        const bar = document.querySelector<HTMLElement>('[data-testid="add-music-bar"]')!;
        const input = document.querySelector<HTMLTextAreaElement>(
          '[data-testid="music-url-input"]'
        )!;
        const play = document.querySelector<HTMLButtonElement>('[data-testid="play-now-btn"]')!;
        const queue = document.querySelector<HTMLButtonElement>('[data-testid="add-queue-btn"]')!;
        const upload = document.querySelector<HTMLButtonElement>(
          '[data-testid="upload-audio-btn"]'
        )!;
        const barStyle = window.getComputedStyle(bar);
        const barInnerWidth =
          bar.clientWidth -
          parseFloat(barStyle.paddingLeft || '0') -
          parseFloat(barStyle.paddingRight || '0');
        return {
          docScrollWidth: doc.scrollWidth,
          docClientWidth: doc.clientWidth,
          barScrollWidth: bar.scrollWidth,
          barClientWidth: bar.clientWidth,
          barInnerWidth,
          inputOffsetWidth: input.offsetWidth,
          inputScrollWidth: input.scrollWidth,
          inputClientWidth: input.clientWidth,
          playScrollWidth: play.scrollWidth,
          playClientWidth: play.clientWidth,
          queueScrollWidth: queue.scrollWidth,
          queueClientWidth: queue.clientWidth,
          uploadScrollWidth: upload.scrollWidth,
          uploadClientWidth: upload.clientWidth,
        };
      });

      expect(
        geometry.docScrollWidth,
        `doc.scrollWidth <= doc.clientWidth @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.docClientWidth);
      expect(
        geometry.barScrollWidth,
        `bar.scrollWidth <= bar.clientWidth @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.barClientWidth + 1);
      if (vp.rows === 2) {
        expect(
          Math.abs(geometry.inputOffsetWidth - geometry.barInnerWidth),
          `input spans full card inner width @ ${vp.width}px`
        ).toBeLessThanOrEqual(2);
      }
      expect(
        geometry.inputScrollWidth,
        `empty input has zero horizontal overflow @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.inputClientWidth + 1);
      expect(
        geometry.playScrollWidth,
        `play-now-btn unclipped @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.playClientWidth + 1);
      expect(
        geometry.queueScrollWidth,
        `add-queue-btn unclipped @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.queueClientWidth + 1);
      expect(
        geometry.uploadScrollWidth,
        `upload-audio-btn unclipped @ ${vp.width}px`
      ).toBeLessThanOrEqual(geometry.uploadClientWidth + 1);

      // 5. Capture crisp viewport screenshot showing the clean Add Music Bar inside the room
      await page.screenshot({
        path: path.join(screenshotOutDir, vp.filename),
        fullPage: false,
      });
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    await context.close();
  }
});
