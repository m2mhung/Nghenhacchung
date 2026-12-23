import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createAppServer } from '../src/server/index.js';
import { createVercelStatelessServer } from './vercelStatelessServer.js';
import { wireStatelessWebRtcSignalRelay } from './signalRelay.js';

let base = process.env.VERIFY_UI_BASE_URL;
let stateless = process.env.VERIFY_UI_SERVERLESS_URL;
const servers: Array<{ close(): Promise<void> }> = [];

test.beforeAll(async () => {
  const clientDistDir = resolve('dist/client');
  if (!base) {
    const server = createAppServer({
      clientDistDir, uploadsDir: resolve('test-results/m13/uploads'),
      demoTracksDir: resolve('test-results/m13/demo-tracks'),
    });
    servers.push(server);
    base = (await server.start(0, '127.0.0.1')).url;
  }
  if (!stateless) {
    const server = createVercelStatelessServer({ clientDistDir });
    servers.push(server);
    stateless = (await server.start(0, '127.0.0.1')).url;
  }
});
test.afterAll(async () => { await Promise.all(servers.map(server => server.close())); });

function monitor(pages: Page[]) {
  const errors: string[] = [];
  for (const page of pages) {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  }
  return errors;
}

async function enter(page: Page, name = 'Hưng', invite?: string) {
  await page.goto(invite ?? base!);
  await page.getByTestId('nickname-input').fill(name);
  await page.getByTestId(invite ? 'join-room-submit' : 'create-room-btn').click();
  const room = page.getByTestId('active-room-id');
  await expect(room).toBeVisible();
  return (await room.innerText()).trim();
}

test('Studio geometry with camera and populated minutes from 375 to 1920px', async ({ page }) => {
  const errors = monitor([page]);
  await enter(page);
  const byId = (id: string) => page.getByTestId(id);
  const box = async (id: string) => {
    await expect(byId(id)).toBeVisible();
    return (await byId(id).boundingBox())!;
  };
  const aligned = async (tolerance: number, ...ids: string[]) => {
    const boxes = await Promise.all(ids.map(box));
    const centers = boxes.map(b => b.y + b.height / 2);
    expect(Math.max(...centers) - Math.min(...centers), ids.join(', ')).toBeLessThanOrEqual(tolerance);
    boxes.slice(1).forEach((b, i) => expect(boxes[i].x + boxes[i].width).toBeLessThanOrEqual(b.x + 0.1));
  };
  await byId('meeting-open-modal-btn').click();
  for (let i = 0; i < 7; i++) {
    await byId('meeting-manual-note-input').fill(i ? `Bản thu số ${i}` : 'Giao cho Lan chuẩn bị tài liệu hướng dẫn trước thứ 6.');
    await byId('meeting-manual-note-submit').click();
    await expect(byId('meeting-manual-note-input')).toHaveValue('');
  }
  await byId('meeting-generate-btn').click();
  await expect(byId('task-row-0')).toBeVisible();
  await byId('meeting-modal-close-btn').click();
  await expect(byId('meeting-counts-badge')).toHaveText('7 mục · 1 việc');
  await byId('toggle-camera-btn').click();
  await expect(byId('flip-camera-btn')).toBeVisible();
  for (const [width, height] of [[1536, 864], [1280, 800], [1920, 1080], [375, 812]]) {
    await page.setViewportSize({ width, height });
    if (width < 640) await byId('mobile-tab-comms').click();
    const panel = byId('comms-panel');
    await panel.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await aligned(4, 'voice-join-btn', 'voice-dsp-toggle-btn');
    const volume = await box('voice-volume-slider');
    const duck = await box('auto-duck-toggle');
    expect(volume.y + volume.height <= duck.y || volume.x + volume.width <= duck.x).toBe(true);
    if (width >= 640) {
      await aligned(6, 'voice-volume-slider', 'auto-duck-toggle');
      await aligned(4, 'meeting-record-toggle-btn', 'meeting-open-modal-btn', 'meeting-livestream-record-btn');
    }
    await aligned(4, 'toggle-camera-btn', 'flip-camera-btn', 'toggle-screen-share-btn', 'share-tab-audio-btn');
    expect((await box('flip-camera-btn')).width).toBeLessThanOrEqual(46);
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const cluster = (await box('chat-message-list')).y - (await box('comms-panel')).y;
    console.log({ width, cluster });
    await panel.screenshot({ path: `test-results/m13/studio-${width}.png` });
    if (width === 1536) expect(cluster).toBeLessThanOrEqual(340);
  }
  expect(errors).toEqual([]);
});

