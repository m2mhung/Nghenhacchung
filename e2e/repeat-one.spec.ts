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
    uploadsDir: resolve('test-results/repeat-server/uploads'),
    demoTracksDir: resolve('test-results/repeat-server/demo-tracks'),
  });
  p2pServer = createVercelStatelessServer({ clientDistDir });
  socketUrl = (await socketServer.start(0, '127.0.0.1')).url;
  p2pUrl = (await p2pServer.start(0, '127.0.0.1')).url;
});

test.afterAll(async () => {
  await socketServer?.close();
  await p2pServer?.close();
});

async function join(page: Page, url: string, nickname: string): Promise<void> {
  // Remember every sound the page plays, also those outside the document.
  await page.addInitScript(() => {
    const started: number[] = [];
    Object.assign(window, { nncStarted: started });
    const play = HTMLMediaElement.prototype.play;
    const known = new WeakSet<HTMLMediaElement>();
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!known.has(this)) {
        known.add(this);
        this.addEventListener('playing', () => {
          if (this.src.includes('lofi') && this.currentTime < 1.5) started.push(Date.now());
        });
      }
      return play.call(this);
    };
  });
  await page.goto(url);
  await page.getByTestId('nickname-input').fill(nickname);
  await page.getByTestId('join-room-submit').click();
  await expect(page.getByTestId('active-room-id')).toBeVisible();
}

const SONG_MS = 14_000;
/** When each round began on this page; several "playing" events in a row are one start. */
async function rounds(page: Page): Promise<number[]> {
  const started = await page.evaluate(() => (window as unknown as { nncStarted: number[] }).nncStarted);
  return started.filter((at, i) => i === 0 || at - started[i - 1] > SONG_MS / 2);
}

for (const mode of ['socketio', 'p2p'] as const) {
  test(`plays one song again and again for everybody in ${mode}, until it is switched off`, async ({ page: host, context }, info) => {
    const base = mode === 'p2p' ? p2pUrl : socketUrl;
    const created = await host.request.post(`${base}/api/rooms`, { data: { nickname: 'Minh' } });
    const url = `${base}/${(await created.json()).roomId}${mode === 'p2p' ? '?transport=p2p-local' : ''}`;
    await join(host, url, 'Minh');
    const guest = await context.newPage();
    await join(guest, url, 'Lan');

    for (const [song, button] of [['lofi-chieu-cuoi-tuan', 'play-now-btn'], ['dem-mua-sai-gon', 'add-queue-btn']]) {
      await host.getByTestId('music-url-input').fill(`${base}/demo-tracks/${song}.wav`);
      await host.getByTestId(button).click();
    }
    await expect(host.locator('[data-queue-row]')).toHaveCount(1);
    const title = await host.getByTestId('now-playing-title').textContent();

    // The guest switches it on and the host sees it.
    await guest.getByTestId('repeat-one-btn').click();
    await expect(host.getByTestId('repeat-one-btn')).toHaveAttribute('aria-pressed', 'true');
    for (const page of [host, guest]) {
      await expect.poll(async () => (await rounds(page)).length, { timeout: 45_000 }).toBeGreaterThanOrEqual(3);
      expect(await page.getByTestId('now-playing-title').textContent()).toBe(title);
      await expect(page.locator('[data-queue-row]')).toHaveCount(1);
      const [first, second, third] = await rounds(page);
      const gaps = [second - first - SONG_MS, third - second - SONG_MS];
      info.annotations.push({ type: 'silence between rounds', description: `${gaps.join(', ')} ms` });
      expect(Math.max(...gaps)).toBeLessThan(2000);
    }

    // Switched off, the next song in the queue follows.
    await host.getByTestId('repeat-one-btn').click();
    await expect(guest.getByTestId('repeat-one-btn')).toHaveAttribute('aria-pressed', 'false');
    await expect(host.locator('[data-queue-row]')).toHaveCount(0, { timeout: 30_000 });
    await expect(guest.getByTestId('now-playing-title')).not.toHaveText(title!);
  });
}

test('keeps every player button on screen in both languages', async ({ page }, info) => {
  const created = await page.request.post(`${socketUrl}/api/rooms`, { data: { nickname: 'Minh' } });
  await page.addInitScript(() => { if (!localStorage.getItem('nnc_lang')) localStorage.setItem('nnc_lang', 'vi'); });
  await join(page, `${socketUrl}/${(await created.json()).roomId}`, 'Minh');
  await page.getByTestId('music-url-input').fill('https://youtu.be/jfKfPfyJRdk');
  await page.getByTestId('play-now-btn').click();
  await expect(page.getByTestId('source-badge')).toHaveText('YouTube');
  const problems: string[] = [];
  for (const lang of ['vi', 'en']) {
    await page.evaluate((value) => localStorage.setItem('nnc_lang', value), lang);
    await page.reload();
    if (await page.getByTestId('join-room-submit').isVisible().catch(() => false)) await page.getByTestId('join-room-submit').click();
    await expect(page.getByTestId('repeat-one-btn')).toBeVisible();
    for (const [width, height] of [[320, 640], [375, 812], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1366, 768], [1536, 864], [1920, 1080], [2560, 1333]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      problems.push(...await page.evaluate(([language, w]) => {
        const row = document.querySelector('[data-testid=player-transport-row]')!;
        const card = document.querySelector('[data-testid=now-playing-card]')!.getBoundingClientRect();
        const boxes = ['play-pause-btn', 'skip-next-btn', 'repeat-one-btn'].map((id) => ({ id, el: row.querySelector(`[data-testid=${id}]`)! }))
          .map(({ id, el }) => ({ id, el, box: el.getBoundingClientRect() }));
        const found: string[] = [];
        for (const { id, el, box } of boxes) {
          if (box.left < card.left - 0.5 || box.right > card.right + 0.5) found.push(`${language} ${w}: ${id} leaves the card`);
          if (el.scrollWidth > el.clientWidth + 1) found.push(`${language} ${w}: ${id} text is cut`);
        }
        boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
          if (a.box.left < b.box.right - 0.5 && b.box.left < a.box.right - 0.5 && a.box.top < b.box.bottom - 0.5 && b.box.top < a.box.bottom - 0.5) found.push(`${language} ${w}: ${a.id} covers ${b.id}`);
        }));
        const volume = document.querySelector('[data-testid=music-volume-slider]')!.getBoundingClientRect();
        if (volume.left < card.left || volume.right > card.right || volume.width < 48) found.push(`${language} ${w}: volume bar ${Math.round(volume.width)}px, ${Math.round(volume.right - card.right)}px past the card`);
        return found;
      }, [lang, width] as const));
      if ([375, 1280, 1920].includes(width)) await page.screenshot({ path: info.outputPath(`${lang}-${width}.png`) });
    }
  }
  expect(problems).toEqual([]);
});
