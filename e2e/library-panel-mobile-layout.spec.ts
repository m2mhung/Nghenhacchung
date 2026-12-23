import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-t23-e2e-'));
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
  { width: 375, height: 812, filename: 'library-panel-375.png' },
  { width: 390, height: 844, filename: 'library-panel-390.png' },
  { width: 430, height: 932, filename: 'library-panel-430.png' },
  { width: 768, height: 1024, filename: 'library-panel-768.png' },
  { width: 1024, height: 768, filename: 'library-panel-1024.png' },
  { width: 1920, height: 1080, filename: 'library-panel-1920.png' },
  { width: 1280, height: 800, filename: 'library-panel-1280.png' },
] as const;

async function checkHeader(page: Page, synced = false) {
  const header = page.getByTestId('library-panel-header');
  const save = header.getByTestId('save-current-track-btn');
  await expect(save).toBeDisabled();
  await expect(save).toHaveText('Đã lưu bài đang phát');
  const items = [header.getByTestId('library-panel-title')];
  if (synced) {
    const cloud = header.getByTestId('library-cloud-status');
    await expect(cloud).toHaveAttribute('data-status', 'synced');
    items.push(cloud);
  }
  items.push(save);
  expect(await header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(48);
  const centers: number[] = [];
  let right = 0;
  for (const item of items) {
    await expect(item).toBeVisible();
    const box = (await item.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(right - 1);
    right = box.x + box.width;
    centers.push(box.y + box.height / 2);
  }
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(4);

  // The tabs share the title's row wherever the panel is at least 600px wide, and no label is cut off.
  const bar = await page.getByTestId('library-panel').evaluate(panel => {
    const head = panel.querySelector('[data-testid="library-panel-header"]')!.getBoundingClientRect();
    const tablist = panel.querySelector<HTMLElement>('[role="tablist"]')!;
    const tabs = tablist.getBoundingClientRect();
    return {
      width: tablist.parentElement!.clientWidth,
      offset: Math.abs(head.y + head.height / 2 - tabs.y - tabs.height / 2),
      gap: tabs.x - head.right,
      cut: [...tablist.querySelectorAll('span')].filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent),
    };
  });
  expect(bar.cut).toEqual([]);
  if (bar.width >= 600) {
    expect(bar.offset).toBeLessThanOrEqual(4);
    expect(bar.gap).toBeGreaterThanOrEqual(0);
  }
}

test('T-23 Mobile LibraryPanel UX — 1-row 3-column segmented tabs & single-row WCAG AA track card actions across 375–1920px', async ({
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

  const screenshotOutDir =
    process.env.VERIFY_UI_OUTPUT_DIR ?? path.resolve(process.cwd(), 'test-results', 'verify-ui');
  fs.mkdirSync(screenshotOutDir, { recursive: true });

  try {
    await page.goto(targetBaseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nickname-input').fill('Minh');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('active-room-id')).toBeVisible();

    // Play a real demo WAV track so LibraryPanel records & renders a saved track card
    const demoTrackUrl = `${targetBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await page.getByTestId('music-url-input').fill(demoTrackUrl);
    await page.getByTestId('play-now-btn').click();

    const libraryPanel = page.getByTestId('library-panel');
    await expect(libraryPanel).toBeVisible();
    const firstRow = libraryPanel.getByTestId('saved-track-row').first();
    await expect(firstRow).toBeVisible();
    await expect(firstRow.getByTestId('play-count-badge')).toContainText('Đã nghe 1 lần');

    // Pause audio so screenshots & layout checks are deterministic
    const playPauseBtn = page.getByTestId('play-pause-btn');
    if (await playPauseBtn.isVisible()) {
      await playPauseBtn.click();
    }

    // Verify WCAG AA (>= 4.5:1) contrast on primary "▶ Phát ngay" across dark & light modes (including couple theme)
    const contrastResults = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-testid="saved-track-play-btn"]'
      )!;
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

      const cssColorToLinearLuminance = (cssColor: string): number => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000000';
        ctx.fillStyle = cssColor;
        ctx.fillRect(0, 0, 1, 1);
        const [r8, g8, b8] = ctx.getImageData(0, 0, 1, 1).data;
        const toLin = (v: number) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * toLin(r8) + 0.7152 * toLin(g8) + 0.0722 * toLin(b8);
      };

      const measureRatio = (): number => {
        const st = window.getComputedStyle(btn);
        const lBg = cssColorToLinearLuminance(st.backgroundColor);
        const lFg = cssColorToLinearLuminance(st.color);
        return (Math.max(lBg, lFg) + 0.05) / (Math.min(lBg, lFg) + 0.05);
      };

      const root = document.documentElement;
      const prevTheme = root.getAttribute('data-theme');
      const prevMode = root.getAttribute('data-mode');

      root.setAttribute('data-theme', 'vinyl');
      root.setAttribute('data-mode', 'dark');
      const vinylDark = measureRatio();

      root.setAttribute('data-theme', 'vinyl');
      root.setAttribute('data-mode', 'light');
      const vinylLight = measureRatio();

      root.setAttribute('data-theme', 'couple');
      root.setAttribute('data-mode', 'light');
      const coupleLight = measureRatio();

      root.setAttribute('data-theme', 'ocean');
      root.setAttribute('data-mode', 'light');
      const oceanLight = measureRatio();

      if (prevTheme === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', prevTheme);
      if (prevMode === null) root.removeAttribute('data-mode');
      else root.setAttribute('data-mode', prevMode);

      return { vinylDark, vinylLight, coupleLight, oceanLight };
    });

    expect(contrastResults.vinylDark, 'vinyl dark WCAG AA').toBeGreaterThanOrEqual(4.5);
    expect(contrastResults.vinylLight, 'vinyl light WCAG AA').toBeGreaterThanOrEqual(4.5);
    expect(contrastResults.coupleLight, 'couple light WCAG AA').toBeGreaterThanOrEqual(4.5);
    expect(contrastResults.oceanLight, 'ocean light WCAG AA').toBeGreaterThanOrEqual(4.5);

    // At 375px, also cycle through Playlists & Stats tabs as a real user to confirm zero overflow on all 3 tabs
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(100);
    await page.getByTestId('lib-tab-playlists').click();
    await expect(page.getByTestId('playlists-view')).toBeVisible();
    const playlistsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(playlistsOverflow, 'playlists tab zero overflow @ 375px').toBe(false);

    await page.getByTestId('lib-tab-stats').click();
    await expect(page.getByTestId('stats-history-view')).toBeVisible();
    const statsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(statsOverflow, 'stats tab zero overflow @ 375px').toBe(false);

    await page.getByTestId('lib-tab-saved').click();
    await expect(page.getByTestId('saved-tracks-view')).toBeVisible();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(120);

      await page.evaluate(() => {
        document
          .querySelector('[data-testid="library-panel"]')
          ?.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      });
      await page.waitForTimeout(100);
      await checkHeader(page);

      const tabSaved = libraryPanel.getByTestId('lib-tab-saved');
      const tabPlaylists = libraryPanel.getByTestId('lib-tab-playlists');
      const tabStats = libraryPanel.getByTestId('lib-tab-stats');

      await expect(tabSaved).toBeVisible();
      await expect(tabPlaylists).toBeVisible();
      await expect(tabStats).toBeVisible();

      const [tabSavedBox, tabPlaylistsBox, tabStatsBox] = await Promise.all([
        tabSaved.boundingBox(),
        tabPlaylists.boundingBox(),
        tabStats.boundingBox(),
      ]);

      expect(tabSavedBox, `tabSavedBox @ ${vp.width}px`).not.toBeNull();
      expect(tabPlaylistsBox, `tabPlaylistsBox @ ${vp.width}px`).not.toBeNull();
      expect(tabStatsBox, `tabStatsBox @ ${vp.width}px`).not.toBeNull();

      // 1. All 3 library tabs sit on 1 single horizontal row (|Δy| <= 2px) and ordered left-to-right without overlap
      expect(
        Math.abs(tabSavedBox!.y - tabPlaylistsBox!.y),
        `|tabSaved.y - tabPlaylists.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(tabSavedBox!.y - tabStatsBox!.y),
        `|tabSaved.y - tabStats.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(tabSavedBox!.x + tabSavedBox!.width).toBeLessThanOrEqual(tabPlaylistsBox!.x + 1);
      expect(tabPlaylistsBox!.x + tabPlaylistsBox!.width).toBeLessThanOrEqual(tabStatsBox!.x + 1);

      // 2. All 4 saved track card action buttons sit on 1 single horizontal row (|Δy| <= 2px) without overlap/overflow
      const playBtn = firstRow.getByTestId('saved-track-play-btn');
      const queueBtn = firstRow.getByTestId('saved-track-queue-btn');
      const playlistBtn = firstRow.getByTestId('saved-track-playlist-btn');
      const deleteBtn = firstRow.getByTestId('saved-track-delete-btn');

      await expect(playBtn).toBeVisible();
      await expect(queueBtn).toBeVisible();
      await expect(playlistBtn).toBeVisible();
      await expect(deleteBtn).toBeVisible();

      const [rowBox, playBox, queueBox, playlistBox, deleteBox] = await Promise.all([
        firstRow.boundingBox(),
        playBtn.boundingBox(),
        queueBtn.boundingBox(),
        playlistBtn.boundingBox(),
        deleteBtn.boundingBox(),
      ]);

      expect(rowBox, `rowBox @ ${vp.width}px`).not.toBeNull();
      expect(playBox, `playBox @ ${vp.width}px`).not.toBeNull();
      expect(queueBox, `queueBox @ ${vp.width}px`).not.toBeNull();
      expect(playlistBox, `playlistBox @ ${vp.width}px`).not.toBeNull();
      expect(deleteBox, `deleteBox @ ${vp.width}px`).not.toBeNull();

      expect(
        Math.abs(playBox!.y - queueBox!.y),
        `|play.y - queue.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(playBox!.y - playlistBox!.y),
        `|play.y - playlist.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(playBox!.y - deleteBox!.y),
        `|play.y - delete.y| <= 2 @ ${vp.width}px`
      ).toBeLessThanOrEqual(2);

      // Strictly left-to-right with zero overlap and contained within saved-track-row
      expect(playBox!.x).toBeGreaterThanOrEqual(rowBox!.x - 1);
      expect(playBox!.x + playBox!.width).toBeLessThanOrEqual(queueBox!.x + 1);
      expect(queueBox!.x + queueBox!.width).toBeLessThanOrEqual(playlistBox!.x + 1);
      expect(playlistBox!.x + playlistBox!.width).toBeLessThanOrEqual(deleteBox!.x + 1);
      expect(deleteBox!.x + deleteBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1);

      // 3. Zero horizontal overflow across document, library panel, tablist, tabs, row, and action buttons
      const geometry = await page.evaluate(() => {
        const doc = document.documentElement;
        const panel = document.querySelector<HTMLElement>('[data-testid="library-panel"]')!;
        const tablist = panel.querySelector<HTMLElement>('[role="tablist"]')!;
        const tSaved = panel.querySelector<HTMLElement>('[data-testid="lib-tab-saved"]')!;
        const tPlaylists = panel.querySelector<HTMLElement>('[data-testid="lib-tab-playlists"]')!;
        const tStats = panel.querySelector<HTMLElement>('[data-testid="lib-tab-stats"]')!;
        const row = panel.querySelector<HTMLElement>('[data-testid="saved-track-row"]')!;
        const actions = row.querySelector<HTMLElement>('[data-testid="saved-track-actions"]')!;
        const bPlay = row.querySelector<HTMLElement>('[data-testid="saved-track-play-btn"]')!;
        const bQueue = row.querySelector<HTMLElement>('[data-testid="saved-track-queue-btn"]')!;
        const bPl = row.querySelector<HTMLElement>('[data-testid="saved-track-playlist-btn"]')!;
        const bDel = row.querySelector<HTMLElement>('[data-testid="saved-track-delete-btn"]')!;

        return {
          docOverflow: doc.scrollWidth - doc.clientWidth,
          panelOverflow: panel.scrollWidth - panel.clientWidth,
          tablistOverflow: tablist.scrollWidth - tablist.clientWidth,
          tSavedOverflow: tSaved.scrollWidth - tSaved.clientWidth,
          tPlaylistsOverflow: tPlaylists.scrollWidth - tPlaylists.clientWidth,
          tStatsOverflow: tStats.scrollWidth - tStats.clientWidth,
          rowOverflow: row.scrollWidth - row.clientWidth,
          actionsOverflow: actions.scrollWidth - actions.clientWidth,
          bPlayOverflow: bPlay.scrollWidth - bPlay.clientWidth,
          bQueueOverflow: bQueue.scrollWidth - bQueue.clientWidth,
          bPlOverflow: bPl.scrollWidth - bPl.clientWidth,
          bDelOverflow: bDel.scrollWidth - bDel.clientWidth,
        };
      });

      expect(geometry.docOverflow, `doc overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.panelOverflow, `panel overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.tablistOverflow, `tablist overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.tSavedOverflow, `tabSaved overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(
        geometry.tPlaylistsOverflow,
        `tabPlaylists overflow @ ${vp.width}px`
      ).toBeLessThanOrEqual(0);
      expect(geometry.tStatsOverflow, `tabStats overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.rowOverflow, `row overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.actionsOverflow, `actions overflow @ ${vp.width}px`).toBeLessThanOrEqual(0);
      expect(geometry.bPlayOverflow, `playBtn unclipped @ ${vp.width}px`).toBeLessThanOrEqual(1);
      expect(geometry.bQueueOverflow, `queueBtn unclipped @ ${vp.width}px`).toBeLessThanOrEqual(1);
      expect(geometry.bPlOverflow, `playlistBtn unclipped @ ${vp.width}px`).toBeLessThanOrEqual(1);
      expect(geometry.bDelOverflow, `deleteBtn unclipped @ ${vp.width}px`).toBeLessThanOrEqual(1);

      // 4. Capture crisp viewport screenshot showing LibraryPanel inside the live room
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

test('synced Google library and saved demo share one header row', async ({ page }) => {
  // Use the real room server and sync hook, substituting only the account and cloud storage.
  const { createServer } = await import('vite');
  const server = await createServer({
    server: {
      host: '127.0.0.1', port: 0, hmr: false,
      proxy: {
        '/socket.io': { target: targetBaseUrl, ws: true },
        '/api': targetBaseUrl,
        '/demo-tracks': targetBaseUrl,
      },
    },
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await server.listen();
    // Prevent a late anonymous Firebase auth callback from replacing the fixture user.
    await page.route('**/account/firebaseConfig.ts*', route => route.fulfill({
      contentType: 'application/javascript',
      body: 'export const FIREBASE_CONFIG = {}; export const isCloudConfigured = () => false;',
    }));
    await page.route('**/account/cloudLibrary.ts*', route => route.fulfill({
      contentType: 'application/javascript',
      body: `
        export const getDeviceId = () => 'test-device';
        export const readCloudLibrary = async () => null;
        export const writeCloudLibrary = async () => {};
        export const watchCloudLibrary = async () => () => {};
      `,
    }));
    const url = server.resolvedUrls!.local[0];
    await page.goto(url);
    await page.getByTestId('nickname-input').fill('Minh');
    await page.getByTestId('create-room-btn').click();
    await expect(page.getByTestId('active-room-id')).toBeVisible();
    await page.getByTestId('music-url-input').fill(url + 'demo-tracks/dem-mua-sai-gon.wav');
    await page.getByTestId('play-now-btn').click();
    await expect(page.getByTestId('save-current-track-btn')).toBeDisabled();
    await page.evaluate(async () => {
      const accountModule = '/src/client/features/account/accountStore.ts';
      const { resetAccountForTests } = await import(accountModule);
      resetAccountForTests({
        configured: true, ready: true,
        user: { uid: 'test-minh', displayName: 'Minh', email: 'minh@example.com', photoURL: null },
      });
    });
    for (const { width, height } of VIEWPORTS) {
      await page.setViewportSize({ width, height });
      const header = page.getByTestId('library-panel-header');
      await header.scrollIntoViewIfNeeded();
      await checkHeader(page, true);
      if (width === 375 || width === 1280) {
        await page.getByTestId('library-panel').screenshot({
          path: path.join(process.env.VERIFY_UI_OUTPUT_DIR ?? 'test-results', `synced-${width}.png`),
        });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});