test('Whiteboard shows every button without scrolling from 375px to 4K', async ({ page }) => {
  const errors = monitor([page]);
  await enter(page);
  await page.getByTestId('open-whiteboard-header-btn').click();
  await page.getByTestId('whiteboard-share-room-btn').click();
  for (const [width, height] of [[375, 740], [820, 1180], [1024, 768], [1366, 768], [1920, 1000], [3840, 2000]]) {
    await page.setViewportSize({ width, height });
    await expect(page.getByTestId('whiteboard-clear-btn')).toBeInViewport({ ratio: 1 });
    const hidden = await page.locator('.wb-top button, .wb-row button').evaluateAll(buttons => buttons
      .filter(button => button.getClientRects().length > 0)
      .filter(button => {
        const box = button.getBoundingClientRect();
        const bar = button.closest('.wb-top, .wb-row')!.getBoundingClientRect();
        return box.left < 0 || box.right > Math.min(innerWidth, bar.right) + 0.5 || box.bottom > innerHeight + 0.5 ||
          button.scrollWidth > button.clientWidth + 1;
      }).map(button => (button as HTMLElement).dataset.testid ?? button.textContent));
    expect(hidden, `${width}px`).toEqual([]);
    if (width >= 1024) {
      for (const bar of await page.locator('.wb-top, .wb-row').all()) {
        expect((await bar.boundingBox())!.height, `one line at ${width}px`).toBeLessThanOrEqual(56);
      }
    }
  }
  expect(errors).toEqual([]);
});

test('Room columns resize by dragging, keep readable widths and are remembered', async ({ page }) => {
  const errors = monitor([page]);
  await page.setViewportSize({ width: 1366, height: 768 });
  await enter(page);
  const width = async (id: string) => (await page.getByTestId(id).boundingBox())!.width;
  const drag = async (dx: number) => {
    const handle = (await page.getByTestId('room-splitter').boundingBox())!;
    const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 5 });
    await page.mouse.up();
  };
  const [player, comms] = [await width('player-workspace-pane'), await width('comms-panel-pane')];
  await drag(-150);
  expect(await width('player-workspace-pane')).toBeCloseTo(player - 150, -1);
  expect(await width('comms-panel-pane')).toBeCloseTo(comms + 150, -1);
  await enter(page);
  expect(await width('player-workspace-pane')).toBeCloseTo(player - 150, -1);
  await drag(-2000);
  expect(await width('player-workspace-pane')).toBeGreaterThanOrEqual(479);
  await drag(2000);
  expect(await width('comms-panel-pane')).toBeGreaterThanOrEqual(343);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.getByTestId('room-splitter').dblclick();
  expect(await width('player-workspace-pane')).toBeCloseTo(player, -1);
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(page.getByTestId('room-splitter')).toBeHidden();
  expect(errors).toEqual([]);
});

for (const [width, height] of [[1536, 864], [1280, 768], [1280, 800]]) {
  for (const p2p of [false, true]) {
    const mode = p2p ? 'P2P' : 'Socket.IO';
    test(`three-way voice and chat at ${width}x${height} over ${mode}`, async ({ browser, page }) => {
      const peers = [page, await browser.newPage(), await browser.newPage()];
      const errors = monitor(peers);
      try {
        for (const peer of peers) await peer.setViewportSize({ width, height });
        let invite: string;
        if (p2p) {
          await wireStatelessWebRtcSignalRelay(peers.map(peer => peer.context()), () => peers);
          const room = await page.request.post(stateless + '/api/rooms', { data: { nickname: 'Hưng' } });
          expect(room.status()).toBe(201);
          invite = stateless + '/' + (await room.json()).roomId + '?transport=p2p-local';
          await enter(page, 'Hưng', invite);
        } else {
          invite = base + '/' + await enter(page);
        }
        await enter(peers[1], 'Mai', invite);
        await enter(peers[2], 'Lan', invite);
        for (const peer of peers) {
          await peer.getByTestId('voice-join-btn').click();
          await expect(peer.getByTestId('voice-dsp-toggle-btn')).toHaveAttribute('aria-pressed', 'true');
          await expect(peer.getByTestId('voice-dsp-status')).toContainText(/Rust WASM.*AGC/);
        }
        for (const peer of peers) {
          await expect(peer.getByTestId('voice-status-bar')).toHaveAttribute('data-voice-connected-peers', '2');
          const list = peer.getByTestId('chat-message-list');
          await expect(list).toBeVisible();
          expect((await list.boundingBox())!.height).toBeGreaterThanOrEqual(120);
          if (peer === page) {
            await peer.screenshot({ path: `test-results/m13/initial-${mode}-${width}-${height}.png` });
          }
          if (height <= 800) {
            await peer.getByTestId('comms-panel-pane').evaluate(el => el.scrollTop = el.scrollHeight);
          }
          for (const id of ['chat-input', 'chat-send-btn']) {
            const control = peer.getByTestId(id);
            await expect(control).toBeInViewport({ ratio: 0.99 });
          }
        }
        const message = 'Cả phòng nghe rõ không?';
        await page.getByTestId('chat-input').fill(message);
        await page.getByTestId('chat-send-btn').click();
        for (const peer of peers) {
          await expect(peer.getByTestId('chat-message-list').getByText(message, { exact: true })).toBeInViewport();
          await expect(peer.getByTestId('voice-status-bar')).toHaveAttribute('data-voice-connected-peers', '2');
        }
        await page.screenshot({ path: `test-results/m13/chat-${mode}-${width}.png` });
        expect(errors).toEqual([]);
      } finally {
        await Promise.all(peers.slice(1).map(peer => peer.close()));
      }
    });
  }
}

