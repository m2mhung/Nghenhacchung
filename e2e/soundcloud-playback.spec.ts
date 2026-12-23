import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import { createVercelStatelessServer, type StatelessVercelServerInstance } from './vercelStatelessServer.js';

const personalizedUrl = 'https://soundcloud.com/discover/sets/personalized-tracks::th-nh-h-ng-837478390:2417701245';
const trackUrl = 'https://soundcloud.com/forss/flickermood';
const setUrl = 'https://soundcloud.com/forss/sets/soulhack';
const runtimeFixture = 'https://soundcloud.com/forss/widget-error-fixture';
let socketServer: AppServerInstance;
let p2pServer: StatelessVercelServerInstance;
let socketUrl: string;
let p2pUrl: string;

const test = base.extend<{ runtimeErrors: void }>({
  runtimeErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => {
      // The live widget attempts to draw a waveform for its hidden iframe.
      if (error.stack?.includes('https://widget.sndcdn.com/') &&
          error.message === "Failed to execute 'createPattern' on 'CanvasRenderingContext2D': The image argument is a canvas element with a width or height of 0.") return;
      // Pausing while the widget downloads (the wait for the shared start) makes it cancel its own request.
      if (error.stack?.includes('https://widget.sndcdn.com/') && error.stack.includes('onCancel') &&
          error.message === 'signal is aborted without reason') return;
      errors.push(error.stack ?? error.message);
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const { url } = message.location();
      const text = message.text();
      // This is Chromium's own diagnostic from the live third-party script.
      if (url.startsWith('https://widget.sndcdn.com/') &&
          text === 'Permissions policy violation: unload is not allowed in this document.') return;
      if (url === `${new URL(page.url()).origin}/api/resolve-playlist` &&
          text === 'Failed to load resource: the server responded with a status of 422 (Unprocessable Entity)') return;
      errors.push(`${url} ${text}`);
    });
    await use();
    expect(errors, 'Unexpected console.error or pageerror').toEqual([]);
  }, { auto: true }],
});

test.beforeAll(async () => {
  const clientDistDir = resolve('dist/client');
  if (!existsSync(resolve(clientDistDir, 'index.html'))) {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { stdio: 'inherit' });
    else execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
  }
  socketServer = createAppServer({
    clientDistDir,
    uploadsDir: resolve('test-results/soundcloud-server/uploads'),
    demoTracksDir: resolve('test-results/soundcloud-server/demo-tracks'),
    linkResolverOptions: {
      fetchFn: async (input, init) => {
        if (new URL(String(input)).searchParams.get('url') === runtimeFixture) {
          return Response.json({ title: 'Widget error fixture by Forss', author_name: 'Forss' });
        }
        return fetch(input, init);
      },
    },
  });
  p2pServer = createVercelStatelessServer({ clientDistDir });
  socketUrl = (await socketServer.start(0, '127.0.0.1')).url;
  p2pUrl = (await p2pServer.start(0, '127.0.0.1')).url;
});

test.afterAll(async () => {
  await socketServer?.close();
  await p2pServer?.close();
});

async function enterRoom(page: Page, mode: 'socketio' | 'p2p'): Promise<void> {
  if (mode === 'p2p') {
    const response = await page.request.post(`${p2pUrl}/api/rooms`, { data: { nickname: 'Minh' } });
    expect(response.status()).toBe(201);
    const { roomId } = await response.json();
    await page.goto(`${p2pUrl}/${roomId}?transport=p2p-local`);
  } else {
    await page.goto(socketUrl);
  }
  await page.getByTestId('nickname-input').fill('Minh');
  await page.getByTestId(mode === 'p2p' ? 'join-room-submit' : 'create-room-btn').click();
  await expect(page.getByTestId('active-room-id')).toBeVisible();
}

async function playLink(page: Page, url: string): Promise<void> {
  await page.getByTestId('music-url-input').fill(url);
  await page.getByTestId('play-now-btn').click();
}

