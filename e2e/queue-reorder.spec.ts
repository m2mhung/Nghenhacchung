import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import { createVercelStatelessServer, type StatelessVercelServerInstance } from './vercelStatelessServer.js';

let socketServer: AppServerInstance;
let p2pServer: StatelessVercelServerInstance;
let socketUrl: string;
let p2pUrl: string;

test.beforeAll(async () => {
  const clientDistDir = resolve('dist/client');
  if (!existsSync(resolve(clientDistDir, 'index.html'))) {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { stdio: 'inherit' });
    else execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
  }
  socketServer = createAppServer({
    clientDistDir,
    uploadsDir: resolve('test-results/queue-server/uploads'),
    demoTracksDir: resolve('test-results/queue-server/demo-tracks'),
  });
  p2pServer = createVercelStatelessServer({ clientDistDir });
  socketUrl = (await socketServer.start(0, '127.0.0.1')).url;
  p2pUrl = (await p2pServer.start(0, '127.0.0.1')).url;
});

test.afterAll(async () => {
  await socketServer?.close();
  await p2pServer?.close();
});

const titles = (page: Page) => page.locator('[data-queue-row] p').allTextContents();

async function join(page: Page, url: string, nickname: string): Promise<void> {
  await page.goto(url);
  await page.getByTestId('nickname-input').fill(nickname);
  await page.getByTestId('join-room-submit').click();
  await expect(page.getByTestId('active-room-id')).toBeVisible();
}

for (const mode of ['socketio', 'p2p'] as const) {
  test(`drags a queued song to the top for everybody in ${mode}`, async ({ page: host, context }, info) => {
    const base = mode === 'p2p' ? p2pUrl : socketUrl;
    const created = await host.request.post(`${base}/api/rooms`, { data: { nickname: 'Minh' } });
    const url = `${base}/${(await created.json()).roomId}${mode === 'p2p' ? '?transport=p2p-local' : ''}`;
    await join(host, url, 'Minh');
    const guest = await context.newPage();
    await join(guest, url, 'Lan');
    await host.bringToFront();

    const songs = ['dem-mua-sai-gon', 'lofi-chieu-cuoi-tuan', 'song-bien-hoang-hon', 'dem-mua-sai-gon'];
    for (const [i, song] of songs.entries()) {
      await host.getByTestId('music-url-input').fill(`${base}/demo-tracks/${song}.wav`);
      await host.getByTestId(i === 0 ? 'play-now-btn' : 'add-queue-btn').click();
      await expect(host.locator('[data-queue-row]')).toHaveCount(i);
    }
    const [a, b, c] = await titles(host);
    await expect.poll(() => titles(guest)).toEqual([a, b, c]);

    // Drag the last song by its title above the first one.
    const rows = host.locator('[data-queue-row]');
    await rows.nth(0).scrollIntoViewIfNeeded();
    await rows.nth(2).scrollIntoViewIfNeeded();
    const from = (await rows.nth(2).locator('p').boundingBox())!;
    const to = (await rows.nth(0).boundingBox())!;
    await host.mouse.move(from.x + 40, from.y + 8);
    await host.mouse.down();
    await host.mouse.move(from.x + 40, (from.y + to.y) / 2, { steps: 6 });
    await expect(host.locator('[data-dragging]')).toHaveCount(1);
    await host.mouse.move(from.x + 40, to.y + 6, { steps: 6 });
    await host.screenshot({ path: info.outputPath(`dragging-${mode}.png`) });
    await host.mouse.up();
    await expect(host.locator('[data-dragging]')).toHaveCount(0);
    expect(await titles(host)).toEqual([c, a, b]);
    await expect.poll(() => titles(guest)).toEqual([c, a, b]);

    // The guest moves it back down with the keyboard.
    await guest.bringToFront();
    const handle = guest.locator('[data-queue-handle]').first();
    await handle.focus();
    await handle.press('ArrowDown');
    await expect.poll(() => titles(host)).toEqual([a, c, b]);
    await expect(guest.locator('[data-queue-handle]').nth(1)).toBeFocused();
  });
}

