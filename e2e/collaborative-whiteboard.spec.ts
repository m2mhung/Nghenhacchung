import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import {
  createVercelStatelessServer,
  type StatelessVercelServerInstance,
} from './vercelStatelessServer.js';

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

  const built = fs.statSync(path.join(clientDistDir, 'index.html'), { throwIfNoEntry: false });
  const inputs = [
    'public/sw.js', 'src/client/features/whiteboard/WhiteboardModal.tsx',
    'src/client/features/whiteboard/Board.tsx', 'src/client/features/whiteboard/Cards.tsx',
    'src/client/transport/p2pSocketAdapter.ts', 'src/client/transport/p2pFileShare.ts',
  ];
  if (!built || !fs.existsSync(path.join(clientDistDir, 'demo-tracks', 'dem-mua-sai-gon.wav')) ||
      inputs.some(file => fs.statSync(file).mtimeMs > built.mtimeMs)) {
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

  const output = path.join(rootDir, 'test-results');
  fs.mkdirSync(output, { recursive: true });
  ephemeralTempDir = fs.mkdtempSync(path.join(output, 'nnc-whiteboard-e2e-'));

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

const question = 'Làm sao chốt kiến trúc P2P cho buổi họp?';
const idea = 'Dùng bảng trắng vẽ sơ đồ luồng trực tiếp';
const answer = 'Đã có đồng bộ WebRTC DataChannel 2 chiều';
const board = (p: Page, id: string) => p.getByTestId('whiteboard-' + id);
const card = (p: Page, text: string) => board(p, 'sticky-card').filter({ hasText: text });
const count = (p: Page, n: number) =>
  expect(p.getByTestId('open-whiteboard-comms-btn')).toContainText('· ' + n);

async function watch(pages: Page[], p2p = false) {
  const errors: string[] = [];
  for (const page of pages) {
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));
    if (p2p) page.on('request', req => {
      if (req.url().includes('/socket.io')) errors.push(req.url());
    });
  }
  if (p2p) await wireStatelessWebRtcSignalRelay(pages.map(p => p.context()), () => pages);
  return errors;
}

async function join(p: Page, url: string, name: string) {
  await p.goto(url);
  await expect(p.getByTestId('invited-room-code')).toBeVisible();
  await p.getByTestId('nickname-input').fill(name);
  await p.getByTestId('join-room-submit').click();
  await expect(p.getByTestId('active-room-id')).toBeVisible();
}

async function playing(p: Page) {
  const audio = p.getByTestId('html5-audio-element');
  const time = () => audio.evaluate((a: HTMLAudioElement) => a.paused ? 0 : a.currentTime);
  await expect.poll(time).toBeGreaterThan(await time());
}

async function draw(p: Page, type: 'mouse' | 'touch' | 'pen' = 'mouse', startX?: number) {
  const box = (await board(p, 'canvas').boundingBox())!;
  const x = box.x + (startX ?? box.width * (type === 'pen' ? 0.75 : 0.45));
  const y = box.y + box.height * (type === 'pen' ? 0.35 : 0.6);
  if (type === 'mouse') {
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + 140, y - 60, { steps: 10 });
    await p.mouse.up();
    return;
  }
  // Native input keeps pointer capture and coalesced events working in Chromium.
  const session = await p.context().newCDPSession(p);
  if (type === 'touch') {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 60, y }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    const pen = { pointerType: 'pen', button: 'left', buttons: 1, x, y } as const;
    await session.send('Input.dispatchMouseEvent', { ...pen, type: 'mousePressed', force: 0.3 });
    for (let i = 1; i <= 10; i++) {
      await session.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseMoved',
        x: x + i * 12, y: y - i * 5, force: 0.3 + i * 0.055 });
    }
    await session.send('Input.dispatchMouseEvent', { ...pen, type: 'mouseReleased',
      x: x + 120, y: y - 50, buttons: 0 });
  }
  await session.detach();
}

async function post(p: Page, category: 'idea' | 'question') {
  await board(p, 'add-sticky-' + category).click();
  const text = category === 'idea' ? idea : question;
  await board(p, 'sticky-input').fill(text);
  await board(p, 'sticky-submit').click();
  await expect(card(p, text)).toBeVisible();
}

