import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, expect, type Page, type Route, test } from '@playwright/test';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import { synthesizeTestStereoWavBuffer } from './vercelStatelessServer.js';

const UA_DESKTOP_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_IPHONE_SAFARI_PWA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

interface DirectYouTubeAudioSnapshot {
  exists: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  currentTime: number;
  duration: number;
  readyState: number;
  src: string;
  playsInline: boolean;
  playsinlineAttr: string | null;
  webkitPlaysinlineAttr: string | null;
}

async function readDirectYouTubeAudioState(page: Page): Promise<DirectYouTubeAudioSnapshot> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLAudioElement>('audio[data-testid="youtube-direct-audio"]');
    if (!el) {
      return {
        exists: false,
        paused: true,
        muted: true,
        volume: 0,
        currentTime: 0,
        duration: 0,
        readyState: 0,
        src: '',
        playsInline: false,
        playsinlineAttr: null,
        webkitPlaysinlineAttr: null,
      };
    }
    return {
      exists: true,
      paused: el.paused,
      muted: el.muted,
      volume: el.volume,
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      readyState: el.readyState,
      src: el.currentSrc || el.getAttribute('src') || '',
      playsInline: Boolean((el as HTMLAudioElement & { playsInline?: boolean }).playsInline),
      playsinlineAttr: el.getAttribute('playsinline'),
      webkitPlaysinlineAttr: el.getAttribute('webkit-playsinline'),
    };
  });
}

