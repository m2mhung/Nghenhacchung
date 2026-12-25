import { resolve } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import { createVercelStatelessServer, type StatelessVercelServerInstance } from './vercelStatelessServer.js';

let socketServer: AppServerInstance;
let p2pServer: StatelessVercelServerInstance;
const urls = { socket: '', p2p: '' };
const guests: Socket[] = [];

test.beforeAll(async () => {
  const clientDistDir = resolve('dist/client');
  socketServer = createAppServer({
    clientDistDir,
    uploadsDir: resolve('test-results/living-server/uploads'),
    demoTracksDir: resolve('test-results/living-server/demo-tracks'),
  });
  p2pServer = createVercelStatelessServer({ clientDistDir });
  urls.socket = (await socketServer.start(0, '127.0.0.1')).url;
  urls.p2p = (await p2pServer.start(0, '127.0.0.1')).url;
});
test.afterEach(() => {
  for (const guest of guests.splice(0)) guest.disconnect();
});
test.afterAll(async () => {
  await socketServer?.close();
  await p2pServer?.close();
});

async function enter(page: Page, url: string, nickname: string): Promise<string> {
  await page.goto(url);
  await page.getByTestId('nickname-input').fill(nickname);
  await page.getByTestId('quick-layout-living').click();
  await page.locator('[data-testid="join-room-submit"], [data-testid="create-room-btn"]').first().click();
  await expect(page.getByTestId('living-room')).toBeVisible();
  return (await page.getByTestId('active-room-id').textContent())!.trim();
}

async function newPage(browser: Browser, viewport = { width: 1280, height: 800 }): Promise<Page> {
  return (await browser.newContext({ viewport, permissions: ['microphone'] })).newPage();
}

/** People without a browser, to fill the room. */
async function fill(roomId: string, count: number): Promise<Socket[]> {
  const added: Socket[] = [];
  for (let i = 0; i < count; i += 1) {
    const guest = io(urls.socket, { transports: ['websocket'], forceNew: true });
    guests.push(guest);
    added.push(guest);
    await new Promise((done) => guest.emit('room:join', { roomId, userId: `guest-${i}`, nickname: `Khách ${i + 1}` }, done));
  }
  return added;
}

for (const kind of ['socket', 'p2p'] as const) {
  test(`two people talk, choose pictures and change the layout in the middle of a call (${kind})`, async ({ browser }) => {
    const host = await newPage(browser);
    const guest = await newPage(browser);
    const roomId = await enter(host, urls[kind], 'Hùng');
    await enter(guest, `${urls[kind]}/?room=${roomId}`, 'Mai');
    const mai = host.locator('.nnc-lr-person', { hasText: 'Mai' });
    await expect(mai).toBeVisible();

    await guest.locator('.nnc-lr-person', { hasText: 'Bạn' }).click();
    await guest.getByTestId('avatar-icon-fox').click();
    await guest.keyboard.press('Escape');
    await expect(guest.getByTestId('avatar-picker')).toHaveCount(0);
    await expect(mai.locator('[data-avatar="fox"]')).toBeVisible();

    await host.getByTestId('living-mic').click();
    await guest.getByTestId('living-mic').click();
    await expect(host.getByTestId('living-mic')).toHaveText('Mic đang bật');
    // The test microphone beeps once a second.
    await expect(mai).toHaveAttribute('data-speaking', 'true', { timeout: 20_000 });
    await mai.click();
    const voice = host.locator('audio[data-testid^="voice-peer-audio"]');
    const sound = () => voice.evaluate((el: HTMLAudioElement) => ({ volume: Math.round(el.volume * 100), muted: el.muted }));
    await host.getByTestId('living-person-volume').fill('30');
    await expect.poll(sound).toEqual({ volume: 30, muted: false });
    await host.getByTestId('living-person-volume').fill('0');
    await expect.poll(sound).toEqual({ volume: 0, muted: true });
    await host.getByTestId('living-person-volume').fill('60');

    await guest.getByTestId('living-message').fill('Chào cả nhà');
    await guest.getByTestId('living-send').click();
    await expect(host.getByTestId('living-bubble')).toHaveText('Chào cả nhà');

    await voice.evaluate((el) => Object.assign(window, { nncVoice: el }));
    await host.getByTestId('room-utilities-menu-btn').click();
    await host.getByTestId('theme-picker-btn').click();
    await host.getByTestId('room-layout-classic').click();
    await expect(host.getByTestId('living-room')).toHaveCount(0);
    await expect(host.getByTestId('now-playing-card')).toBeVisible();
    await expect(host.getByTestId('chat-message-list')).toContainText('Chào cả nhà');
    await expect(host.locator('[data-in-voice="true"]')).toHaveCount(2);
    expect(await voice.evaluate((el) => el === (window as unknown as { nncVoice: Element }).nncVoice)).toBe(true);
    expect(await sound()).toEqual({ volume: 60, muted: false });

    await guest.getByTestId('leave-room-btn').click();
    await expect(guest.getByTestId('nickname-input')).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.dataset.roomLayout)).toBeUndefined();
    await host.context().close();
    await guest.context().close();
  });
}