async function checkBottomBar(page: Page) {
  for (const id of ['add-sticky-idea', 'page-tab-0']) {
    const control = board(page, 'modal').getByTestId('whiteboard-' + id);
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  }
}

test('Split-View preserves ink across resizing, chat, file pins and Voice', async ({ browser, page: host }) => {
  const guest = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true });
  const errors = await watch([host, guest]);
  await host.goto(statefulBaseUrl);
  await expect(host.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
  await host.getByTestId('nickname-input').fill('Minh');
  await host.getByTestId('create-room-btn').click();
  const room = (await host.getByTestId('active-room-id').innerText()).trim();
  await join(guest, statefulBaseUrl + '/' + room, 'Lan');
  const name = 'meeting.md';
  await host.getByTestId('chat-file-input').setInputFiles({
    name, mimeType: 'text/markdown', buffer: Buffer.from('# Meeting'),
  });
  await expect(guest.getByTestId('shared-file-card')).toHaveCount(1);
  await host.getByTestId('open-whiteboard-header-btn').click();
  await board(host, 'share-room-btn').click();
  await checkBottomBar(host);
  await checkBottomBar(guest);

  const sidebar = board(host, 'chat-sidebar');
  const canvas = board(host, 'canvas');
  const divider = board(host, 'split-resizer');
  await expect(divider).toHaveRole('separator');
  const panes = async () => {
    const left = (await canvas.boundingBox())!;
    const split = (await divider.boundingBox())!;
    const right = (await sidebar.boundingBox())!;
    expect(left.x + left.width).toBeLessThanOrEqual(split.x);
    expect(split.x + split.width).toBeLessThanOrEqual(right.x);
    return { left, split, right };
  };
  const initial = await panes();
  expect(initial.left.width).toBeGreaterThanOrEqual(850);
  expect(initial.right.width).toBeGreaterThanOrEqual(280);
  await board(host, 'color-4').click();
  // Draw inside the part of the board visible on both screens.
  await draw(host, 'mouse', 100);
  await expectInk(guest, [244, 63, 94]);
  const { x, y, width, height } = initial.split;
  await host.mouse.move(x + width / 2, y + height / 2);
  await host.mouse.down();
  await host.mouse.move(x + width / 2 - 120, y + height / 2, { steps: 12 });
  await host.mouse.up();
  const resized = await panes();
  expect(resized.right.width).toBeGreaterThanOrEqual(430);
  expect(resized.left.width).toBeLessThan(initial.left.width);
  await expectInk(host, [244, 63, 94]);
  await divider.dblclick();
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeCloseTo(336, 0);
  await expectInk(host, [244, 63, 94]);

  const drawer = board(guest, 'chat-sidebar');
  await expect(drawer).toBeHidden();
  expect((await board(guest, 'canvas').boundingBox())!.width).toBeGreaterThan(350);
  await board(guest, 'chat-toggle-btn').tap();
  await expect(drawer).toBeVisible();
  expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await board(host, 'chat-input').fill('Lan xem sơ đồ nhé');
  await board(host, 'chat-send-btn').click();
  await expect(drawer.getByText('Lan xem sơ đồ nhé')).toBeVisible();
  await host.screenshot({ path: 'test-results/m10-split.png' });
  await board(host, 'chat-toggle-btn').click();
  await expect(sidebar).toBeHidden();
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(1250);
  await board(guest, 'chat-input').fill('Đã xem sơ đồ');
  await board(guest, 'chat-send-btn').tap();
  await expect(board(host, 'chat-unread-badge')).toHaveText('1');
  const toast = board(host, 'chat-preview-toast');
  await expect(toast).toContainText('Đã xem sơ đồ');
  await toast.click();
  await expect(sidebar).toBeVisible();
  await expect(board(host, 'chat-unread-badge')).toHaveCount(0);
  await sidebar.getByTestId('shared-file-pin-whiteboard-btn').click();
  await expect(card(host, name)).toBeVisible();
  await board(host, 'voice-join-btn').click();
  const mic = board(host, 'voice-mute-btn');
  await expect(mic).toBeVisible();
  const active = await mic.getAttribute('aria-pressed');
  await mic.click();
  await expect(mic).toHaveAttribute('aria-pressed', String(active !== 'true'));
  await board(host, 'voice-leave-btn').click();
  await expect(board(host, 'voice-join-btn')).toBeVisible();
  await guest.close();
  expect(errors).toEqual([]);
});

