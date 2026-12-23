import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { devices, expect, test as base, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import { createVercelStatelessServer, type StatelessVercelServerInstance } from './vercelStatelessServer.js';
import { wireStatelessWebRtcSignalRelay } from './signalRelay.js';

const appVersion = (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }).version;
const demo = '/demo-tracks/dem-mua-sai-gon.wav';
const nextDemo = '/demo-tracks/lofi-chieu-cuoi-tuan.wav';
const soundCloud = 'https://soundcloud.com/forss/flickermood';
const youtube = 'https://www.youtube.com/watch?v=jfKfPfyJRdk';
let socketUrl = process.env.VERIFY_UI_BASE_URL;
let p2pUrl = process.env.VERIFY_UI_SERVERLESS_URL;
let socketServer: AppServerInstance | undefined;
let p2pServer: StatelessVercelServerInstance | undefined;

const test = base.extend<{ watchErrors: (context: BrowserContext) => void }>({
  watchErrors: async ({}, use) => {
    const errors: string[] = [];
    await use((context) => {
      context.on('weberror', (event) => errors.push(event.error().message));
      context.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const url = msg.location().url;
        // Chromium reports the deliberate HTTP 502 fixture as a resource error.
        if (url.includes('/api/soundcloud-audio?') && url.includes('widget-error-fixture') &&
            msg.text() === 'Failed to load resource: the server responded with a status of 502 (Bad Gateway)') return;
        errors.push(`${url} ${msg.text()}`);
      });
    });
    expect(errors, 'Unexpected console.error or pageerror').toEqual([]);
  },
});

test.beforeAll(async () => {
  const clientDistDir = resolve('dist/client');
  if (!existsSync(resolve(clientDistDir, `.${demo}`))) {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { stdio: 'inherit' });
    else execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
  }
  if (!socketUrl) {
    socketServer = createAppServer({
      clientDistDir,
      uploadsDir: resolve('test-results/background-server/uploads'),
      demoTracksDir: resolve('test-results/background-server/demo-tracks'),
    });
    socketUrl = (await socketServer.start(0, '127.0.0.1')).url;
  }
  if (!p2pUrl) {
    p2pServer = createVercelStatelessServer({ clientDistDir });
    p2pUrl = (await p2pServer.start(0, '127.0.0.1')).url;
  }
});

test.afterAll(async () => {
  await Promise.all([socketServer?.close(), p2pServer?.close()]);
});

async function enterRoom(page: Page, p2p = false, room?: string): Promise<string> {
  const url = new URL('/', p2p ? p2pUrl! : socketUrl!);
  if (p2p) {
    if (!room) {
      const response = await page.request.post(new URL('/api/rooms', url).href, { data: { nickname: 'Minh' } });
      expect(response.status()).toBe(201);
      url.pathname = `/${(await response.json()).roomId}`;
    } else {
      url.pathname = `/${room}`;
    }
    url.searchParams.set('transport', 'p2p-local');
  } else if (room) {
    url.searchParams.set('room', room);
  }
  await page.goto(url.href);
  await page.getByTestId('nickname-input').fill(room ? 'Lan' : 'Minh');
  await page.getByTestId(room || p2p ? 'join-room-submit' : 'create-room-btn').click();
  const activeRoom = page.getByTestId('active-room-id');
  await expect(activeRoom).toBeVisible();
  return (await activeRoom.innerText()).trim();
}

async function addTrack(page: Page, url: string, queue = false): Promise<void> {
  await page.getByTestId('music-url-input').fill(new URL(url, page.url()).href);
  await page.getByTestId(queue ? 'add-queue-btn' : 'play-now-btn').click();
}

const nativeAudio = (page: Page) => page.getByTestId('html5-audio-element');
const status = (page: Page) => page.getByTestId('bg-playback-status');
const position = (audio: Locator) => audio.evaluate((el: HTMLAudioElement) => el.currentTime);

async function expectPlaying(audio: Locator): Promise<void> {
  await expect(audio).toHaveJSProperty('paused', false);
  const start = await position(audio);
  await expect.poll(() => position(audio)).toBeGreaterThan(start + 0.15);
}