for (const mode of ['socketio', 'p2p'] as const) {
  test(`rejects personalized discovery links in ${mode}`, async ({ page }, info) => {
    await enterRoom(page, mode);
    const rejected = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/resolve-playlist' && response.status() === 422);
    await playLink(page, personalizedUrl);
    await rejected;
    const error = page.getByTestId('add-music-feedback');
    await expect(error).toHaveAttribute('role', 'alert');
    await expect(error).toContainText('danh sách cá nhân hoá');
    await expect(page.getByTestId('player-empty-state')).toBeVisible();
    await expect(page.locator('[data-testid^="queue-item-"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`personalized-${mode}.png`) });
  });
}

for (const mode of ['socketio', 'p2p'] as const) {
  test(`shows immediate widget errors and stops the playback clock in ${mode}`, async ({ page }, info) => {
    await page.route('https://w.soundcloud.com/player/**', async (route) => route.fulfill({ body: '' }));
    await page.addInitScript(() => {
      window.SC = {
        Widget: Object.assign(() => ({
          bind: (event: string, callback: () => void) => {
            if (event === 'error') queueMicrotask(callback);
          },
          unbind() {},
          load() {},
          play() {},
          pause() {},
          seekTo() {},
          setVolume() {},
          getPosition() {},
          getDuration() {},
          isPaused() {},
        }), { Events: {
          READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
          FINISH: 'finish', PLAY_PROGRESS: 'progress', ERROR: 'error',
        } }),
      };
    });
    if (mode === 'p2p') {
      await page.route('**/api/resolve-link', (route) => {
        if (route.request().postDataJSON()?.url !== runtimeFixture) return route.continue();
        return route.fulfill({ json: { ok: true, track: {
          sourceType: 'soundcloud', url: runtimeFixture, title: 'Widget error fixture', artist: 'Forss',
        } } });
      });
    }
    await enterRoom(page, mode);
    await playLink(page, runtimeFixture);
    const card = page.getByTestId('now-playing-card');
    const banner = card.getByTestId('player-error-banner');
    await expect(banner).toHaveAttribute('role', 'alert');
    await expect(page.getByTestId('add-music-feedback')).toHaveAttribute('role', 'status');
    await expect(card.getByTestId('play-pause-btn')).toHaveText('Thử phát lại');
    await expect(card.getByTestId('playback-time')).toHaveText('00:00 / 00:00');
    const end = Date.now() + 3500;
    do {
      await expect(card.getByTestId('playback-time')).toHaveText('00:00 / 00:00', { timeout: 250 });
      await page.waitForTimeout(125);
    } while (Date.now() < end);
    await page.screenshot({ path: info.outputPath(`runtime-error-${mode}.png`) });
  });
}

for (const sample of [
  { url: trackUrl, title: 'Flickermood', duration: /03:3[34]/, label: 'track' },
  { url: setUrl, title: 'City Ports', duration: /02:22/, label: 'set' },
]) {
  test(`plays the live SoundCloud ${sample.label}`, async ({ page }, info) => {
    await page.addInitScript(() => {
      let widgetProgressMs = 0;
      document.addEventListener('DOMContentLoaded', () => {
        window.addEventListener('message', (event) => {
          if (event.origin !== 'https://w.soundcloud.com' || typeof event.data !== 'string') return;
          const iframe = document.querySelector<HTMLIFrameElement>('[data-testid="soundcloud-player-iframe"]');
          if (!iframe || event.source !== iframe.contentWindow) return;
          try {
            const payload = JSON.parse(event.data);
            if (payload.method === window.SC?.Widget.Events.PLAY_PROGRESS &&
                typeof payload.value?.currentPosition === 'number') {
              widgetProgressMs = Math.max(widgetProgressMs, payload.value.currentPosition);
              iframe.dataset.observedProgressMs = String(widgetProgressMs);
            }
          } catch {
            // The widget also sends messages that are unrelated to playback.
          }
        });
      });
    });
    await enterRoom(page, 'socketio');
    await playLink(page, sample.url);
    const card = page.getByTestId('now-playing-card');
    await expect(card).toContainText(sample.title, { timeout: 30_000 });
    await expect(card).toContainText('Forss');
    const clock = card.getByTestId('playback-time');
    await expect(clock).toHaveText(sample.duration, { timeout: 20_000 });
    await expect.poll(async () => {
      const [minutes, seconds] = (await clock.innerText()).split(' / ')[0].split(':').map(Number);
      return minutes * 60 + seconds;
    }, { timeout: 20_000 }).toBeGreaterThan(1);
    await expect(card.getByTestId('player-error-banner')).toHaveCount(0);
    if (sample.label === 'set') {
      await expect(page.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]').nth(1))
        .toBeVisible({ timeout: 30_000 });
    }
    const iframe = page.getByTestId('soundcloud-player-iframe');
    await expect.poll(async () => Number(await iframe.getAttribute('data-observed-progress-ms')), {
      timeout: 15_000,
    }).toBeGreaterThan(1000);
    await page.screenshot({ path: info.outputPath(`live-${sample.label}.png`) });
  });
}