for (const [width, height] of [[1024, 800], [1280, 800], [1536, 864], [1920, 1080]]) {
  test(`desktop header and utilities at ${width}`, async ({ page }) => {
    const errors = monitor([page]);
    await page.setViewportSize({ width, height });
    await enter(page);
    await page.evaluate(() => window.dispatchEvent(Object.assign(
      new Event('beforeinstallprompt', { cancelable: true }),
      { prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }) },
    )));
    await expect(page.getByTestId('pwa-install-btn')).toBeVisible();
    const controls = page.locator('#room-header-controls');
    expect((await controls.boundingBox())!.height).toBeLessThanOrEqual(52);
    expect((await page.locator('header.sticky').boundingBox())!.height).toBeLessThanOrEqual(72);
    const centers = await controls.locator('button:visible').evaluateAll(buttons => buttons.map(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.y + bounds.height / 2;
    }));
    expect(centers.length).toBeGreaterThan(1);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(6);
    const menu = page.getByTestId('room-utilities-menu-btn');
    const panel = page.getByTestId('room-utilities-popover');
    await menu.click();
    await expect(panel).toBeInViewport({ ratio: 1 });
    const wake = page.getByTestId('wake-lock-toggle');
    await wake.click();
    await expect(wake).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('sleep-timer-btn').click();
    await page.getByTestId('sleep-preset-30').click();
    await expect(page.getByTestId('sleep-timer-countdown')).toHaveCount(1);
    if (await panel.isVisible()) await menu.click();
    await expect(panel).toBeHidden();
    await expect(page.getByTestId('room-utilities-active-dot')).toBeVisible();
    await page.screenshot({ path: `test-results/m13/header-${width}.png` });
    expect(errors).toEqual([]);
  });
}

test('truncated HTTP audio reconnects and advances beyond the first quarter', async ({ page }) => {
  const errors = monitor([page]);
  const path = '/demo-tracks/song-bien-hoang-hon.wav';
  const full = readFileSync(resolve('dist/client', '.' + path));
  // Preserve the full 16s RIFF metadata while cutting the HTTP body at 4s.
  const prefix = full.subarray(0, 44 + (full.length - 44) / 4);
  let first = true;
  let retried = false;
  await page.route('**' + path + '*', async route => {
    if (first) {
      first = false;
      await route.fulfill({
        status: 206,
        headers: { 'Content-Range': 'bytes 0-' + (prefix.length - 1) + '/' + full.length },
        contentType: 'audio/wav',
        body: prefix,
      });
    } else if (new URL(route.request().url()).searchParams.get('retry') === '1') {
      retried = true;
      await route.continue();
    }
    // Leave follow-up ranges on the broken URL pending until Chromium cancels
    // them. Only a fresh adapter request can fetch the remainder of the song.
  });
  await enter(page);
  await page.getByTestId('music-url-input').fill(base + path);
  await page.getByTestId('play-now-btn').click();
  const audio = page.getByTestId('html5-audio-element');
  const position = () => audio.evaluate((el: HTMLAudioElement) => el.paused || el.seeking || el.readyState < 3 ? 0 : el.currentTime);
  await expect.poll(position, { intervals: [100] }).toBeGreaterThan(2);
  await expect(audio).toHaveJSProperty('duration', 16);
  await expect.poll(() => retried, { timeout: 16000 }).toBe(true);
  await expect(audio).toHaveJSProperty('duration', 16);
  await expect.poll(position).toBeGreaterThan(5);
  const resumed = await position();
  await expect.poll(position).toBeGreaterThan(resumed + 0.5);
  expect(errors).toEqual([]);
});