function fulfillByteRangeWav(route: Route, wavBytes: Buffer): Promise<void> {
  const rangeHeader = route.request().headers()['range'];
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [startRaw, endRaw] = rangeHeader.slice('bytes='.length).split('-');
    const start = Number(startRaw);
    const end = endRaw ? Math.min(Number(endRaw), wavBytes.length - 1) : wavBytes.length - 1;

    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      start >= 0 &&
      start <= end &&
      start < wavBytes.length
    ) {
      const slice = wavBytes.subarray(start, end + 1);
      return route.fulfill({
        status: 206,
        headers: {
          'Content-Type': 'audio/wav',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${wavBytes.length}`,
          'Content-Length': String(slice.length),
          'Access-Control-Allow-Origin': '*',
          'X-Content-Type-Options': 'nosniff',
        },
        body: slice,
      });
    }
  }

  return route.fulfill({
    status: 200,
    headers: {
      'Content-Type': 'audio/wav',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(wavBytes.length),
      'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff',
    },
    body: wavBytes,
  });
}

function buildDeterministicYouTubeIframeApiScript(durationsByVideoId: Record<string, number>): string {
  return `
    (function () {
      const DURATIONS = ${JSON.stringify(durationsByVideoId)};
      window.__nncYtTelemetry = window.__nncYtTelemetry || {
        constructCount: 0,
        playCalls: 0,
        pauseCalls: 0,
        unMuteCalls: 0,
        loadVideoCalls: [],
        activeState: -1,
        currentVideoId: null,
        currentTime: 0,
      };

      class DeterministicYTPlayer {
        constructor(slot, opts) {
          window.__nncYtTelemetry.constructCount += 1;
          this._opts = opts || {};
          this._videoId = (opts && opts.videoId) || null;
          this._state = -1;
          this._volume = 85;
          this._muted = false;
          this._rate = 1;
          this._positionSec = Number(opts && opts.playerVars && opts.playerVars.start) || 0;
          this._lastTickMs = Date.now();
          this._timer = null;

          window.__nncYtTelemetry.currentVideoId = this._videoId;
          window.__nncYtTelemetry.currentTime = this._positionSec;

          const hostEl = typeof slot === 'string' ? document.getElementById(slot) : slot;
          if (hostEl) {
            const iframe = document.createElement('iframe');
            iframe.setAttribute('data-nnc-mock-yt-iframe', 'true');
            iframe.src = 'about:blank';
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.border = '0';
            hostEl.appendChild(iframe);
            this._iframe = iframe;
          }

          window.__nncActiveMockYtPlayer = this;
          setTimeout(() => {
            if (this._opts.events && typeof this._opts.events.onReady === 'function') {
              this._opts.events.onReady({ target: this });
            }
          }, 15);
        }

        _syncClock() {
          if (this._state !== 1) return;
          const now = Date.now();
          const dt = Math.max(0, (now - this._lastTickMs) / 1000) * this._rate;
          this._lastTickMs = now;
          this._positionSec += dt;
          window.__nncYtTelemetry.currentTime = this._positionSec;
          const dur = this.getDuration();
          if (dur > 0 && this._positionSec >= dur) {
            this._positionSec = dur;
            window.__nncYtTelemetry.currentTime = dur;
            this._setState(0);
          }
        }

        _setState(next) {
          if (this._state === next) return;
          this._state = next;
          window.__nncYtTelemetry.activeState = next;
          if (next === 1) {
            this._lastTickMs = Date.now();
            if (!this._timer) {
              this._timer = setInterval(() => this._syncClock(), 100);
            }
          } else if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
          }
          if (this._opts.events && typeof this._opts.events.onStateChange === 'function') {
            this._opts.events.onStateChange({ data: next, target: this });
          }
        }

        playVideo() {
          window.__nncYtTelemetry.playCalls += 1;
          if (!this._videoId) {
            return;
          }
          this._lastTickMs = Date.now();
          this._setState(1);
        }

        pauseVideo() {
          window.__nncYtTelemetry.pauseCalls += 1;
          if (this._state === 1) {
            const now = Date.now();
            const dt = Math.max(0, (now - this._lastTickMs) / 1000) * this._rate;
            this._lastTickMs = now;
            const dur = this.getDuration();
            this._positionSec = dur > 0 ? Math.min(dur, this._positionSec + dt) : this._positionSec + dt;
            window.__nncYtTelemetry.currentTime = this._positionSec;
          }
          if (this._state === 1 || this._state === 3) {
            this._setState(2);
          }
        }

        seekTo(sec) {
          this._positionSec = Math.max(0, Number(sec) || 0);
          this._lastTickMs = Date.now();
          window.__nncYtTelemetry.currentTime = this._positionSec;
        }

        getCurrentTime() {
          if (this._state === 1) {
            const now = Date.now();
            const dt = Math.max(0, (now - this._lastTickMs) / 1000) * this._rate;
            const dur = this.getDuration();
            const est = dur > 0 ? Math.min(dur, this._positionSec + dt) : this._positionSec + dt;
            window.__nncYtTelemetry.currentTime = est;
            return est;
          }
          return this._positionSec;
        }

        getDuration() {
          if (!this._videoId) return 0;
          return DURATIONS[this._videoId] || 180;
        }

        setVolume(vol) {
          this._volume = Number(vol) || 0;
        }

        setPlaybackRate(rate) {
          if (this._state === 1) {
            const now = Date.now();
            const dt = Math.max(0, (now - this._lastTickMs) / 1000) * this._rate;
            this._lastTickMs = now;
            const dur = this.getDuration();
            this._positionSec = dur > 0 ? Math.min(dur, this._positionSec + dt) : this._positionSec + dt;
          }
          this._rate = Number(rate) || 1;
        }

        getPlaybackRate() {
          return this._rate;
        }

        mute() {
          this._muted = true;
        }

        unMute() {
          this._muted = false;
          window.__nncYtTelemetry.unMuteCalls += 1;
        }

        isMuted() {
          return this._muted;
        }

        getPlayerState() {
          return this._state;
        }

        loadVideoById(arg, startSeconds) {
          const vid = typeof arg === 'string' ? arg : arg.videoId;
          const start = typeof arg === 'object' && arg ? Number(arg.startSeconds || 0) : Number(startSeconds || 0);
          this._videoId = vid;
          this._positionSec = Math.max(0, start);
          this._lastTickMs = Date.now();
          window.__nncYtTelemetry.currentVideoId = vid;
          window.__nncYtTelemetry.currentTime = this._positionSec;
          window.__nncYtTelemetry.loadVideoCalls.push({ videoId: vid, startSeconds: this._positionSec });
          this._setState(1);
        }

        cueVideoById(arg, startSeconds) {
          const vid = typeof arg === 'string' ? arg : arg.videoId;
          const start = typeof arg === 'object' && arg ? Number(arg.startSeconds || 0) : Number(startSeconds || 0);
          this._videoId = vid;
          this._positionSec = Math.max(0, start);
          window.__nncYtTelemetry.currentVideoId = vid;
          window.__nncYtTelemetry.currentTime = this._positionSec;
          this._setState(5);
        }

        destroy() {
          if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
          }
          if (this._iframe) {
            this._iframe.remove();
          }
        }
      }

      window.YT = {
        Player: DeterministicYTPlayer,
        PlayerState: {
          UNSTARTED: -1,
          ENDED: 0,
          PLAYING: 1,
          PAUSED: 2,
          BUFFERING: 3,
          CUED: 5,
        },
      };

      if (typeof window.onYouTubeIframeAPIReady === 'function') {
        window.onYouTubeIframeAPIReady();
      }
    })();
  `;
}

async function installCommonYouTubeMocks(
  context: BrowserContext,
  durationsByVideoId: Record<string, number>
): Promise<void> {
  const apiScript = buildDeterministicYouTubeIframeApiScript(durationsByVideoId);

  await context.route('https://www.youtube.com/iframe_api*', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
      body: apiScript,
    })
  );

  await context.route('https://i.ytimg.com/**', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'image/png' },
      body: TINY_PNG_BYTES,
    })
  );
}

async function installIosStandalonePwaInstrumentation(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    // Emulate iOS Safari Standalone PWA ("Add to Home Screen")
    Object.defineProperty(navigator, 'standalone', {
      value: true,
      configurable: true,
    });

    const origMatchMedia = window.matchMedia?.bind(window);
    window.matchMedia = ((query: string): MediaQueryList => {
      if (query.includes('display-mode: standalone')) {
        return {
          matches: true,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList;
      }
      return origMatchMedia
        ? origMatchMedia(query)
        : ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
          } as MediaQueryList);
    }) as typeof window.matchMedia;

    // Audit zero taps/clicks inside any <iframe> and verify synchronous gesture priming
    const win = window as Window & {
      __nncIframeInteractions?: number;
      __nncGesturePrimedSynchronously?: boolean;
      __nncInTapTurn?: boolean;
    };
    win.__nncIframeInteractions = 0;
    win.__nncGesturePrimedSynchronously = false;
    win.__nncInTapTurn = false;

    const markTapStart = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === 'IFRAME' || target.closest('iframe'))) {
        win.__nncIframeInteractions = (win.__nncIframeInteractions ?? 0) + 1;
      }
      win.__nncInTapTurn = true;
      setTimeout(() => {
        win.__nncInTapTurn = false;
      }, 0);
    };

    document.addEventListener('pointerdown', markTapStart, true);
    document.addEventListener('touchstart', markTapStart, true);
    document.addEventListener('click', markTapStart, true);

    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (win.__nncInTapTurn || navigator.userActivation?.isActive) {
        win.__nncGesturePrimedSynchronously = true;
      }
      return origPlay.apply(this, args);
    };
  });
}

let ephemeralServer: AppServerInstance | null = null;
let ephemeralTempDir: string | null = null;
let resolvedBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';

test.beforeAll(async () => {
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

  if (!resolvedBaseUrl) {
    ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-t14-e2e-'));
    ephemeralServer = createAppServer({
      uploadsDir: path.join(ephemeralTempDir, 'uploads'),
      demoTracksDir: path.join(ephemeralTempDir, 'demo-tracks'),
      clientDistDir,
    });
    const started = await ephemeralServer.start(0, '127.0.0.1');
    resolvedBaseUrl = started.url;
  }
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

test('T-14 iOS Safari / Standalone PWA (390x844) — instant YouTube audio on room join without tapping YT iframe logo, tab-switch survival & auto-advance next track', async ({
  browser,
}) => {
  // Verify backend /api/youtube-audio rejects invalid videoId on live server
  const badIdRes = await fetch(`${resolvedBaseUrl}/api/youtube-audio?videoId=invalid`);
  expect(badIdRes.status).toBe(400);
  const badIdJson = (await badIdRes.json()) as { ok: boolean; fallback: string };
  expect(badIdJson.ok).toBe(false);
  expect(badIdJson.fallback).toBe('iframe');

  const track1VideoId = 'jfKfPfyJRdk';
  const track2VideoId = 'dQw4w9WgXcQ';
  const track1Wav = synthesizeTestStereoWavBuffer(6.8, 11025);
  const track2Wav = synthesizeTestStereoWavBuffer(8.0, 11025);
  const durations = {
    [track1VideoId]: 6.8,
    [track2VideoId]: 8.0,
  };

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const attachErrorWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Browser network stack logs HTTP 502 status when simulating /api/youtube-audio 502 fallback
        if (
          label === 'iPhoneFallback' &&
          text.includes('Failed to load resource') &&
          text.includes('502')
        ) {
          return;
        }
        consoleErrors.push(`[${label} console.error] ${text}`);
      }
    });
  };

  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
  });
  const iphoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: UA_IPHONE_SAFARI_PWA,
    permissions: ['microphone'],
  });

  await installCommonYouTubeMocks(hostContext, durations);
  await installCommonYouTubeMocks(iphoneContext, durations);
  await installIosStandalonePwaInstrumentation(iphoneContext);

  // Serve real HTTP 200/206 Range audio streams from /api/youtube-audio for Track 1 & Track 2
  await iphoneContext.route('**/api/youtube-audio*', (route) => {
    const reqUrl = new URL(route.request().url());
    const vid = reqUrl.searchParams.get('videoId');
    if (vid === track1VideoId) {
      return fulfillByteRangeWav(route, track1Wav);
    }
    if (vid === track2VideoId) {
      return fulfillByteRangeWav(route, track2Wav);
    }
    return route.fulfill({
      status: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, fallback: 'iframe', error: 'Unknown test videoId' }),
    });
  });

  const hostPage = await hostContext.newPage();
  const iphonePage = await iphoneContext.newPage();
  attachErrorWatchers(hostPage, 'HostDesktop');
  attachErrorWatchers(iphonePage, 'iPhoneSafariPWA');

  try {
    // 1. Host creates room, starts YouTube Track 1 immediately, and queues YouTube Track 2
    await hostPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await hostPage.getByTestId('nickname-input').fill('Minh Host');
    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();
    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();

    await hostPage.getByTestId('music-url-input').fill(`https://youtu.be/${track1VideoId}`);
    await hostPage.getByTestId('play-now-btn').click();
    await expect(hostPage.getByTestId('source-badge')).toHaveText('YouTube');
    const track1Title = (await hostPage.getByTestId('now-playing-title').innerText()).trim();

    await hostPage.getByTestId('music-url-input').fill(`https://youtu.be/${track2VideoId}`);
    await hostPage.getByTestId('add-queue-btn').click();
    await expect(
      hostPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(1);

    // Let Track 1 advance ~0.5s before iPhone joins mid-song
    await hostPage.waitForTimeout(450);

    // 2. iPhone Safari / Standalone PWA user joins via invite link & taps "Vào phòng & Bật âm thanh"
    await iphonePage.goto(`${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(iphonePage.getByTestId('invited-room-code')).toContainText(`#${roomId}`);
    await iphonePage.getByTestId('nickname-input').fill('Lan iPhone PWA');
    await iphonePage.getByTestId('join-room-submit').tap();

    await expect(iphonePage.getByTestId('active-room-id')).toHaveText(roomId);
    await expect(iphonePage.getByTestId('source-badge')).toHaveText('YouTube');
    await expect(iphonePage.getByTestId('now-playing-title')).toHaveText(track1Title);

    // Verify synchronous pre-await gesture unlock happened inside the tap turn & 0 unlock banner stuck
    const syncPrimed = await iphonePage.evaluate(
      () =>
        Boolean(
          (window as Window & { __nncGesturePrimedSynchronously?: boolean })
            .__nncGesturePrimedSynchronously
        )
    );
    expect(syncPrimed).toBe(true);
    await expect(iphonePage.getByTestId('unlock-audio-btn')).toHaveCount(0);

    // 3. Verify audible playback starts IMMEDIATELY without clicking inside any YouTube iframe
    let playingAudioSnap = await readDirectYouTubeAudioState(iphonePage);
    await expect
      .poll(
        async () => {
          playingAudioSnap = await readDirectYouTubeAudioState(iphonePage);
          return (
            playingAudioSnap.exists &&
            !playingAudioSnap.paused &&
            !playingAudioSnap.muted &&
            playingAudioSnap.volume > 0.1 &&
            playingAudioSnap.currentTime > 0.5 &&
            playingAudioSnap.src.includes(`videoId=${track1VideoId}`)
          );
        },
        {
          timeout: 3000,
          intervals: [80, 120, 160],
          message: 'iPhone Safari/PWA should play YouTube Track 1 audibly immediately after room join',
        }
      )
      .toBe(true);

    expect(playingAudioSnap.playsInline).toBe(true);
    expect(playingAudioSnap.playsinlineAttr).toBe('true');
    expect(playingAudioSnap.webkitPlaysinlineAttr).toBe('true');

    // Capture visual proof screenshot on iPhone Safari/PWA viewport (390x844)
    const evidenceDir = path.resolve(process.cwd(), 'test-results', 't14-ios-youtube');
    fs.mkdirSync(evidenceDir, { recursive: true });
    await iphonePage.screenshot({
      path: path.join(evidenceDir, '01-ios-pwa-youtube-instant-audio.png'),
      fullPage: true,
    });

    // 4. Verify audio survives mobile tab switching (Nghe nhạc <-> Trò chuyện) with zero pause/unmount
    await iphonePage.evaluate(() => {
      const el = document.querySelector<HTMLAudioElement>('audio[data-testid="youtube-direct-audio"]');
      (window as Window & { __nncTabPauseCount?: number }).__nncTabPauseCount = 0;
      el?.addEventListener('pause', () => {
        const w = window as Window & { __nncTabPauseCount?: number };
        w.__nncTabPauseCount = (w.__nncTabPauseCount ?? 0) + 1;
      });
    });

    const beforeTabSwitch = await readDirectYouTubeAudioState(iphonePage);
    await iphonePage.getByTestId('mobile-tab-comms').tap();
    await expect(iphonePage.getByTestId('comms-panel-pane')).toBeVisible();
    await expect(iphonePage.getByTestId('player-workspace-pane')).toBeHidden();

    await iphonePage.waitForTimeout(450);

    await iphonePage.getByTestId('mobile-tab-player').tap();
    await expect(iphonePage.getByTestId('player-workspace-pane')).toBeVisible();
    const afterTabSwitch = await readDirectYouTubeAudioState(iphonePage);
    const tabPauseCount = await iphonePage.evaluate(
      () => (window as Window & { __nncTabPauseCount?: number }).__nncTabPauseCount ?? 0
    );

    expect(tabPauseCount).toBe(0);
    expect(afterTabSwitch.paused).toBe(false);
    expect(afterTabSwitch.currentTime).toBeGreaterThan(beforeTabSwitch.currentTime + 0.25);

    // 5. Verify automatic playback of the next YouTube track in queue when Track 1 finishes
    await expect
      .poll(
        async () => {
          const snap = await readDirectYouTubeAudioState(iphonePage);
          return (
            snap.exists &&
            !snap.paused &&
            snap.src.includes(`videoId=${track2VideoId}`) &&
            snap.currentTime > 0.35
          );
        },
        {
          timeout: 8000,
          intervals: [120, 200, 250],
          message: 'iPhone Safari/PWA should auto-advance and play queued YouTube Track 2 audibly',
        }
      )
      .toBe(true);

    await expect(
      iphonePage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(0);

    await iphonePage.screenshot({
      path: path.join(evidenceDir, '02-ios-pwa-youtube-auto-next-track.png'),
      fullPage: true,
    });

    // Confirm ZERO clicks ever touched any <iframe> and ZERO console/page errors occurred
    const iframeClicks = await iphonePage.evaluate(
      () => (window as Window & { __nncIframeInteractions?: number }).__nncIframeInteractions ?? 0
    );
    expect(iframeClicks).toBe(0);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await hostContext.close();
    await iphoneContext.close();
  }
});

test('T-14 iOS Safari / Standalone PWA Layer-2 502 -> Layer-1 pre-warmed persistent singleton YT.Player fallback', async ({
  browser,
}) => {
  const track1VideoId = 'jfKfPfyJRdk';
  const track2VideoId = 'dQw4w9WgXcQ';
  const durations = {
    [track1VideoId]: 3.6,
    [track2VideoId]: 8.0,
  };

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const attachErrorWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Browser network stack logs HTTP 502 status when simulating /api/youtube-audio 502 fallback
        if (
          label === 'iPhoneFallback' &&
          text.includes('Failed to load resource') &&
          text.includes('502')
        ) {
          return;
        }
        consoleErrors.push(`[${label} console.error] ${text}`);
      }
    });
  };

  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
  });
  const iphoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: UA_IPHONE_SAFARI_PWA,
  });

  await installCommonYouTubeMocks(hostContext, durations);
  await installCommonYouTubeMocks(iphoneContext, durations);
  await installIosStandalonePwaInstrumentation(iphoneContext);
  await iphoneContext.addInitScript(() => {
    (window as Window & { __nncForcePrewarmYouTube?: boolean }).__nncForcePrewarmYouTube = true;
  });

  // Simulate /api/youtube-audio returning fast 502 fallback so iPhone switches seamlessly to Layer 1 YT.Player
  await iphoneContext.route('**/api/youtube-audio*', (route) =>
    route.fulfill({
      status: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: false,
        fallback: 'iframe',
        error: 'Simulated upstream extraction block',
      }),
    })
  );

  const hostPage = await hostContext.newPage();
  const iphonePage = await iphoneContext.newPage();
  attachErrorWatchers(hostPage, 'HostFallback');
  attachErrorWatchers(iphonePage, 'iPhoneFallback');

  try {
    await hostPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await hostPage.getByTestId('nickname-input').fill('Minh Host');
    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();
    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();

    await hostPage.getByTestId('music-url-input').fill(`https://youtu.be/${track1VideoId}`);
    await hostPage.getByTestId('play-now-btn').click();
    await expect(hostPage.getByTestId('source-badge')).toHaveText('YouTube');

    await hostPage.getByTestId('music-url-input').fill(`https://youtu.be/${track2VideoId}`);
    await hostPage.getByTestId('add-queue-btn').click();
    await expect(
      hostPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(1);

    await iphonePage.goto(`${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`, {
      waitUntil: 'domcontentloaded',
    });

    // Wait for eager singleton YT.Player prewarm on landing page before user taps Join
    await expect
      .poll(
        async () =>
          iphonePage.evaluate(
            () =>
              (window as Window & { __nncYtTelemetry?: { constructCount: number } })
                .__nncYtTelemetry?.constructCount ?? 0
          ),
        { timeout: 3000 }
      )
      .toBe(1);

    await iphonePage.getByTestId('nickname-input').fill('Lan Fallback');
    await iphonePage.getByTestId('join-room-submit').tap();

    // Verify Layer 1 singleton YT.Player was blessed synchronously and starts playing Track 1 immediately
    await expect
      .poll(
        async () =>
          iphonePage.evaluate((expectedVid) => {
            const t = (
              window as Window & {
                __nncYtTelemetry?: {
                  constructCount: number;
                  unMuteCalls: number;
                  activeState: number;
                  currentVideoId: string | null;
                  currentTime: number;
                };
              }
            ).__nncYtTelemetry;
            return Boolean(
              t &&
                t.constructCount === 1 &&
                t.unMuteCalls >= 1 &&
                t.activeState === 1 &&
                t.currentVideoId === expectedVid &&
                t.currentTime > 0.35
            );
          }, track1VideoId),
        { timeout: 4000 }
      )
      .toBe(true);

    // Tab switch hides singleton host visually without reparenting or destroying YT.Player
    await iphonePage.getByTestId('mobile-tab-comms').tap();
    await expect(iphonePage.getByTestId('comms-panel-pane')).toBeVisible();
    const hiddenLeft = await iphonePage.evaluate(
      () => document.getElementById('nnc-yt-singleton-host')?.style.left ?? ''
    );
    expect(hiddenLeft).toBe('-9999px');

    await iphonePage.getByTestId('mobile-tab-player').tap();
    await expect(iphonePage.getByTestId('player-workspace-pane')).toBeVisible();

    // Wait for Track 1 to end -> singleton YT.Player auto-plays Track 2 WITHOUT recreating iframe (constructCount === 1)
    await expect
      .poll(
        async () =>
          iphonePage.evaluate((expectedVid) => {
            const t = (
              window as Window & {
                __nncYtTelemetry?: {
                  constructCount: number;
                  activeState: number;
                  currentVideoId: string | null;
                  currentTime: number;
                };
              }
            ).__nncYtTelemetry;
            return Boolean(
              t &&
                t.constructCount === 1 &&
                t.activeState === 1 &&
                t.currentVideoId === expectedVid &&
                t.currentTime > 0.3
            );
          }, track2VideoId),
        { timeout: 7000 }
      )
      .toBe(true);

    const iframeClicks = await iphonePage.evaluate(
      () => (window as Window & { __nncIframeInteractions?: number }).__nncIframeInteractions ?? 0
    );
    expect(iframeClicks).toBe(0);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await hostContext.close();
    await iphoneContext.close();
  }
});