test('puts the queue beside a big video and back below it when there is no room', async ({ page }, info) => {
  await page.setViewportSize({ width: 2560, height: 1333 });
  const created = await page.request.post(`${socketUrl}/api/rooms`, { data: { nickname: 'Minh' } });
  await join(page, `${socketUrl}/${(await created.json()).roomId}`, 'Minh');
  await page.getByTestId('music-url-input').fill('https://youtu.be/jfKfPfyJRdk');
  await page.getByTestId('play-now-btn').click();
  await expect(page.getByTestId('source-badge')).toHaveText('YouTube');
  const card = page.getByTestId('now-playing-card');
  await expect(card.getByTestId('track-queue-list')).toBeVisible();

  // Wherever the divider is, nothing big stays empty beside the video.
  const holes = () => page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    const [video, title, controls, queue] = [rect('[data-testid=player-adapter-stage]')!, rect('.nnc-np-info')!, rect('.nnc-np-controls')!, rect('.nnc-np-queue')];
    const end = queue ? queue.bottom : controls.bottom;
    return { title: title.top - video.top, middle: controls.top - title.bottom, end: video.bottom - end };
  });
  for (const share of [0.4, 0.46, 0.55, 0.78, 0.6]) {
    const divider = (await page.getByTestId('room-splitter').boundingBox())!;
    await page.mouse.move(divider.x + divider.width / 2, divider.y + 300);
    await page.mouse.down();
    await page.mouse.move(2560 * share, divider.y + 300, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => { const gaps = await holes(); return gaps.middle <= 16 && Math.max(gaps.title, gaps.end) <= 80; }, { message: `divider at ${share}` }).toBe(true);
  }

  const songs = ['lofi-chieu-cuoi-tuan', 'dem-mua-sai-gon', 'song-bien-hoang-hon'];
  for (let i = 0; i < 9; i++) {
    await page.getByTestId('music-url-input').fill(`${socketUrl}/demo-tracks/${songs[i % 3]}.wav?n=${i}`);
    await page.getByTestId('add-queue-btn').click();
    await expect(page.locator('[data-queue-row]')).toHaveCount(i + 1);
  }
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  const [video, list, controls, all] = [await box('player-adapter-stage'), await box('queue-scroll'),
    await box('player-transport-row'), await box('now-playing-card')];
  expect(list.x).toBeGreaterThan(video.x + video.width);
  expect(list.y).toBeGreaterThan(controls.y + controls.height);
  expect(Math.abs(list.y + list.height - video.y - video.height)).toBeLessThanOrEqual(2);
  expect(all.height - video.height).toBeLessThan(120); // The queue does not make the card taller.

  // The list scrolls by itself while a song is held at its lower edge.
  const ids = () => page.locator('[data-queue-row]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')));
  const before = await ids();
  const first = (await page.locator('[data-queue-row] p').first().boundingBox())!;
  await page.mouse.move(first.x + 30, first.y + 8);
  await page.mouse.down();
  await page.mouse.move(first.x + 30, list.y + list.height - 6, { steps: 8 });
  await expect.poll(() => page.getByTestId('queue-scroll').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await page.screenshot({ path: info.outputPath('beside.png') });
  await page.mouse.up();
  await expect.poll(ids).toEqual([...before.slice(1), before[0]]);

  // The library scrolls with its pane only, and its tabs stay in reach.
  const lower = page.getByTestId('player-scrollable-lower');
  await expect(lower.getByTestId('track-queue-list')).toHaveCount(0);
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect(lower.getByTestId('track-queue-list')).toBeVisible();
  await expect(card.getByTestId('track-queue-list')).toHaveCount(0);
  expect(await ids()).toEqual([...before.slice(1), before[0]]);
  await lower.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  expect(await page.getByTestId('saved-tracks-view').evaluate((el) => [...el.querySelectorAll('*')]
    .filter((child) => /auto|scroll/.test(getComputedStyle(child).overflowY)).length)).toBe(0);
  await expect(page.getByTestId('library-panel-header')).toBeInViewport();

  // Without the video there is nothing to sit beside.
  await page.setViewportSize({ width: 2560, height: 1333 });
  await expect(card.getByTestId('track-queue-list')).toBeVisible();
  await page.getByTestId('toggle-youtube-video-btn').click();
  await expect(lower.getByTestId('track-queue-list')).toBeVisible();
});

