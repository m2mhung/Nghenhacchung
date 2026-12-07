import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';

interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxesOverlap(a: BoxRect, b: BoxRect, tolerancePx = 1): boolean {
  const overlapX =
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > tolerancePx;
  const overlapY =
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > tolerancePx;
  return overlapX && overlapY;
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
let demoWavBuffer: Buffer = Buffer.alloc(0);

test.beforeAll(async () => {
  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');
  const demoWavPath = path.join(clientDistDir, 'demo-tracks', 'dem-mua-sai-gon.wav');

  if (!fs.existsSync(path.join(clientDistDir, 'index.html')) || !fs.existsSync(demoWavPath)) {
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

  demoWavBuffer = fs.readFileSync(demoWavPath);

  if (targetBaseUrl) {
    return;
  }

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-t22-e2e-'));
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
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
] as const;

test('T-22 Mobile PlayerWorkspace UX relayout — 2-line unclipped title, compact status strip, balanced transport/volume row & 1-line placeholder across 375/390/430/768/1280px', async ({
  browser,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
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

  await page.route('**/uploads/*.wav', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      body: demoWavBuffer,
    });
  });

  try {
    await page.goto(targetBaseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nickname-input').fill('Minh');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('active-room-id')).toBeVisible();

    // Phase 1: Verify empty-state copy, compact status strip & 1-line URL placeholder across all 5 viewports
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(100);

      const emptyState = page.getByTestId('player-empty-state');
      await expect(emptyState).toBeVisible();
      await expect(emptyState).toContainText('Chưa có bài nhạc nào đang phát trong phòng');
      const emptyText = (await emptyState.textContent()) ?? '';
      expect(emptyText).not.toMatch(/nhạc mẫu/i);

      // Verbose subtitle hidden on mobile (< 640px), visible on >= 640px
      const subtitle = page.getByText(
        'Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên'
      );
      if (vp.width < 640) {
        await expect(subtitle).toBeHidden();
      } else {
        await expect(subtitle).toBeVisible();
      }

      // Status chips compact & non-overlapping
      const lockChip = page.getByTestId('toggle-room-lock-btn');
      const sleepChip = page.getByTestId('sleep-timer-btn');
      const syncChip = page.getByTestId('sync-status-badge');
      const headerStrip = page.getByTestId('player-header-strip');

      const [lockBox, sleepBox, syncBox, headerBox] = await Promise.all([
        lockChip.boundingBox(),
        sleepChip.boundingBox(),
        syncChip.boundingBox(),
        headerStrip.boundingBox(),
      ]);
      expect(lockBox).not.toBeNull();
      expect(sleepBox).not.toBeNull();
      expect(syncBox).not.toBeNull();
      expect(headerBox).not.toBeNull();

      expect(lockBox!.height, `lock chip compact @ ${vp.width}px`).toBeLessThanOrEqual(30);
      expect(sleepBox!.height, `sleep chip compact @ ${vp.width}px`).toBeLessThanOrEqual(30);
      expect(syncBox!.height, `sync chip compact @ ${vp.width}px`).toBeLessThanOrEqual(30);
      expect(boxesOverlap(lockBox!, sleepBox!), `lock/sleep no overlap @ ${vp.width}px`).toBe(
        false
      );
      expect(boxesOverlap(lockBox!, syncBox!), `lock/sync no overlap @ ${vp.width}px`).toBe(false);
      expect(boxesOverlap(sleepBox!, syncBox!), `sleep/sync no overlap @ ${vp.width}px`).toBe(
        false
      );
      expect(headerBox!.height, `header strip compact @ ${vp.width}px`).toBeLessThanOrEqual(112);

      // Verify placeholder fits on 1 single line inside music-url-input
      const placeholderFit = await page.evaluate(() => {
        const input = document.querySelector<HTMLTextAreaElement>(
          '[data-testid="music-url-input"]'
        )!;
        const cs = window.getComputedStyle(input);
        const innerWidth =
          input.clientWidth -
          parseFloat(cs.paddingLeft || '0') -
          parseFloat(cs.paddingRight || '0');
        const canvas = document.createElement('canvas');
        const ctx2d = canvas.getContext('2d')!;
        ctx2d.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const textWidth = ctx2d.measureText(input.placeholder).width;
        return {
          placeholder: input.placeholder,
          innerWidth,
          textWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          docClientWidth: document.documentElement.clientWidth,
        };
      });

      expect(
        placeholderFit.textWidth,
        `placeholder "${placeholderFit.placeholder}" fits on 1 line @ ${vp.width}px`
      ).toBeLessThanOrEqual(placeholderFit.innerWidth + 1);
      expect(
        placeholderFit.docScrollWidth,
        `empty-state doc scrollWidth <= clientWidth @ ${vp.width}px`
      ).toBeLessThanOrEqual(placeholderFit.docClientWidth);

      if (process.env.T22_SCREENSHOT_DIR && vp.width === 375) {
        fs.mkdirSync(process.env.T22_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.T22_SCREENSHOT_DIR, 'after-empty-375.png'),
          fullPage: false,
        });
      }
    }

    // Phase 2: Play a track with a long Vietnamese title (>100 chars) and verify 2-line title + balanced transport/volume across 375/390/430/768/1280px
    const rawLongTitle =
      'Tình Yêu Màu Hồng (Version Nữ Hot TikTok) | Trên một chiếc xe tay ga cùng người thương dạo phố chiều mưa';
    const encodedLongPath = `/uploads/${encodeURIComponent(`${rawLongTitle}.wav`)}`;

    await page.getByTestId('music-url-input').fill(encodedLongPath);
    await page.getByTestId('play-now-btn').click();
    await expect(page.getByTestId('now-playing-title')).toHaveText(rawLongTitle);

    if (process.env.T22_SCREENSHOT_DIR) {
      // Wait for transient 4s info toast to auto-dismiss so clean full workspace layout is captured
      await page.waitForTimeout(4150);
    }

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(120);

      await expect(page.getByTestId('now-playing-title')).toHaveCount(1);

      const card = page.getByTestId('now-playing-card');
      const title = page.getByTestId('now-playing-title');
      const vinyl = page.getByTestId('vinyl-artwork');
      const playPauseBtn = page.getByTestId('play-pause-btn');
      const skipNextBtn = page.getByTestId('skip-next-btn');
      const muteBtn = page.getByTestId('music-mute-btn');
      const volSlider = page.getByTestId('music-volume-slider');
      const volPct = page.getByTestId('music-volume-percent');

      const [cardBox, titleBox, vinylBox, playBox, skipBox, muteBox, sliderBox, pctBox] =
        await Promise.all([
          card.boundingBox(),
          title.boundingBox(),
          vinyl.boundingBox(),
          playPauseBtn.boundingBox(),
          skipNextBtn.boundingBox(),
          muteBtn.boundingBox(),
          volSlider.boundingBox(),
          volPct.boundingBox(),
        ]);

      expect(cardBox).not.toBeNull();
      expect(titleBox).not.toBeNull();
      expect(vinylBox).not.toBeNull();
      expect(playBox).not.toBeNull();
      expect(skipBox).not.toBeNull();
      expect(muteBox).not.toBeNull();
      expect(sliderBox).not.toBeNull();
      expect(pctBox).not.toBeNull();

      // 1. now-playing-title never clips on left or right side and clamps cleanly up to 2 lines
      expect(
        titleBox!.x,
        `titleBox.left >= cardBox.left + 8 @ ${vp.width}px`
      ).toBeGreaterThanOrEqual(cardBox!.x + 8);
      expect(
        titleBox!.x + titleBox!.width,
        `titleBox.right <= cardBox.right - 8 @ ${vp.width}px`
      ).toBeLessThanOrEqual(cardBox!.x + cardBox!.width - 8);

      const titleLayout = await page.evaluate(() => {
        const doc = document.documentElement;
        const h3 = document.querySelector<HTMLElement>('[data-testid="now-playing-title"]')!;
        const pct = document.querySelector<HTMLElement>('[data-testid="music-volume-percent"]')!;
        const vinylOuter = document.querySelector<HTMLElement>('[data-testid="vinyl-artwork"]')!
          .parentElement as HTMLElement;
        const cs = window.getComputedStyle(h3);
        const lineHeight = parseFloat(cs.lineHeight || '22');
        return {
          webkitLineClamp: cs.webkitLineClamp,
          lineHeight,
          titleHeight: h3.getBoundingClientRect().height,
          vinylOuterWidth: vinylOuter.offsetWidth,
          pctScrollWidth: pct.scrollWidth,
          pctClientWidth: pct.clientWidth,
          docScrollWidth: doc.scrollWidth,
          docClientWidth: doc.clientWidth,
        };
      });

      expect(titleLayout.webkitLineClamp, `line-clamp-2 active @ ${vp.width}px`).toBe('2');
      // Must wrap onto 2 lines on narrow phones and never exceed 2 lines at any viewport
      if (vp.width <= 430) {
        expect(
          titleLayout.titleHeight,
          `long title wraps onto 2 lines on mobile @ ${vp.width}px`
        ).toBeGreaterThan(titleLayout.lineHeight * 1.5);
      }
      expect(
        titleLayout.titleHeight,
        `title height <= 2 lines @ ${vp.width}px`
      ).toBeLessThanOrEqual(titleLayout.lineHeight * 2 + 4);

      // Compact vinyl on mobile (< 640px: h-20 w-20 = 80px outer), standard on >= 640px (h-28 w-28 = 112px outer)
      if (vp.width < 640) {
        expect(
          titleLayout.vinylOuterWidth,
          `compact mobile vinyl @ ${vp.width}px`
        ).toBe(80);
      } else {
        expect(
          titleLayout.vinylOuterWidth,
          `desktop vinyl @ ${vp.width}px`
        ).toBe(112);
      }

      // 2. Transport buttons aligned on 1 row without overlapping; evenly balanced on mobile (< 640px)
      expect(
        Math.abs(playBox!.y - skipBox!.y),
        `play & skip on same row @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(
        playBox!.x + playBox!.width,
        `play left of skip @ ${vp.width}px`
      ).toBeLessThanOrEqual(skipBox!.x + 1);
      if (vp.width < 640) {
        expect(
          Math.abs(playBox!.width - skipBox!.width),
          `balanced mobile transport buttons @ ${vp.width}px`
        ).toBeLessThanOrEqual(2);
        expect(
          playBox!.y + playBox!.height,
          `mobile transport row above volume row @ ${vp.width}px`
        ).toBeLessThanOrEqual(muteBox!.y + 2);
      } else {
        expect(
          skipBox!.x + skipBox!.width,
          `desktop transport left of volume @ ${vp.width}px`
        ).toBeLessThanOrEqual(muteBox!.x + 1);
      }

      // 3. Volume percentage readout strictly on the same horizontal row as music-volume-slider (|Δy| <= 4px) & zero overlap
      const sliderCenterY = sliderBox!.y + sliderBox!.height / 2;
      const pctCenterY = pctBox!.y + pctBox!.height / 2;
      const muteCenterY = muteBox!.y + muteBox!.height / 2;

      expect(
        Math.abs(sliderBox!.y - pctBox!.y),
        `|slider.y - pct.y| <= 4 @ ${vp.width}px`
      ).toBeLessThanOrEqual(4);
      expect(
        Math.abs(sliderCenterY - pctCenterY),
        `|sliderCenterY - pctCenterY| <= 4 @ ${vp.width}px`
      ).toBeLessThanOrEqual(4);
      expect(
        Math.abs(muteCenterY - sliderCenterY),
        `|muteCenterY - sliderCenterY| <= 4 @ ${vp.width}px`
      ).toBeLessThanOrEqual(4);

      expect(
        muteBox!.x + muteBox!.width,
        `mute left of slider @ ${vp.width}px`
      ).toBeLessThanOrEqual(sliderBox!.x + 1);
      expect(
        sliderBox!.x + sliderBox!.width,
        `slider left of pct @ ${vp.width}px`
      ).toBeLessThanOrEqual(pctBox!.x + 1);
      expect(
        boxesOverlap(sliderBox!, pctBox!),
        `slider & pct zero overlap @ ${vp.width}px`
      ).toBe(false);
      expect(
        titleLayout.pctScrollWidth,
        `volume % readout unclipped @ ${vp.width}px`
      ).toBeLessThanOrEqual(titleLayout.pctClientWidth + 1);

      // 4. Zero document horizontal overflow
      expect(
        titleLayout.docScrollWidth,
        `doc.scrollWidth <= doc.clientWidth @ ${vp.width}px`
      ).toBeLessThanOrEqual(titleLayout.docClientWidth);

      if (process.env.T22_SCREENSHOT_DIR) {
        fs.mkdirSync(process.env.T22_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.T22_SCREENSHOT_DIR, `after-${vp.width}.png`),
          fullPage: false,
        });
      }
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    await context.close();
  }
});