test('Socket.IO shares files, ink and answered questions without stopping playback', async ({ browser, page: host }) => {
  const guest = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  const errors = await watch([host, guest]);
  await host.goto(statefulBaseUrl);
  await expect(host.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
  await host.getByTestId('nickname-input').fill('Minh');
  await host.getByTestId('create-room-btn').click();
  const room = (await host.getByTestId('active-room-id').innerText()).trim();
  await host.getByTestId('music-url-input').fill(statefulBaseUrl + '/demo-tracks/dem-mua-sai-gon.wav');
  await host.getByTestId('play-now-btn').click();
  await playing(host);
  await join(guest, statefulBaseUrl + '/' + room, 'Lan');
  await playing(guest);
  if (await guest.getByTestId('mobile-tab-comms').isVisible()) await guest.getByTestId('mobile-tab-comms').click();

  const files = [
    { name: 'ke-hoach-hop-nhom.md', mimeType: 'text/markdown', buffer: Buffer.from('# Kế hoạch họp') },
    { name: 'so-do-kien-truc.png', mimeType: 'image/png', buffer: await host.getByTestId('now-playing-title').screenshot() },
  ];
  for (const file of files) {
    await host.getByTestId('chat-file-input').setInputFiles(file);
    const item = guest.getByTestId('shared-file-card').filter({ hasText: file.name });
    await expect(item).toBeVisible();
    const href = await item.getByTestId('shared-file-download-btn').getAttribute('href');
    const res = await guest.request.get(new URL(href!, guest.url()).href);
    expect(res.status()).toBe(200);
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expect((await res.body()).equals(file.buffer)).toBe(true);
  }
  await expect.poll(() => guest.getByTestId('shared-file-image-preview')
    .evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const vault = guest.getByTestId('open-team-files-btn');
  await expect(vault).toContainText('2');
  await vault.click();
  await expect(guest.getByTestId('team-files-vault-modal').getByTestId('shared-file-card')).toHaveCount(2);
  await guest.keyboard.press('Escape');

  await host.getByTestId('open-whiteboard-header-btn').click();
  await board(host, 'share-room-btn').click();
  const modal = board(guest, 'modal');
  await expect(modal).toBeVisible();
  await expect(modal).toHaveAttribute('role', 'dialog');
  await expect(modal).toHaveAttribute('aria-modal', 'true');
  await Promise.all([playing(host), playing(guest)]);
  await board(guest, 'close-btn').click();
  await board(guest, 'live-shared-banner').click();
  await expect(modal).toBeVisible();
  await draw(host);
  await count(guest, 1);
  await board(guest, 'pen-only-toggle').click();
  await expect(board(guest, 'pen-only-toggle')).toHaveAttribute('aria-pressed', 'true');
  await draw(guest, 'touch');
  await count(guest, 1);
  // Pen-only mode still allows touch panning. Align the two views before drawing.
  await board(guest, 'zoom-reset').click();
  await board(guest, 'color-4').click();
  await draw(guest, 'pen');
  await count(host, 2);
  await expectInk(host, [244, 63, 94]);
  await post(guest, 'question');
  await post(guest, 'idea');
  await count(host, 4);
  await card(guest, question).getByTestId('whiteboard-sticky-vote-btn').click();
  const q = card(host, question);
  const vote = q.getByTestId('whiteboard-sticky-vote-btn');
  await expect(vote).toHaveText('👍 1');
  await vote.click();
  await expect(vote).toHaveText('👍 2');
  await q.getByTestId('whiteboard-sticky-answer-input').fill(answer);
  await q.getByTestId('whiteboard-sticky-answer-save').click();
  await expect(card(guest, question)).toContainText('Đã giải đáp');
  await expect(card(guest, question)).toContainText(answer);
  await expect(card(host, idea)).toBeVisible();
  await host.screenshot({ path: path.join(process.env.VERIFY_UI_OUTPUT_DIR ?? 'test-results', 'm9-whiteboard.png') });
  await board(host, 'push-to-minutes-btn').click();
  await board(host, 'close-btn').click();
  await host.getByTestId('meeting-open-modal-btn').click();
  await host.getByTestId('meeting-tab-transcript').click();
  for (const text of [question, idea, answer]) await expect(host.getByTestId('transcript-entry-item')).toContainText(text);
  await host.getByTestId('meeting-modal-close-btn').click();
  await host.getByTestId('open-whiteboard-header-btn').click();
  await board(host, 'lock-toggle').click();
  await expect(board(guest, 'locked-banner')).toBeVisible();
  await expect(board(guest, 'tool-eraser')).toBeDisabled();
  await card(guest, idea).getByTestId('whiteboard-sticky-vote-btn').click();
  await expect(card(host, idea)).toContainText('👍 1');
  const pending = host.waitForEvent('download');
  await board(host, 'export-png-btn').click();
  const png = await pending;
  expect(png.suggestedFilename()).toMatch(/\.png$/);
  const bytes = fs.readFileSync(await png.path());
  expect(bytes.length).toBeGreaterThan(1024);
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  await Promise.all([playing(host), playing(guest)]);
  await board(host, 'close-btn').click();
  for (const width of [375, 390, 430, 768, 1280, 1536]) {
    await host.setViewportSize({ width, height: 800 });
    const launch = host.getByTestId('open-whiteboard-header-btn');
    if (width < 640) await host.getByTestId('header-menu-btn').click();
    await expect(launch).toHaveAccessibleName('Bảng trắng');
    await expect(launch).toHaveAttribute('title', 'Bảng trắng');
    await expect(launch.getByText('Bảng trắng')).toBeVisible({ visible: width < 640 || width >= 1536 });
    if (width >= 640) await expect(launch).toHaveCSS('height', '36px');
    await launch.click();
    await expect(board(host, 'modal')).toBeVisible();
    await board(host, 'close-btn').click();
  }
  await guest.close();
  expect(errors).toEqual([]);
});

// Look for the selected tool colour on the actual rendered page, independent of grid lines.
async function chooseInk(page: Page, hex: string, rgb: number[]) {
  const picker = board(page, 'color-picker-btn');
  const popover = board(page, 'color-popover');
  await expect(picker).toBeInViewport({ ratio: 1 });
  await checkBottomBar(page);
  await picker.click();
  await expect(popover).toBeInViewport({ ratio: 1 });
  const box = (await popover.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const input = board(page, 'custom-hex-input');
  await input.fill(hex);
  await input.press('Enter');
  for (const id of ['pen-color-indicator', 'active-color-preview']) {
    await expect(board(page, id)).toHaveCSS('background-color', 'rgb(' + rgb.join(', ') + ')');
  }
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nnc_wb_recent_colors')!)[0])).toBe(hex);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(board(page, 'modal')).toBeVisible();
  await picker.click();
  const recent = board(page, 'recent-color-0');
  await expect(recent).toBeVisible();
  await expect(recent).toHaveAccessibleName(hex);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
}

async function scribble(page: Page, first: number, end: number) {
  const canvas = board(page, 'canvas');
  const box = (await canvas.boundingBox())!;
  for (let slot = first; slot < end; slot++) {
    const x = box.x + box.width * (slot % 6 + 0.5) / 6;
    const y = box.y + box.height * (Math.floor(slot / 6) + 0.5) / 3;
    const radius = Math.min(box.width / 14, box.height / 7);
    // Native down/up establish Chromium pointer capture. Batch moves by frame
    // so both pages stream intermediate ink without thousands of CDP trips.
    await page.mouse.move(x + radius, y);
    await page.mouse.down();
    await canvas.evaluate(async (el, { x, y, radius, slot }) => {
      for (let i = 1; i <= 400; i++) {
        const angle = i * Math.PI * 12 / 400;
        const r = radius * (1 - 0.6 * i / 400);
        el.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: 1,
          clientX: x + r * Math.cos(angle),
          clientY: y + r * Math.sin(angle) * (slot % 2 ? -1 : 1),
        }));
        if (i % 40 === 0) await new Promise(requestAnimationFrame);
      }
    }, { x, y, radius, slot });
    await page.mouse.up();
  }
}