test('drags with a finger on the handle and still scrolls on the rest of the row', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const created = await page.request.post(`${socketUrl}/api/rooms`, { data: { nickname: 'Minh' } });
  await join(page, `${socketUrl}/${(await created.json()).roomId}`, 'Minh');
  for (const [i, song] of ['dem-mua-sai-gon', 'lofi-chieu-cuoi-tuan', 'song-bien-hoang-hon'].entries()) {
    await page.getByTestId('music-url-input').fill(`${socketUrl}/demo-tracks/${song}.wav`);
    await page.getByTestId(i === 0 ? 'play-now-btn' : 'add-queue-btn').click();
    await expect(page.locator('[data-queue-row]')).toHaveCount(i);
  }
  const [a, b] = await titles(page);
  const cdp = await context.newCDPSession(page);
  const swipe = async (x: number, y: number, dy: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / 8 }] });
      await page.waitForTimeout(20);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await page.locator('[data-queue-row]').nth(1).scrollIntoViewIfNeeded();
  const handle = (await page.locator('[data-queue-handle]').nth(0).boundingBox())!;
  expect(handle.width).toBeGreaterThanOrEqual(44);
  expect(handle.height).toBeGreaterThanOrEqual(44);
  const title = (await page.locator('[data-queue-row] p').nth(1).boundingBox())!;
  await swipe(title.x + 60, title.y + 8, -120);
  await page.waitForTimeout(300);
  expect(await titles(page)).toEqual([a, b]);

  const from = (await page.locator('[data-queue-handle]').nth(0).boundingBox())!;
  await swipe(from.x + from.width / 2, from.y + from.height / 2, 70);
  await expect.poll(() => titles(page)).toEqual([b, a]);
  await context.close();
});

test('seeks the room once per drag of the seek bar, also when let go beside it', async ({ page }) => {
  const sent: string[] = [];
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => {
    if (String(payload).includes('playback:seek')) sent.push(String(payload));
  }));
  const created = await page.request.post(`${socketUrl}/api/rooms`, { data: { nickname: 'Minh' } });
  await join(page, `${socketUrl}/${(await created.json()).roomId}`, 'Minh');
  await page.getByTestId('music-url-input').fill(`${socketUrl}/demo-tracks/dem-mua-sai-gon.wav`);
  await page.getByTestId('play-now-btn').click();
  await expect(page.getByTestId('playback-time')).not.toContainText('/ 00:00');
  await expect.poll(async () => Number(await page.getByTestId('seek-slider').inputValue())).toBeGreaterThan(0);
  const bar = (await page.getByTestId('seek-slider').boundingBox())!;
  const y = bar.y + bar.height / 2;
  await page.mouse.move(bar.x + bar.width * 0.2, y);
  await page.mouse.down();
  for (let i = 0; i < 10; i++) await page.mouse.move(bar.x + bar.width * (0.2 + i * 0.03), y + i * 6);
  await page.waitForTimeout(300);
  expect(sent).toHaveLength(0);
  await page.mouse.up();
  await expect.poll(() => sent.length).toBe(1);
  const max = Number(await page.getByTestId('seek-slider').getAttribute('max'));
  expect(Math.abs(Number(/"positionSec":([\d.]+)/.exec(sent[0])![1]) / max - 0.47)).toBeLessThan(0.05);
  // It follows the song again.
  const after = Number(await page.getByTestId('seek-slider').inputValue());
  await expect.poll(async () => Number(await page.getByTestId('seek-slider').inputValue())).toBeGreaterThan(after);
});