test('a photo from the device is made small and loses its hidden details before it is sent', async ({ browser }) => {
  const host = await newPage(browser);
  const guest = await newPage(browser);
  const roomId = await enter(host, urls.socket, 'Hùng');
  await enter(guest, `${urls.socket}/?room=${roomId}`, 'Mai');

  // A big, noisy photo with the kind of note a phone adds.
  const plain = Buffer.from(
    await guest.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 2400;
      canvas.height = 1600;
      const pen = canvas.getContext('2d')!;
      for (let x = 0; x < 2400; x += 8) {
        for (let y = 0; y < 1600; y += 8) {
          pen.fillStyle = `hsl(${(x * 7 + y * 13) % 360} 80% ${20 + ((x * y) % 60)}%)`;
          pen.fillRect(x, y, 8, 8);
        }
      }
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    }),
    'base64'
  );
  const note = Buffer.from('Exif\0\0GPS 10.7769 106.7009');
  const photo = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, note.length + 2]), note, plain.subarray(2)]);

  await guest.locator('.nnc-lr-person', { hasText: 'Bạn' }).click();
  await guest.getByTestId('avatar-file').setInputFiles({ name: 'anh.pdf', mimeType: 'image/jpeg', buffer: Buffer.from('không phải ảnh') });
  await expect(guest.getByTestId('avatar-error')).toContainText('Không mở được ảnh này');
  await guest.getByTestId('avatar-file').setInputFiles({ name: 'anh.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(guest.getByTestId('avatar-error')).toHaveCount(0);

  const seen = host.locator('.nnc-lr-person', { hasText: 'Mai' }).locator('img');
  await expect(seen).toBeVisible();
  const { src, size } = await seen.evaluate((img: HTMLImageElement) => ({ src: img.src, size: [img.naturalWidth, img.naturalHeight] }));
  expect(size).toEqual([160, 160]);
  expect(src.length).toBeLessThanOrEqual(24_000);
  expect(Buffer.from(src.split(',')[1], 'base64').includes('GPS')).toBe(false);
  await host.context().close();
  await guest.context().close();
});

for (const [name, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
  'small phone': { width: 360, height: 640 },
})) {
  test(`a room of 40 fits a ${name}: nobody is lost and no button is covered`, async ({ browser }) => {
    const page = await newPage(browser, viewport);
    const roomId = await enter(page, urls.socket, 'Hùng');
    const others = await fill(roomId, 39);
    await expect(page.getByTestId(viewport.width < 640 ? 'online-count-mobile' : 'online-count')).toHaveText('40');

    const shown = await page.locator('.nnc-lr-person').count();
    const more = page.getByTestId('living-more');
    if (await more.count()) expect(shown + Number((await more.innerText()).slice(1))).toBe(40);

    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    const covered = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.nnc-lr-bar button, .nnc-lr-bar input')].filter((el) => {
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !top || !(el === top || el.contains(top));
      }).map((el) => el.dataset.testid ?? el.outerHTML)
    );
    expect(covered).toEqual([]);

    // Somebody at the back says something: they come to the sofa and their words are shown.
    await new Promise((done) => others[30].emit('chat:send', { text: 'Cho mình xin bài này' }, done));
    await expect(page.getByTestId('living-bubble')).toContainText('Cho mình xin bài này');
    await expect(page.locator('[data-place="sofa"]', { hasText: 'Khách 31' })).toHaveCount(1);

    await page.locator('[data-testid="living-everyone"], [data-testid="living-more"]').first().click();
    await expect(page.getByTestId('living-people-list').getByRole('listitem')).toHaveCount(40);
    await page.getByRole('textbox', { name: 'Tìm tên' }).fill('khach 17');
    await page.getByTestId('living-people-list').getByRole('listitem').getByRole('button').click();
    await expect(page.getByTestId('living-voice-note')).toContainText('Khách 17 chưa vào Voice');

    await page.getByTestId('living-open-music').click();
    await expect(page.getByTestId('music-url-input')).toBeVisible();
    if (viewport.width < 1024) await expect(page.getByTestId('living-room')).toBeHidden();
    await page.getByTestId('living-close-panel').click();
    await expect(page.getByTestId('living-room')).toBeVisible();
    await expect(page.getByTestId('living-open-music')).toBeFocused();
    await page.context().close();
  });
}