const canvasImage = (page: Page) =>
  board(page, 'canvas').evaluate((el: HTMLCanvasElement) => el.toDataURL());

for (const transport of ['Socket.IO', 'Vercel P2P']) {
  test(transport + ' synchronizes 18 concurrent loop strokes above 120 KiB', async ({ browser, page: host }, info) => {
    const guest = await browser.newPage({ viewport: host.viewportSize() });
    const p2p = transport === 'Vercel P2P';
    const errors = await watch([host, guest], p2p);
    // Observe the guest's decoded Socket.IO event or reassembled DataChannel
    // message. Measure just the board, excluding envelope and chunk overhead.
    await guest.addInitScript(() => {
      const parse = JSON.parse;
      JSON.parse = (text, reviver) => {
        const value = parse(text, reviver);
        const state = value?.event === 'whiteboard:updated' ? value.payload
          : value?.[0] === 'whiteboard:updated' ? value[1] : undefined;
        const strokes = state?.pages?.[0]?.elements;
        if (state?.isShared && strokes?.length === 18 &&
            strokes.every((s: { points?: unknown[] }) => (s.points?.length ?? 0) >= 250)) {
          document.documentElement.dataset.boardBytes =
            String(new TextEncoder().encode(JSON.stringify(state)).length);
        }
        return value;
      };
    });
    const base = p2p ? serverlessBaseUrl : statefulBaseUrl;
    const created = await host.request.post(base + '/api/rooms', { data: { nickname: 'Minh' } });
    expect(created.status()).toBe(201);
    const url = base + '/' + (await created.json()).roomId + (p2p ? '?transport=p2p-local' : '');
    await join(host, url, 'Minh');
    await join(guest, url, 'Lan');
    await expect(host.getByTestId('online-count')).toHaveText('2');
    await host.getByTestId('open-whiteboard-header-btn').click();
    await expect(board(host, 'canvas')).toBeVisible();
    const blank = await canvasImage(host);
    await scribble(host, 0, 10);
    await expect(board(guest, 'canvas')).toBeHidden();
    await board(host, 'share-room-btn').click();
    await expect(board(guest, 'canvas')).toBeVisible();
    await Promise.all([scribble(host, 10, 14), scribble(guest, 14, 18)]);
    for (const page of [host, guest]) {
      await expect(board(page, 'share-room-btn')).toHaveText('🟢 Đang chia sẻ · Dừng');
      await expect(page.getByTestId('open-whiteboard-comms-btn')).toHaveText(/· 18$/);
    }
    const bytes = () => guest.evaluate(() => Number(document.documentElement.dataset.boardBytes));
    await expect.poll(bytes).toBeGreaterThan(120 * 1024);
    console.log(transport, 'shared board bytes:', await bytes());
    await expect.poll(async () => {
      const [minh, lan] = await Promise.all([canvasImage(host), canvasImage(guest)]);
      return minh !== blank && minh === lan;
    }).toBe(true);
    for (const [name, page] of [['Minh', host], ['Lan', guest]] as const) {
      await page.screenshot({ path: info.outputPath(name + '.png') });
    }
    expect(errors).toEqual([]);
    await guest.close();
  });

  test(transport + ' shares custom mouse, touch and pen colors across desktop and mobile', async ({ browser, page: host }) => {
    const guest = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true });
    const p2p = transport === 'Vercel P2P';
    const errors = await watch([host, guest], p2p);
    const base = p2p ? serverlessBaseUrl : statefulBaseUrl;
    const created = await host.request.post(base + '/api/rooms', { data: { nickname: 'Minh' } });
    expect(created.status()).toBe(201);
    const url = base + '/' + (await created.json()).roomId + (p2p ? '?transport=p2p-local' : '');
    await join(host, url, 'Minh');
    await join(guest, url, 'Lan');
    await expect(host.getByTestId('online-count')).toHaveText('2');
    await host.getByTestId('open-whiteboard-header-btn').click();
    await board(host, 'share-room-btn').click();
    await chooseInk(host, '#ff00aa', [255, 0, 170]);
    // Both views start at 100% zoom. Keep the stroke inside the phone's canvas.
    await draw(host, 'mouse', 100);
    await expectInk(guest, [255, 0, 170]);
    await chooseInk(guest, '#00e5ff', [0, 229, 255]);
    await draw(guest, 'touch', 70);
    await expectInk(host, [0, 229, 255]);
    await chooseInk(guest, '#ff8800', [255, 136, 0]);
    await draw(guest, 'pen', 150);
    await expectInk(host, [255, 136, 0]);
    await board(host, 'color-picker-btn').click();
    await expect(board(host, 'color-popover')).toBeVisible();
    await host.screenshot({ path: path.join(process.env.VERIFY_UI_OUTPUT_DIR ?? 'test-results',
      p2p ? 'm12-picker-p2p.png' : 'm12-picker-socket.png') });
    await guest.close();
    expect(errors).toEqual([]);
  });
}

