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

test('T-22 / T-24 / T-25 Mobile & Desktop PlayerWorkspace UX — vinyl-artwork removed, pinned top now-playing-card above scrollable lower pane (>=220px YouTube / >=400px audio), 2-line title, balanced transport/volume & 1-line placeholder across 375/390/430/768/1280px', async ({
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

  await page.route('**/api/youtube-audio*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      body: demoWavBuffer,
    });
  });

  await page.route('https://i.ytimg.com/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64'
      ),
    });
  });

  await page.route('https://www.youtube.com/iframe_api*', async (route) => {
    const stubJs = `
      (function () {
        class MockYtPlayer {
          constructor(slotEl, opts) {
            this._opts = opts || {};
            this._pos = 0;
            this._state = -1;
            if (slotEl && slotEl.appendChild) {
              const iframe = document.createElement('iframe');
              iframe.src = 'about:blank';
              iframe.style.width = '100%';
              iframe.style.height = '100%';
              slotEl.appendChild(iframe);
            }
            setTimeout(() => {
              if (this._opts.events && this._opts.events.onReady) {
                this._opts.events.onReady({ target: this });
              }
            }, 10);
          }
          loadVideoById(arg) {
            this._pos = (arg && typeof arg === 'object' ? Number(arg.startSeconds) : 0) || 0;
            this.playVideo();
          }
          cueVideoById() {}
          playVideo() {
            this._state = 1;
            if (this._opts.events && this._opts.events.onStateChange) {
              this._opts.events.onStateChange({ data: 1, target: this });
            }
          }
          pauseVideo() {
            this._state = 2;
            if (this._opts.events && this._opts.events.onStateChange) {
              this._opts.events.onStateChange({ data: 2, target: this });
            }
          }
          seekTo(s) { this._pos = Number(s) || 0; }
          getCurrentTime() { return this._pos; }
          getDuration() { return 180; }
          getPlayerState() { return this._state; }
          setVolume() {}
          mute() {}
          unMute() {}
          setPlaybackRate() {}
          getPlaybackRate() { return 1; }
          destroy() {}
        }
        window.YT = { Player: MockYtPlayer, PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 } };
        if (typeof window.onYouTubeIframeAPIReady === 'function') {
          window.onYouTubeIframeAPIReady();
        }
      })();
    `;
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: stubJs,
    });
  });

  try {
    await page.goto(targetBaseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nickname-input').fill('Minh');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('active-room-id')).toBeVisible();

    // Phase 1: Verify PlayerWorkspace header/status strip removal, Sleep Timer relocation to top '...' menu with body-portalled viewport-safe dialog, empty-state copy & 1-line URL placeholder across all 5 viewports
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(100);

      const emptyState = page.getByTestId('player-empty-state');
      await expect(emptyState).toBeVisible();
      await expect(emptyState).toContainText('Chưa có bài nhạc nào đang phát trong phòng');
      const emptyText = (await emptyState.textContent()) ?? '';
      expect(emptyText).not.toMatch(/nhạc mẫu/i);

      // T-24: Entire PlayerWorkspace header & status strip must be completely absent (count === 0)
      await expect(page.getByTestId('player-header-strip')).toHaveCount(0);
      await expect(page.getByTestId('player-status-chips')).toHaveCount(0);
      await expect(page.getByTestId('toggle-room-lock-btn')).toHaveCount(0);
      await expect(page.getByTestId('room-control-mode-badge')).toHaveCount(0);
      await expect(page.getByTestId('smooth-rate-badge')).toHaveCount(0);
      await expect(page.getByTestId('resync-indicator')).toHaveCount(0);
      await expect(page.getByTestId('sync-status-badge')).toHaveCount(0);
      await expect(page.getByText('Trình phát nhạc đồng bộ')).toHaveCount(0);
      await expect(
        page.getByText('Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên')
      ).toHaveCount(0);

      // T-25: Circular spinning vinyl artwork inside now-playing-card must be completely absent (count === 0), while top header NowPlayingEmblem stays visible
      await expect(page.getByTestId('vinyl-artwork')).toHaveCount(0);
      await expect(page.getByTestId('now-playing-emblem')).toBeVisible();

      // PlayerWorkspace <section> splits into player-pinned-main (first child, containing now-playing-card) and player-scrollable-lower (second child, containing add-music-bar, track-queue-list, library-panel), and sleep-timer-btn is solely inside #room-header-controls
      const domPlacement = await page.evaluate(() => {
        const playerPane = document.querySelector('[data-testid="player-workspace-pane"]');
        const section = playerPane?.querySelector('section');
        const firstChildTestId = section?.children[0]?.getAttribute('data-testid') ?? null;
        const secondChildTestId = section?.children[1]?.getAttribute('data-testid') ?? null;
        const pinnedMain = section?.querySelector('[data-testid="player-pinned-main"]');
        const scrollableLower = section?.querySelector('[data-testid="player-scrollable-lower"]');
        const cardInPinned = Boolean(
          pinnedMain?.querySelector('[data-testid="now-playing-card"]')
        );
        const barInLower = Boolean(
          scrollableLower?.querySelector('[data-testid="add-music-bar"]')
        );
        const queueInLower = Boolean(
          scrollableLower?.querySelector('[data-testid="track-queue-list"]')
        );
        const libraryInLower = Boolean(
          scrollableLower?.querySelector('[data-testid="library-panel"]')
        );
        const sleepInPlayerCount =
          playerPane?.querySelectorAll('[data-testid="sleep-timer-btn"]').length ?? -1;
        const sleepInHeaderCount =
          document
            .querySelector('#room-header-controls')
            ?.querySelectorAll('[data-testid="sleep-timer-btn"]').length ?? 0;
        const totalSleepCount = document.querySelectorAll('[data-testid="sleep-timer-btn"]').length;
        return {
          firstChildTestId,
          secondChildTestId,
          cardInPinned,
          barInLower,
          queueInLower,
          libraryInLower,
          sleepInPlayerCount,
          sleepInHeaderCount,
          totalSleepCount,
        };
      });
      expect(domPlacement.firstChildTestId).toBe('player-pinned-main');
      expect(domPlacement.secondChildTestId).toBe('player-scrollable-lower');
      expect(domPlacement.cardInPinned).toBe(true);
      expect(domPlacement.barInLower).toBe(true);
      expect(domPlacement.queueInLower).toBe(true);
      expect(domPlacement.libraryInLower).toBe(true);
      expect(domPlacement.sleepInPlayerCount).toBe(0);
      expect(domPlacement.sleepInHeaderCount).toBe(1);
      expect(domPlacement.totalSleepCount).toBe(1);

      // Verify Sleep Timer accessibility & body-portalled viewport-clamped dialog across mobile (<640px) and desktop (>=640px)
      if (vp.width < 640) {
        // Collapsed mobile top bar must sit strictly on 1 single horizontal row
        const [emblemBox, onlineMobileBox, qrCompactBox, menuBtnBox] = await Promise.all([
          page.getByTestId('now-playing-emblem').boundingBox(),
          page.getByTestId('online-count-mobile').boundingBox(),
          page.getByTestId('invite-qr-btn-compact').boundingBox(),
          page.getByTestId('header-menu-btn').boundingBox(),
        ]);
        expect(emblemBox).not.toBeNull();
        expect(onlineMobileBox).not.toBeNull();
        expect(qrCompactBox).not.toBeNull();
        expect(menuBtnBox).not.toBeNull();
        const emblemCenterY = emblemBox!.y + emblemBox!.height / 2;
        expect(
          Math.abs(emblemCenterY - (onlineMobileBox!.y + onlineMobileBox!.height / 2)),
          `mobile header single row (online count) @ ${vp.width}px`
        ).toBeLessThanOrEqual(4);
        expect(
          Math.abs(emblemCenterY - (qrCompactBox!.y + qrCompactBox!.height / 2)),
          `mobile header single row (QR) @ ${vp.width}px`
        ).toBeLessThanOrEqual(4);
        expect(
          Math.abs(emblemCenterY - (menuBtnBox!.y + menuBtnBox!.height / 2)),
          `mobile header single row ('...' menu btn) @ ${vp.width}px`
        ).toBeLessThanOrEqual(4);

        if (process.env.T24_SCREENSHOT_DIR && vp.width === 375) {
          fs.mkdirSync(process.env.T24_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({
            path: path.join(process.env.T24_SCREENSHOT_DIR, 't24-375px-clean-player-workspace.png'),
            fullPage: false,
          });
        }

        // Open '...' menu -> tap sleep-timer-btn -> verify body-portalled sleep-timer-popover bounds
        await page.getByTestId('header-menu-btn').click();
        await expect(page.getByTestId('room-header-controls')).toHaveAttribute('data-open', 'true');
        await expect(page.getByTestId('sleep-timer-btn')).toBeVisible();
        if (process.env.T24_SCREENSHOT_DIR && vp.width === 375) {
          await page.screenshot({
            path: path.join(process.env.T24_SCREENSHOT_DIR, 't24-375px-header-menu-sleep-btn.png'),
            fullPage: false,
          });
        }
        await page.getByTestId('sleep-timer-btn').click();
      } else {
        await page.getByTestId('room-utilities-menu-btn').click();
        await expect(page.getByTestId('sleep-timer-btn')).toBeVisible();
        await page.getByTestId('sleep-timer-btn').click();
      }

      const popover = page.getByTestId('sleep-timer-popover');
      await expect(popover).toBeVisible();
      if (process.env.T24_SCREENSHOT_DIR && (vp.width === 375 || vp.width === 1280)) {
        fs.mkdirSync(process.env.T24_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(
            process.env.T24_SCREENSHOT_DIR,
            `t24-${vp.width}px-sleep-timer-popover.png`
          ),
          fullPage: false,
        });
      }
      const portalMeta = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('[data-testid="sleep-timer-popover"]');
        if (!el) return null;
        return {
          isBodyChild: el.parentElement === document.body,
          role: el.getAttribute('role'),
          ariaModal: el.getAttribute('aria-modal'),
        };
      });
      expect(portalMeta).toEqual({
        isBodyChild: true,
        role: 'dialog',
        ariaModal: 'true',
      });

      const popBox = await popover.boundingBox();
      expect(popBox).not.toBeNull();
      expect(
        popBox!.x,
        `sleep-timer-popover left >= 8 @ ${vp.width}px`
      ).toBeGreaterThanOrEqual(8);
      expect(
        popBox!.x + popBox!.width,
        `sleep-timer-popover right <= vp.width - 8 @ ${vp.width}px`
      ).toBeLessThanOrEqual(vp.width - 8);
      expect(popBox!.y, `sleep-timer-popover top >= 0 @ ${vp.width}px`).toBeGreaterThanOrEqual(0);
      expect(
        popBox!.y + popBox!.height,
        `sleep-timer-popover bottom <= vp.height @ ${vp.width}px`
      ).toBeLessThanOrEqual(vp.height);

      // Close sleep-timer-popover and collapse mobile '...' menu cleanly
      await page.keyboard.press('Escape');
      await expect(popover).toHaveCount(0);
      if (vp.width < 640) {
        await page.getByTestId('header-menu-btn').click();
        await expect(page.getByTestId('room-header-controls')).toHaveAttribute(
          'data-open',
          'false'
        );
      }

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

    // Phase 2: Play a track with a long Vietnamese title (>100 chars), enqueue 9 upcoming tracks (the compact rows need that many to overflow a tall tablet) so the lower scrollable pane has rich Queue + Library travel across all 5 viewports, and verify vinyl removal, pinned scroll invariance, 2-line title & balanced transport/volume across 375/390/430/768/1280px
    const rawLongTitle =
      'Tình Yêu Màu Hồng (Version Nữ Hot TikTok) | Trên một chiếc xe tay ga cùng người thương dạo phố chiều mưa';
    const encodedLongPath = `/uploads/${encodeURIComponent(`${rawLongTitle}.wav`)}`;

    await page.getByTestId('music-url-input').fill(encodedLongPath);
    await page.getByTestId('play-now-btn').click();
    await expect(page.getByTestId('now-playing-title')).toHaveText(rawLongTitle);

    for (let idx = 1; idx <= 9; idx++) {
      const queuedPath = `/uploads/${encodeURIComponent(`Acoustic Đêm Mưa Sài Gòn Tập ${idx}.wav`)}`;
      await page.getByTestId('music-url-input').fill(queuedPath);
      await page.getByTestId('add-queue-btn').click();
    }
    await expect(
      page.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(9);

    // Pause audio so playback time & screenshots are crisp and deterministic
    await page.getByTestId('play-pause-btn').click();

    if (process.env.T22_SCREENSHOT_DIR || process.env.T25_SCREENSHOT_DIR) {
      // Wait for transient 4s info toast to auto-dismiss so clean full workspace layout is captured
      await page.waitForTimeout(4150);
    }

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(() => {
        const lower = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        );
        if (lower) lower.scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(120);

      await expect(page.getByTestId('now-playing-title')).toHaveCount(1);
      await expect(page.getByTestId('vinyl-artwork')).toHaveCount(0);
      await expect(page.getByTestId('now-playing-emblem')).toBeVisible();

      const header = page.locator('header.sticky');
      const card = page.getByTestId('now-playing-card');
      const lowerPane = page.getByTestId('player-scrollable-lower');
      const title = page.getByTestId('now-playing-title');
      const playPauseBtn = page.getByTestId('play-pause-btn');
      const skipNextBtn = page.getByTestId('skip-next-btn');
      const muteBtn = page.getByTestId('music-mute-btn');
      const volSlider = page.getByTestId('music-volume-slider');
      const volPct = page.getByTestId('music-volume-percent');

      const [
        headerBox,
        cardBox,
        lowerBox,
        titleBox,
        playBox,
        skipBox,
        muteBox,
        sliderBox,
        pctBox,
      ] = await Promise.all([
        header.boundingBox(),
        card.boundingBox(),
        lowerPane.boundingBox(),
        title.boundingBox(),
        playPauseBtn.boundingBox(),
        skipNextBtn.boundingBox(),
        muteBtn.boundingBox(),
        volSlider.boundingBox(),
        volPct.boundingBox(),
      ]);

      expect(headerBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect(lowerBox).not.toBeNull();
      expect(titleBox).not.toBeNull();
      expect(playBox).not.toBeNull();
      expect(skipBox).not.toBeNull();
      expect(muteBox).not.toBeNull();
      expect(sliderBox).not.toBeNull();
      expect(pctBox).not.toBeNull();

      // 0. Pinned vertical hierarchy: header -> now-playing-card -> player-scrollable-lower (with >= 400px lower height on audio track)
      expect(
        cardBox!.y,
        `now-playing-card sits right below sticky header @ ${vp.width}px`
      ).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);
      expect(
        cardBox!.y + cardBox!.height,
        `now-playing-card sits strictly above player-scrollable-lower @ ${vp.width}px`
      ).toBeLessThanOrEqual(lowerBox!.y + 1);
      expect(
        lowerBox!.height,
        `player-scrollable-lower visible height >= 400px on audio track @ ${vp.width}px`
      ).toBeGreaterThanOrEqual(400);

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
        const cs = window.getComputedStyle(h3);
        const lineHeight = parseFloat(cs.lineHeight || '22');
        return {
          webkitLineClamp: cs.webkitLineClamp,
          lineHeight,
          titleHeight: h3.getBoundingClientRect().height,
          vinylCount: document.querySelectorAll('[data-testid="vinyl-artwork"]').length,
          pctScrollWidth: pct.scrollWidth,
          pctClientWidth: pct.clientWidth,
          docScrollWidth: doc.scrollWidth,
          docClientWidth: doc.clientWidth,
        };
      });

      expect(titleLayout.vinylCount, `vinyl-artwork removed @ ${vp.width}px`).toBe(0);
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

      if (process.env.T25_SCREENSHOT_DIR && (vp.width === 375 || vp.width === 1280)) {
        fs.mkdirSync(process.env.T25_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(
            process.env.T25_SCREENSHOT_DIR,
            vp.width === 375 ? 't25-375px-before-scroll.png' : 't25-1280px-pinned-layout.png'
          ),
          fullPage: false,
        });
      }

      // 5. Pinned scroll invariance: scroll player-scrollable-lower by 220px -> lower items move upward while now-playing-card stays 100% stationary (|Δtop| <= 1px)
      const scrollCheck = await page.evaluate(async () => {
        const cardEl = document.querySelector<HTMLElement>('[data-testid="now-playing-card"]')!;
        const lowerEl = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        )!;
        const barEl = document.querySelector<HTMLElement>('[data-testid="add-music-bar"]')!;
        const libEl = document.querySelector<HTMLElement>('[data-testid="library-panel"]')!;

        lowerEl.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const beforeCardTop = cardEl.getBoundingClientRect().top;
        const beforeBarTop = barEl.getBoundingClientRect().top;
        const beforeLibTop = libEl.getBoundingClientRect().top;

        lowerEl.scrollTop = 220;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const afterCardTop = cardEl.getBoundingClientRect().top;
        const afterBarTop = barEl.getBoundingClientRect().top;
        const afterLibTop = libEl.getBoundingClientRect().top;

        return {
          scrollTop: lowerEl.scrollTop,
          deltaCardTop: afterCardTop - beforeCardTop,
          deltaBarTop: afterBarTop - beforeBarTop,
          deltaLibTop: afterLibTop - beforeLibTop,
        };
      });

      expect(
        scrollCheck.scrollTop,
        `player-scrollable-lower scrolled > 100px @ ${vp.width}px`
      ).toBeGreaterThan(100);
      expect(
        scrollCheck.deltaBarTop,
        `add-music-bar scrolled upward @ ${vp.width}px`
      ).toBeLessThan(-100);
      expect(
        scrollCheck.deltaLibTop,
        `library-panel scrolled upward @ ${vp.width}px`
      ).toBeLessThan(-100);
      expect(
        Math.abs(scrollCheck.deltaCardTop),
        `now-playing-card remained 100% stationary during scroll @ ${vp.width}px`
      ).toBeLessThanOrEqual(1);

      if (process.env.T25_SCREENSHOT_DIR && vp.width === 375) {
        await page.screenshot({
          path: path.join(process.env.T25_SCREENSHOT_DIR, 't25-375px-after-scroll-lower-pane.png'),
          fullPage: false,
        });
      }

      if (process.env.T22_SCREENSHOT_DIR) {
        fs.mkdirSync(process.env.T22_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.T22_SCREENSHOT_DIR, `after-${vp.width}.png`),
          fullPage: false,
        });
      }
    }

    // Phase 3: Play a YouTube track (16:9 video stage visible) and verify player-scrollable-lower keeps >= 220px visible scroll height & stationary now-playing-card across all 5 viewports, plus <560px virtual-keyboard document-scroll fallback
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => {
      const lower = document.querySelector<HTMLElement>(
        '[data-testid="player-scrollable-lower"]'
      );
      if (lower) lower.scrollTop = 0;
    });
    await page.getByTestId('music-url-input').fill('https://youtu.be/jfKfPfyJRdk');
    await page.getByTestId('play-now-btn').click();
    await expect(page.getByTestId('source-badge')).toHaveText('YouTube');
    await expect(page.getByTestId('toggle-youtube-video-btn')).toContainText('Ẩn video');

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(100);

      const ytLayout = await page.evaluate(async () => {
        const cardEl = document.querySelector<HTMLElement>('[data-testid="now-playing-card"]')!;
        const stageEl = document.querySelector<HTMLElement>(
          '[data-testid="player-adapter-stage"]'
        )!;
        const lowerEl = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        )!;

        lowerEl.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const beforeCardTop = cardEl.getBoundingClientRect().top;

        lowerEl.scrollTop = 220;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const afterCardTop = cardEl.getBoundingClientRect().top;

        return {
          stageHeight: stageEl.getBoundingClientRect().height,
          lowerHeight: lowerEl.getBoundingClientRect().height,
          scrollTop: lowerEl.scrollTop,
          deltaCardTop: afterCardTop - beforeCardTop,
          docScrollWidth: document.documentElement.scrollWidth,
          docClientWidth: document.documentElement.clientWidth,
        };
      });

      expect(
        ytLayout.stageHeight,
        `YouTube 16:9 stage visible @ ${vp.width}px`
      ).toBeGreaterThan(80);
      expect(
        ytLayout.lowerHeight,
        `player-scrollable-lower height >= 220px with YouTube video open @ ${vp.width}px`
      ).toBeGreaterThanOrEqual(220);
      expect(ytLayout.scrollTop).toBeGreaterThan(100);
      expect(Math.abs(ytLayout.deltaCardTop)).toBeLessThanOrEqual(1);
      expect(ytLayout.docScrollWidth).toBeLessThanOrEqual(ytLayout.docClientWidth);
    }

    // Virtual-keyboard / ultra-short viewport fallback (< 560px height): relaxes viewport lock to normal document scroll
    await page.setViewportSize({ width: 375, height: 480 });
    await page.waitForTimeout(80);
    const shortViewportFallback = await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>('.studio-lounge-bg')!;
      const lower = document.querySelector<HTMLElement>(
        '[data-testid="player-scrollable-lower"]'
      )!;
      return {
        shellOverflowY: window.getComputedStyle(shell).overflowY,
        lowerOverflowY: window.getComputedStyle(lower).overflowY,
      };
    });
    expect(shortViewportFallback.shellOverflowY).not.toBe('hidden');
    expect(shortViewportFallback.lowerOverflowY).toBe('visible');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    await context.close();
  }
});