async function visibility(page: Page, state: 'visible' | 'hidden'): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    Object.defineProperty(document, 'hidden', { configurable: true, value: value === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

for (const p2p of [false, true]) {
  test(`hidden playback, seek-free wake and watchdog advance (${p2p ? 'stateless P2P' : 'Socket.IO'})`, async ({
    page: host, context, browser, watchErrors,
  }, info) => {
    watchErrors(context);
    const guestContext = await browser.newContext();
    watchErrors(guestContext);
    try {
      const guest = await guestContext.newPage();
      if (p2p) await wireStatelessWebRtcSignalRelay([context, guestContext], () => [host, guest]);
      const room = await enterRoom(host, p2p);
      await enterRoom(guest, p2p, room);
      await expect(host.getByTestId('online-count')).toHaveText('2');
      await addTrack(host, demo);
      await addTrack(host, nextDemo, true);
      await expect(host.getByTestId('track-queue-list')).toContainText('Lofi Chiều Cuối Tuần');

      for (const page of [host, guest]) {
        await expectPlaying(nativeAudio(page));
        await nativeAudio(page).evaluate((audio: HTMLAudioElement) => {
          audio.dataset.seeks = '0';
          audio.dataset.ends = '0';
          audio.addEventListener('seeking', () => {
            audio.dataset.seeks = String(Number(audio.dataset.seeks) + 1);
          });
          // Block both clients' playback:ended emission at the adapter input.
          audio.addEventListener('ended', (event) => {
            audio.dataset.ends = String(Number(audio.dataset.ends) + 1);
            event.stopImmediatePropagation();
          }, { capture: true });
        });
        await visibility(page, 'hidden');
        await expect(status(page)).toHaveAttribute('data-layer', 'audio');
        await expect(status(page)).toHaveText('🎧 Chạy nền');
        await expectPlaying(nativeAudio(page));
      }
      const drift = async () => {
        const [hostTime, guestTime] = await Promise.all([position(nativeAudio(host)), position(nativeAudio(guest))]);
        return Math.abs(hostTime - guestTime);
      };
      await expect.poll(drift).toBeLessThan(0.35);
      const seeks = await nativeAudio(guest).getAttribute('data-seeks');
      await visibility(guest, 'visible');
      await expectPlaying(nativeAudio(guest));
      await expect(nativeAudio(guest)).toHaveAttribute('data-seeks', seeks!);
      await visibility(guest, 'hidden');

      for (const page of [host, guest]) {
        await expect(page.getByTestId('now-playing-title')).toHaveText('Lofi Chiều Cuối Tuần', { timeout: 20_000 });
        await expectPlaying(nativeAudio(page));
        // This marker proves the original node saw the native end and survived the track change.
        await expect(nativeAudio(page)).toHaveAttribute('data-ends', '1');
      }
      await guest.screenshot({ path: info.outputPath('background-audio.png') });
    } finally {
      await guestContext.close();
    }
  });
}

async function deliverWav(route: Route): Promise<void> {
  const body = readFileSync(resolve('dist/client', `.${demo}`));
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
  const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes' };
  if (!range) return route.fulfill({ headers, body });
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  await route.fulfill({
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}` },
    body: body.subarray(start, end + 1),
  });
}

async function mockProviderMetadata(page: Page): Promise<void> {
  await page.route('**/api/resolve-link', async (route) => {
    const { url } = route.request().postDataJSON();
    const sourceType = url.includes('soundcloud.com') ? 'soundcloud' : 'youtube';
    await route.fulfill({ json: { ok: true, track: {
      url, sourceType, title: url.includes('widget-error-fixture') ? 'Widget fallback fixture' : 'Background playback fixture', durationSec: 15,
      ...(sourceType === 'youtube' && { externalId: 'jfKfPfyJRdk' }),
    } } });
  });
}

async function mockSoundCloudWidget(page: Page): Promise<void> {
  await page.route('https://w.soundcloud.com/player/**', (route) => route.fulfill({ body: '<!doctype html>' }));
  await page.addInitScript(() => {
    window.SC = {
      Widget: Object.assign(() => {
        const listeners = new Map<string, () => void>();
        let positionMs = 0;
        let playingSince = 0;
        const position = () => positionMs + (playingSince ? performance.now() - playingSince : 0);
        return {
          bind(event: string, callback: () => void) {
            listeners.set(event, callback);
            if (event === 'ready') queueMicrotask(callback);
          },
          unbind(event: string) { listeners.delete(event); },
          load() {},
          play() {
            if (!playingSince) playingSince = performance.now();
            listeners.get('play')?.();
          },
          pause() { positionMs = position(); playingSince = 0; },
          seekTo(ms: number) { positionMs = ms; if (playingSince) playingSince = performance.now(); },
          setVolume() {},
          getPosition(callback: (ms: number) => void) { callback(position()); },
          getDuration(callback: (ms: number) => void) { callback(15_000); },
          isPaused(callback: (paused: boolean) => void) { callback(!playingSince); },
        };
      }, { Events: {
        READY: 'ready', PLAY: 'play', PAUSE: 'pause', SEEK: 'seek',
        FINISH: 'finish', PLAY_PROGRESS: 'progress', ERROR: 'error',
      } }),
    };
  });
}

test.describe('mobile provider layers', () => {
  const { defaultBrowserType: _browserType, ...mobile } = devices['iPhone 13'];
  test.use(mobile);

  test('YouTube and SoundCloud play direct audio while hidden', async ({ page, context, watchErrors }) => {
    watchErrors(context);
    await mockProviderMetadata(page);
    await mockSoundCloudWidget(page);
    await page.route('https://www.youtube.com/iframe_api*', (route) => route.fulfill({ body: '' }));
    await page.route('https://i.ytimg.com/**', (route) => route.fulfill({ body: '' }));
    await page.route('**/api/youtube-audio?*', deliverWav);
    await page.route('**/api/soundcloud-audio?*', deliverWav);
    await enterRoom(page, true);
    const direct = page.getByTestId('youtube-direct-audio');
    for (const url of [youtube, soundCloud]) {
      await addTrack(page, url);
      await expect(status(page)).toHaveAttribute('data-layer', 'audio');
      await expect(direct).toHaveAttribute('src', url === youtube ? /youtube-audio/ : /soundcloud-audio/);
      await visibility(page, 'hidden');
      await expectPlaying(direct);
      await visibility(page, 'visible');
    }
  });

  test('SoundCloud 502 uses the iframe and keeps playing', async ({ page, context, watchErrors }, info) => {
    watchErrors(context);
    await mockProviderMetadata(page);
    await mockSoundCloudWidget(page);
    await page.route('**/api/soundcloud-audio?*', (route) =>
      route.fulfill({ status: 502, json: { ok: false, fallback: 'iframe' } }));
    await enterRoom(page, true);
    const fallbackResponse = page.waitForResponse((response) =>
      response.url().includes('/api/soundcloud-audio?') && response.status() === 502);
    await addTrack(page, 'https://soundcloud.com/forss/widget-error-fixture');
    await fallbackResponse;
    await expect(status(page)).toHaveAttribute('data-layer', 'iframe');
    await expect(status(page)).toHaveText('🎬 Khung nhúng');
    await expect(page.getByTestId('soundcloud-player-iframe')).toBeAttached();
    await expect(page.getByTestId('player-error-banner')).toHaveCount(0);
    await expect(page.getByTestId('playback-time')).toHaveText(/00:0[1-9] \/ 00:15/);
    await page.screenshot({ path: info.outputPath('soundcloud-iframe-fallback.png') });
  });
});

test('desktop SoundCloud toggle moves from iframe to audio at the live position', async ({ page, context, watchErrors }) => {
  watchErrors(context);
  await mockProviderMetadata(page);
  await mockSoundCloudWidget(page);
  await page.route('**/api/soundcloud-audio?*', deliverWav);
  await enterRoom(page, true);
  await addTrack(page, soundCloud);
  await expect(status(page)).toHaveAttribute('data-layer', 'iframe');
  await expect(page.getByTestId('playback-time')).toHaveText('00:02 / 00:15');
  await status(page).click();
  await expect(status(page)).toHaveAttribute('data-layer', 'audio');
  const direct = page.getByTestId('youtube-direct-audio');
  await expectPlaying(direct);
  const resumed = await position(direct);
  expect(resumed).toBeGreaterThan(1.65);
  expect(resumed).toBeLessThan(4);
});

test('MediaSession Play catches a locked-room member up after a local interruption', async ({
  page: host, context, browser, watchErrors,
}) => {
  watchErrors(context);
  const guestContext = await browser.newContext();
  watchErrors(guestContext);
  try {
    const guest = await guestContext.newPage();
    await guest.addInitScript(() => {
      const session = navigator.mediaSession;
      const register = session.setActionHandler.bind(session);
      session.setActionHandler = (action, handler) => {
        register(action, handler);
        if (action === 'play') Object.assign(session, { testPlay: handler });
      };
    });
    await enterRoom(guest, false, await enterRoom(host));
    expect(await host.evaluate(() => window.__nncSetRoomControlMode?.('host-dj-only'))).toMatchObject({ ok: true });
    await expect(guest.getByTestId('locked-room-notice')).toBeVisible();
    await addTrack(host, demo);
    const guestAudio = nativeAudio(guest);
    await expectPlaying(guestAudio);
    await visibility(guest, 'hidden');
    const stoppedAt = await guestAudio.evaluate((audio: HTMLAudioElement) => {
      // Keep the simulated OS interruption active through watchdog play attempts.
      // A one-off pause now recovers before the MediaSession action.
      audio.play = async () => { throw new DOMException('Audio session interrupted', 'AbortError'); };
      audio.pause();
      return audio.currentTime;
    });
    await expect.poll(() => position(nativeAudio(host))).toBeGreaterThan(stoppedAt + 1);
    await expect(guestAudio).toHaveJSProperty('paused', true);
    await guestAudio.evaluate((audio: HTMLAudioElement) => {
      Reflect.deleteProperty(audio, 'play');
      const session = navigator.mediaSession as MediaSession & { testPlay: MediaSessionActionHandler };
      session.testPlay({ action: 'play' });
    });
    await expectPlaying(guestAudio);
    expect(await position(guestAudio)).toBeGreaterThan(stoppedAt + 0.75);
    const [local, live] = await Promise.all([position(guestAudio), position(nativeAudio(host))]);
    expect(Math.abs(local - live)).toBeLessThan(0.35);
    await expect(guest.getByTestId('locked-room-notice')).toBeVisible();
  } finally {
    await guestContext.close();
  }
});

test('mobile Wake Lock is reacquired on wake and released by Sleep Timer', async ({ page, context, watchErrors }, info) => {
  watchErrors(context);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    class ScreenLock extends EventTarget {
      released = false;
      async release() {
        if (this.released) return;
        this.released = true;
        this.dispatchEvent(new Event('release'));
      }
    }
    const locks: ScreenLock[] = [];
    Object.defineProperty(navigator, 'wakeLock', { value: {
      locks,
      async request(type: string) {
        if (type !== 'screen') throw new Error(`Unexpected wake lock type: ${type}`);
        const lock = new ScreenLock();
        locks.push(lock);
        return lock;
      },
    } });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void locks.at(-1)?.release();
    });
  });
  const locks = () => page.evaluate(() => {
    const stub = navigator.wakeLock as WakeLock & { locks: WakeLockSentinel[] };
    return stub.locks.map((lock) => lock.released);
  });
  await enterRoom(page);
  await expect(page.getByTestId('app-version')).toContainText(`v${appVersion} `);
  await addTrack(page, demo);
  await expectPlaying(nativeAudio(page));
  await page.getByTestId('header-menu-btn').click();
  const controls = page.locator('#room-header-controls');
  const toggle = controls.getByTestId('wake-lock-toggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(locks).toEqual([false]);
  await visibility(page, 'hidden');
  await expect.poll(locks).toEqual([true]);
  await visibility(page, 'visible');
  await expect.poll(locks).toEqual([true, false]);
  await page.screenshot({ path: info.outputPath('wake-lock-reacquired.png') });
  await controls.getByTestId('sleep-timer-btn').click();
  await page.getByTestId('sleep-custom-minutes-input').fill('0.05');
  await page.getByTestId('sleep-custom-start-btn').click();
  await expect(page.getByTestId('sleep-shutdown-screen')).toBeVisible();
  await expect(page.locator('audio')).toHaveCount(0);
  await expect.poll(locks).toEqual([true, true]);
});