async function expectInk(p: Page, rgb: number[]) {
  await expect.poll(() => board(p, 'canvas').evaluate((canvas: HTMLCanvasElement, color) => {
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let matches = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === color[0] && pixels[i + 1] === color[1] && pixels[i + 2] === color[2]) matches++;
    }
    return matches;
  }, rgb)).toBeGreaterThan(20);
}

test('Vercel P2P replays both pages and a chunked team PDF to a late peer', async ({ browser, page: host }) => {
  const guest = await browser.newPage();
  const late = await browser.newPage();
  const errors = await watch([host, guest, late], true);
  const created = await host.request.post(serverlessBaseUrl + '/api/rooms', { data: { nickname: 'Minh' } });
  expect(created.status()).toBe(201);
  const url = serverlessBaseUrl + '/' + (await created.json()).roomId + '?transport=p2p-local';
  await join(host, url, 'Minh');
  await join(guest, url, 'Hùng');
  await expect(host.getByTestId('online-count')).toHaveText('2');
  await host.getByTestId('open-whiteboard-header-btn').click();
  await board(host, 'tool-arrow').click();
  await board(host, 'color-4').click();
  await draw(host);
  await post(host, 'idea');
  await board(host, 'add-page-btn').click();
  await expect(board(host, 'page-tab-1')).toHaveAttribute('aria-pressed', 'true');
  await board(host, 'tool-pen').click();
  await board(host, 'color-2').click();
  await draw(host);
  await count(host, 3);
  await board(host, 'close-btn').click();

  const name = 'tai-lieu-thiet-ke.pdf';
  const buffer = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(80 * 1024, '0123456789abc'), Buffer.from('\n%%EOF')]);
  await host.getByTestId('chat-file-input').setInputFiles({ name, mimeType: 'application/pdf', buffer });

  for (const peer of [guest, late]) {
    if (peer === late) await join(late, url, 'Mai');
    await count(peer, 3);
    const link = peer.getByTestId('shared-file-card').filter({ hasText: name }).getByTestId('shared-file-download-btn');
    await expect(link).toHaveAttribute('href', /^blob:/);
    const blobUrl = await link.getAttribute('href');
    const pending = peer.waitForEvent('download');
    await link.click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe(name);
    expect(fs.readFileSync(await download.path()).equals(buffer)).toBe(true);
    await peer.getByTestId('open-team-files-btn').click();
    const vault = peer.getByTestId('team-files-vault-modal');
    await expect(vault).toContainText(name);
    await expect(vault.getByTestId('shared-file-download-btn')).toHaveAttribute('href', blobUrl!);
    await peer.keyboard.press('Escape');
    await peer.getByTestId('open-whiteboard-header-btn').click();
    await expect(board(peer, 'page-tab-1')).toHaveAttribute('aria-pressed', 'true');
    await expectInk(peer, [56, 189, 248]);
    await board(peer, 'page-tab-0').click();
    await expect(card(peer, idea)).toBeVisible();
    await expectInk(peer, [244, 63, 94]);
    // The active page is room-wide. Restore page two before Mai joins.
    await board(peer, 'page-tab-1').click();
    await expectInk(peer, [56, 189, 248]);
  }
  await late.close();
  await guest.close();
  expect(errors).toEqual([]);
});