test('T-21 Mobile Shell UX (375px / 390px / 430px) — single-row header without room subtitle, hidden mobile footer, YouTube singleton scroll/modal clipping & WCAG AA action contrast', async ({
  browser,
}) => {
  const trackVideoId = 'jfKfPfyJRdk';
  const durations = {
    [trackVideoId]: 180,
    dQw4w9WgXcQ: 180,
  };

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const attachErrorWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (text.includes('Failed to load resource') && text.includes('502')) {
          return;
        }
        consoleErrors.push(`[${label} console.error] ${text}`);
      }
    });
  };

  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: UA_DESKTOP_WINDOWS,
  });
  const iphoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: UA_IPHONE_SAFARI_PWA,
  });

  await installCommonYouTubeMocks(hostContext, durations);
  await installCommonYouTubeMocks(iphoneContext, durations);
  await installIosStandalonePwaInstrumentation(iphoneContext);
  await iphoneContext.addInitScript(() => {
    (window as Window & { __nncForcePrewarmYouTube?: boolean }).__nncForcePrewarmYouTube = true;
    // Give the mock YT iframe a vivid recognizable surface so scroll screenshots visually prove crisp clipping
    const style = document.createElement('style');
    style.textContent = `
      #nnc-yt-singleton-host [data-nnc-mock-yt-iframe="true"] {
        background: linear-gradient(135deg, #ef4444 0%, #f59e0b 50%, #3b82f6 100%) !important;
      }
    `;
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(style));
  });

  await iphoneContext.route('**/api/youtube-audio*', (route) =>
    route.fulfill({
      status: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: false,
        fallback: 'iframe',
        error: 'Force Layer-1 singleton YT.Player for scroll clipping verification',
      }),
    })
  );

  const hostPage = await hostContext.newPage();
  const iphonePage = await iphoneContext.newPage();
  attachErrorWatchers(hostPage, 'HostT21');
  attachErrorWatchers(iphonePage, 'iPhoneT21');

  const evidenceDir = path.resolve(process.cwd(), 'test-results', 't21-mobile-ux');
  fs.mkdirSync(evidenceDir, { recursive: true });

  try {
    // 1. Host creates room, plays YouTube video, and queues items so mobile page has rich vertical scroll range
    await hostPage.goto(`${resolvedBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await hostPage.getByTestId('nickname-input').fill('Minh Host');
    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();
    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();

    // Desktop (>=640px) still displays active-room-footer without subtitle duplication in header
    await expect(hostPage.getByTestId('active-room-footer')).toBeVisible();
    await expect(hostPage.locator('header.sticky')).not.toContainText('Phòng nghe chung');
    await expect(hostPage.locator('header.sticky')).not.toContainText('Phòng nghe #');

    await hostPage.getByTestId('music-url-input').fill(`https://youtu.be/${trackVideoId}`);
    await hostPage.getByTestId('play-now-btn').click();
    await expect(hostPage.getByTestId('source-badge')).toHaveText('YouTube');

    for (let i = 0; i < 4; i += 1) {
      await hostPage.getByTestId('music-url-input').fill('https://youtu.be/dQw4w9WgXcQ');
      await hostPage.getByTestId('add-queue-btn').click();
    }
    await expect(
      hostPage.getByTestId('track-queue-list').locator('[data-testid^="queue-item-"]')
    ).toHaveCount(4);

    // 2. iPhone joins room and activates Layer-1 persistent singleton #nnc-yt-singleton-host
    await iphonePage.goto(`${resolvedBaseUrl}/?room=${encodeURIComponent(roomId)}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect
      .poll(
        async () =>
          iphonePage.evaluate(
            () =>
              (window as Window & { __nncYtTelemetry?: { constructCount: number } })
                .__nncYtTelemetry?.constructCount ?? 0
          ),
        { timeout: 3000 }
      )
      .toBe(1);

    await iphonePage.getByTestId('nickname-input').fill('Lan iPhone');
    await iphonePage.getByTestId('join-room-submit').tap();
    await expect(iphonePage.getByTestId('active-room-id')).toHaveText(roomId);

    await expect
      .poll(
        async () =>
          iphonePage.evaluate(() => {
            const host = document.getElementById('nnc-yt-singleton-host');
            const t = (
              window as Window & {
                __nncYtTelemetry?: { constructCount: number; activeState: number; currentTime: number };
              }
            ).__nncYtTelemetry;
            return Boolean(
              host &&
                t &&
                t.constructCount === 1 &&
                t.activeState === 1 &&
                t.currentTime > 0.2
            );
          }),
        { timeout: 4000 }
      )
      .toBe(true);

    // 3. Verify 375px, 390px, and 430px phone viewports:
    //    - 1-row header alignment without 'Phòng nghe chung #...' subtitle, vinyl-artwork removed inside now-playing-card
    //    - hidden mobile footer & effective bottom safe-area clearance >= 24px (on <main> or player-scrollable-lower)
    //    - #nnc-yt-singleton-host sits unclipped right below sticky header (opacity: '1', clip-path: 'none', hostRect.top >= stickyHeaderBottom)
    //      BOTH before and after scrolling player-scrollable-lower (scrollTop = 220), staying 100% stationary (|ΔhostTop| <= 1px)
    const mobileViewports = [
      { width: 375, height: 812, tag: '375px' },
      { width: 390, height: 844, tag: '390px' },
      { width: 430, height: 932, tag: '430px' },
    ];

    for (const vp of mobileViewports) {
      await iphonePage.setViewportSize({ width: vp.width, height: vp.height });
      await iphonePage.evaluate(() => {
        window.scrollTo(0, 0);
        const lower = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        );
        if (lower) lower.scrollTop = 0;
      });
      await iphonePage.waitForTimeout(120);

      const headerAudit = await iphonePage.evaluate((expectedWidth) => {
        const header = document.querySelector<HTMLElement>('header.sticky')!;
        const emblem = header.querySelector<HTMLElement>('[data-testid="now-playing-emblem"]')!;
        const title = header.querySelector<HTMLElement>('.nnc-brand-title')!;
        const roomBadge = header.querySelector<HTMLElement>('[data-testid="active-room-id"]')!
          .parentElement as HTMLElement;
        const onlinePill = header.querySelector<HTMLElement>('[data-testid="online-count-mobile"]')!
          .parentElement as HTMLElement;
        const qrBtn = header.querySelector<HTMLElement>('[data-testid="invite-qr-btn-compact"]')!;
        const menuBtn = header.querySelector<HTMLElement>('[data-testid="header-menu-btn"]')!;
        const footer = document.querySelector<HTMLElement>('[data-testid="active-room-footer"]')!;
        const main = document.querySelector<HTMLElement>('main')!;
        const lower = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        )!;

        const items = [emblem, title, roomBadge, onlinePill, qrBtn, menuBtn];
        const centersY = items.map((el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        });
        const minCenterY = Math.min(...centersY);
        const maxCenterY = Math.max(...centersY);

        const mainPb = parseFloat(window.getComputedStyle(main).paddingBottom || '0');
        const lowerPb = parseFloat(window.getComputedStyle(lower).paddingBottom || '0');

        return {
          headerText: header.innerText,
          hasParagraphSubtitle: Boolean(header.querySelector('p')),
          titleTruncated: title.scrollWidth > title.clientWidth + 1,
          centerSpreadPx: maxCenterY - minCenterY,
          scrollWidth: document.documentElement.scrollWidth,
          expectedWidth,
          footerDisplay: window.getComputedStyle(footer).display,
          effectiveBottomClearancePx: Math.max(mainPb, lowerPb),
          vinylArtworkCount: document.querySelectorAll('[data-testid="vinyl-artwork"]').length,
          lowerHeightPx: lower.getBoundingClientRect().height,
        };
      }, vp.width);

      expect(headerAudit.hasParagraphSubtitle, `${vp.tag} subtitle <p>`).toBe(false);
      expect(headerAudit.titleTruncated, `${vp.tag} brand title fits untruncated`).toBe(false);
      expect(headerAudit.headerText).not.toContain('Phòng nghe chung');
      expect(headerAudit.headerText).not.toContain('Phòng nghe #');
      expect(headerAudit.centerSpreadPx, `${vp.tag} 1-row vertical alignment`).toBeLessThanOrEqual(4);
      expect(headerAudit.scrollWidth, `${vp.tag} zero horizontal overflow`).toBeLessThanOrEqual(
        vp.width
      );
      expect(headerAudit.footerDisplay, `${vp.tag} mobile footer hidden`).toBe('none');
      expect(
        headerAudit.effectiveBottomClearancePx,
        `${vp.tag} bottom safe-area clearance >= 24px`
      ).toBeGreaterThanOrEqual(24);
      expect(headerAudit.vinylArtworkCount, `${vp.tag} vinyl-artwork removed`).toBe(0);
      expect(
        headerAudit.lowerHeightPx,
        `${vp.tag} visible lower scroll viewport >= 220px`
      ).toBeGreaterThanOrEqual(220);

      // Before scrolling lower pane: #nnc-yt-singleton-host sits unclipped right below sticky header
      const beforeScrollSnap = await iphonePage.evaluate(async () => {
        const header = document.querySelector<HTMLElement>('header.sticky')!;
        const lower = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        )!;
        const bar = document.querySelector<HTMLElement>('[data-testid="add-music-bar"]')!;
        lower.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const host = document.getElementById('nnc-yt-singleton-host')!;
        const headerRect = header.getBoundingClientRect();
        const hostRect = host.getBoundingClientRect();
        const lowerRect = lower.getBoundingClientRect();
        return {
          opacity: host.style.opacity,
          pointerEvents: host.style.pointerEvents,
          clipPath: host.style.getPropertyValue('clip-path') || host.style.clipPath,
          hostTopPx: hostRect.top,
          hostBottomPx: hostRect.bottom,
          stickyHeaderBottomPx: headerRect.bottom,
          lowerTopPx: lowerRect.top,
          barTopPx: bar.getBoundingClientRect().top,
        };
      });

      expect(beforeScrollSnap.opacity, `${vp.tag} before-scroll opacity`).toBe('1');
      expect(beforeScrollSnap.pointerEvents, `${vp.tag} before-scroll pointerEvents`).toBe('auto');
      expect(beforeScrollSnap.clipPath, `${vp.tag} before-scroll unclipped`).toBe('none');
      expect(
        beforeScrollSnap.hostTopPx,
        `${vp.tag} before-scroll host sits below sticky header`
      ).toBeGreaterThanOrEqual(Math.floor(beforeScrollSnap.stickyHeaderBottomPx));
      expect(
        beforeScrollSnap.lowerTopPx,
        `${vp.tag} scrollable lower pane starts strictly below YouTube host`
      ).toBeGreaterThanOrEqual(beforeScrollSnap.hostBottomPx - 1);

      await iphonePage.screenshot({
        path: path.join(evidenceDir, `mobile-${vp.tag}-before-scroll-overlap.png`),
      });

      // Scroll player-scrollable-lower (scrollTop = 220) -> lower items move upward while #nnc-yt-singleton-host remains 100% stationary & unclipped below header
      const afterLowerScrollSnap = await iphonePage.evaluate(async () => {
        const header = document.querySelector<HTMLElement>('header.sticky')!;
        const lower = document.querySelector<HTMLElement>(
          '[data-testid="player-scrollable-lower"]'
        )!;
        const bar = document.querySelector<HTMLElement>('[data-testid="add-music-bar"]')!;
        lower.scrollTop = 220;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const host = document.getElementById('nnc-yt-singleton-host')!;
        const nextHeaderRect = header.getBoundingClientRect();
        const hostRect = host.getBoundingClientRect();
        const lowerRect = lower.getBoundingClientRect();
        const clipPath = host.style.getPropertyValue('clip-path') || host.style.clipPath;

        const commsTab = document.querySelector<HTMLElement>('[data-testid="mobile-tab-comms"]')!;
        const tabRect = commsTab.getBoundingClientRect();
        const hitAtCommsTab = document.elementFromPoint(
          tabRect.left + tabRect.width / 2,
          tabRect.top + tabRect.height / 2
        );

        return {
          lowerScrollTop: lower.scrollTop,
          barTopPx: bar.getBoundingClientRect().top,
          clipPath,
          opacity: host.style.opacity,
          pointerEvents: host.style.pointerEvents,
          hostTopPx: hostRect.top,
          hostBottomPx: hostRect.bottom,
          lowerTopPx: lowerRect.top,
          stickyHeaderBottomPx: nextHeaderRect.bottom,
          hitInsideHeader: Boolean(hitAtCommsTab && header.contains(hitAtCommsTab)),
          hitInsideYtHost: Boolean(hitAtCommsTab && host.contains(hitAtCommsTab)),
        };
      });

      expect(
        afterLowerScrollSnap.lowerScrollTop,
        `${vp.tag} lower pane scrolled > 100px`
      ).toBeGreaterThan(100);
      expect(
        afterLowerScrollSnap.barTopPx - beforeScrollSnap.barTopPx,
        `${vp.tag} add-music-bar moved upward inside lower scroll container`
      ).toBeLessThan(-100);
      expect(afterLowerScrollSnap.opacity, `${vp.tag} after-scroll opacity`).toBe('1');
      expect(afterLowerScrollSnap.pointerEvents, `${vp.tag} after-scroll pointerEvents`).toBe(
        'auto'
      );
      expect(afterLowerScrollSnap.clipPath, `${vp.tag} after-scroll unclipped`).toBe('none');
      expect(
        Math.abs(afterLowerScrollSnap.hostTopPx - beforeScrollSnap.hostTopPx),
        `${vp.tag} #nnc-yt-singleton-host stayed 100% stationary (|ΔhostTop| <= 1px)`
      ).toBeLessThanOrEqual(1);
      expect(
        afterLowerScrollSnap.hostTopPx,
        `${vp.tag} after-scroll host top >= stickyHeaderBottom`
      ).toBeGreaterThanOrEqual(Math.floor(afterLowerScrollSnap.stickyHeaderBottomPx));
      expect(
        afterLowerScrollSnap.lowerTopPx,
        `${vp.tag} lower pane stays strictly below YouTube host`
      ).toBeGreaterThanOrEqual(afterLowerScrollSnap.hostBottomPx - 1);
      expect(afterLowerScrollSnap.hitInsideHeader, `${vp.tag} mobile tab remains clickable`).toBe(
        true
      );
      expect(
        afterLowerScrollSnap.hitInsideYtHost,
        `${vp.tag} YT host never intercepts header taps`
      ).toBe(false);

      await iphonePage.screenshot({
        path: path.join(evidenceDir, `mobile-${vp.tag}-scrolled-clipped.png`),
      });
    }

    // 4. On 390x844 while lower pane is scrolled: open QR modal ([role="dialog"][aria-modal="true"]) ->
    //    verify #nnc-yt-singleton-host hides behind modal without reparenting or stopping audio
    await iphonePage.setViewportSize({ width: 390, height: 844 });
    await iphonePage.waitForTimeout(80);
    const timeBeforeModal = await iphonePage.evaluate(
      () =>
        (window as Window & { __nncYtTelemetry?: { currentTime: number } }).__nncYtTelemetry
          ?.currentTime ?? 0
    );

    await iphonePage.getByTestId('invite-qr-btn-compact').tap();
    await expect(iphonePage.locator('[role="dialog"][aria-modal="true"]')).toBeVisible();

    const modalHostState = await iphonePage.evaluate(() => {
      const host = document.getElementById('nnc-yt-singleton-host')!;
      const t = (
        window as Window & {
          __nncYtTelemetry?: { constructCount: number; activeState: number; currentTime: number };
        }
      ).__nncYtTelemetry!;
      return {
        opacity: host.style.opacity,
        pointerEvents: host.style.pointerEvents,
        clipPath: host.style.getPropertyValue('clip-path') || host.style.clipPath,
        parentTag: host.parentElement?.tagName,
        constructCount: t.constructCount,
        activeState: t.activeState,
      };
    });

    expect(modalHostState.opacity).toBe('0');
    expect(modalHostState.pointerEvents).toBe('none');
    expect(modalHostState.clipPath).toMatch(/^inset\(100%\s+0px\s+0px(?:\s+0px)?\)$/);
    expect(modalHostState.parentTag).toBe('BODY');
    expect(modalHostState.constructCount).toBe(1);
    expect(modalHostState.activeState).toBe(1);

    await iphonePage.screenshot({
      path: path.join(evidenceDir, 'mobile-390px-qr-modal-open.png'),
    });

    await iphonePage.keyboard.press('Escape');
    await expect(iphonePage.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(0);

    // 5. On short-height virtual-keyboard / landscape fallback (<560px height, e.g. 390x480 where document scroll relaxes):
    //    verify partial sticky-header clipping & full scroll-past hiding while audio keeps advancing
    await iphonePage.setViewportSize({ width: 390, height: 480 });
    await iphonePage.waitForTimeout(80);

    const shortPartialSnap = await iphonePage.evaluate(async () => {
      const header = document.querySelector<HTMLElement>('header.sticky')!;
      const frame = document.querySelector<HTMLElement>('[data-testid="youtube-player-frame"]')!;
      const stage = frame.parentElement as HTMLElement;
      const headerRect = header.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const targetScrollY = Math.max(
        20,
        Math.round(window.scrollY + (stageRect.top - headerRect.bottom) + stageRect.height * 0.55)
      );
      window.scrollTo(0, targetScrollY);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const host = document.getElementById('nnc-yt-singleton-host')!;
      const nextHeaderRect = header.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      const clipPath = host.style.getPropertyValue('clip-path') || host.style.clipPath;
      const insetMatch = /^inset\((\d+)px\s+0px\s+0px(?:\s+0px)?\)$/.exec(clipPath.trim());
      const topClipPx = insetMatch ? Number(insetMatch[1]) : -1;
      return {
        opacity: host.style.opacity,
        topClipPx,
        visibleTopEdgePx: hostRect.top + Math.max(0, topClipPx),
        stickyHeaderBottomPx: nextHeaderRect.bottom,
      };
    });
    expect(shortPartialSnap.opacity).toBe('1');
    expect(shortPartialSnap.topClipPx).toBeGreaterThan(0);
    expect(shortPartialSnap.visibleTopEdgePx).toBeGreaterThanOrEqual(
      Math.floor(shortPartialSnap.stickyHeaderBottomPx)
    );

    const fullyScrolledState = await iphonePage.evaluate(async () => {
      const header = document.querySelector<HTMLElement>('header.sticky')!;
      const frame = document.querySelector<HTMLElement>('[data-testid="youtube-player-frame"]')!;
      const stage = frame.parentElement as HTMLElement;
      const headerRect = header.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      window.scrollTo(0, Math.round(window.scrollY + (stageRect.bottom - headerRect.bottom) + 40));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const host = document.getElementById('nnc-yt-singleton-host')!;
      const t = (
        window as Window & {
          __nncYtTelemetry?: { constructCount: number; activeState: number; currentTime: number };
        }
      ).__nncYtTelemetry!;
      return {
        opacity: host.style.opacity,
        pointerEvents: host.style.pointerEvents,
        clipPath: host.style.getPropertyValue('clip-path') || host.style.clipPath,
        constructCount: t.constructCount,
        activeState: t.activeState,
        currentTime: t.currentTime,
      };
    });

    expect(fullyScrolledState.opacity).toBe('0');
    expect(fullyScrolledState.pointerEvents).toBe('none');
    expect(fullyScrolledState.clipPath).toMatch(/^inset\(100%\s+0px\s+0px(?:\s+0px)?\)$/);
    expect(fullyScrolledState.constructCount).toBe(1);
    expect(fullyScrolledState.activeState).toBe(1);
    expect(fullyScrolledState.currentTime).toBeGreaterThan(timeBeforeModal + 0.1);

    // 6. Restore 390x844, scroll lower pane to bottom to capture safe-area clearance & hidden mobile footer, then switch to 'ocean' theme at top for WCAG AA button contrast proof
    await iphonePage.setViewportSize({ width: 390, height: 844 });
    await iphonePage.evaluate(async () => {
      window.scrollTo(0, 0);
      const lower = document.querySelector<HTMLElement>(
        '[data-testid="player-scrollable-lower"]'
      );
      if (lower) lower.scrollTop = lower.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await iphonePage.screenshot({
      path: path.join(evidenceDir, 'mobile-390px-bottom-safe-area-no-footer.png'),
    });

    await iphonePage.evaluate(() => {
      window.scrollTo(0, 0);
      const lower = document.querySelector<HTMLElement>(
        '[data-testid="player-scrollable-lower"]'
      );
      if (lower) lower.scrollTop = 0;
      document.documentElement.dataset.theme = 'ocean';
    });
    await iphonePage.waitForTimeout(80);
    await iphonePage.screenshot({
      path: path.join(evidenceDir, 'mobile-390px-ocean-wcag-contrast.png'),
    });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await hostContext.close();
    await iphoneContext.close();
  }
});
