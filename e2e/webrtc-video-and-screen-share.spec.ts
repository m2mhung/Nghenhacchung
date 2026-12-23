import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createAppServer } from '../src/server/index.js';
import { createVercelStatelessServer } from './vercelStatelessServer.js';
import { wireStatelessWebRtcSignalRelay } from './signalRelay.js';

const names = ['Hưng', 'Lan', 'Minh'];
const cameras = ['#ed2020', '#20ed20', '#2020ed'];
const flipped = '#ed20ed';
const screens = ['#10eeee', '#ffae10'];

type Probe = Window & { screenTracks: Set<MediaStreamTrack>; videoPeers: RTCPeerConnection[] };

function installCapture({ camera, back, screen }: { camera: string; back: string; screen?: string }) {
  const peers: RTCPeerConnection[] = [];
  (window as unknown as Probe).videoPeers = peers;
  window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(config?: RTCConfiguration) {
      super(config);
      peers.push(this);
    }
  };
  function capture(color: string) {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d')!;
    const stream = canvas.captureStream(24);
    let frame = 0;
    const timer = setInterval(() => {
      if (!stream.active) return clearInterval(timer);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 640, 360);
      ctx.fillStyle = '#171717';
      for (let x = frame++ % 80 - 80; x < 640; x += 80) ctx.fillRect(x, 250, 36, 110);
    }, 1000 / 24);
    return stream;
  }
  const screenTracks = new Set<MediaStreamTrack>();
  (window as unknown as Probe).screenTracks = screenTracks;
  const devices = navigator.mediaDevices;
  const native = devices.getUserMedia.bind(devices);
  devices.getUserMedia = async constraints => {
    const video = constraints?.video;
    if (!video) return native(constraints);
    return capture(typeof video === 'object' && video.facingMode === 'environment' ? back : camera);
  };
  Object.defineProperty(devices, 'getDisplayMedia', { value: screen ? async () => {
    const stream = capture(screen);
    screenTracks.add(stream.getVideoTracks()[0]);
    return stream;
  } : undefined });
}

const tile = (area: Page | Locator, i: number) =>
  area.getByTestId('video-pin-btn').filter({ hasText: names[i] }).locator('video');

async function pixels(video: Locator, color: string) {
  const target = color.slice(1).match(/../g)!.map(hex => parseInt(hex, 16));
  await expect(video).toBeVisible({ timeout: 5000 });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => {
    if (!v.videoWidth || !v.currentTime || v.paused || v.readyState < 2) return [];
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(v, 0, 0, 100, 100);
    return [...ctx.getImageData(50, 35, 1, 1).data].slice(0, 3);
  }), { timeout: 5000 }).toEqual(target.map(n => expect.closeTo(n, -2)));
}

async function encodings(page: Page, screen = false) {
  return page.evaluate(isScreen => (window as unknown as Probe).videoPeers.flatMap((pc, index) =>
    pc.getSenders().filter(s => s.track?.kind === 'video' &&
      (window as unknown as Probe).screenTracks.has(s.track) === isScreen)
      .map(s => {
        const { maxBitrate, scaleResolutionDownBy, maxFramerate } = s.getParameters().encodings[0] ?? {};
        return { index, maxBitrate, scaleResolutionDownBy, maxFramerate };
      })), screen);
}

async function music(page: Page) {
  return page.getByTestId('html5-audio-element').evaluate((a: HTMLAudioElement) => a.paused ? -1 : a.currentTime);
}

for (const p2p of [false, true]) for (const presentation of [false, true]) {
  const transport = p2p ? 'p2p' : 'socket';
  test(transport + (presentation ? ' late mobile viewer and presenter handover' : ' adaptive group cameras and flip'),
    async ({ browser, request }, info) => {
      const clientDistDir = path.resolve('dist/client');
      const configured = p2p ? process.env.VERIFY_UI_SERVERLESS_URL : process.env.VERIFY_UI_BASE_URL;
      const server = configured ? null : p2p ? createVercelStatelessServer({ clientDistDir }) :
        createAppServer({ clientDistDir, uploadsDir: info.outputPath('uploads'), demoTracksDir: info.outputPath('tracks') });
      const base = configured || (await server!.start(0, '127.0.0.1')).url;
      const contexts = await Promise.all(names.map((_, i) => browser.newContext(i === 2 && presentation ?
        { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 950 } })));
      const errors: string[] = [];
      try {
        const pages = await Promise.all(contexts.map(c => c.newPage()));
        const [host, lan, minh] = pages;
        if (p2p) await wireStatelessWebRtcSignalRelay(contexts, () => pages);
        const created = await request.post(base + '/api/rooms', { data: { nickname: names[0] } });
        const url = base + '/' + (await created.json()).roomId + (p2p ? '?transport=p2p-local' : '');
        async function join(i: number) {
          const page = pages[i];
          page.on('pageerror', e => errors.push(e.message));
          page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
          await page.addInitScript(installCapture, { camera: cameras[i], back: flipped, screen: screens[i] });
          await page.goto(url);
          await page.getByTestId('nickname-input').fill(names[i]);
          await page.getByTestId('join-room-submit').click();
          await expect(page.getByTestId('active-room-id')).toBeVisible();
        }
        await join(0);
        await host.getByTestId('music-url-input').fill(base + '/demo-tracks/dem-mua-sai-gon.wav');
        await host.getByTestId('play-now-btn').click();
        await expect.poll(() => music(host)).toBeGreaterThan(0);
        await join(1);
        const camera = (p: Page) => p.getByTestId('toggle-camera-btn');
        const share = (p: Page) => p.getByTestId('toggle-screen-share-btn');
        const badge = (p: Page) => p.getByTestId('video-bitrate-tier-badge');
        const shot = (p: Page, label: string) => p.screenshot({ path: 'test-results/verify-ui/m14-' + transport + '-' + label + '.png' });
        if (!presentation) {
          await join(2);
          await camera(host).click();
          await camera(lan).click();
          await expect(minh.getByTestId('voice-join-btn')).toBeVisible();
          await expect(camera(minh)).toHaveAttribute('aria-pressed', 'false');
          async function checkGroup(count: number) {
            await Promise.all(pages.map(async p => {
              await Promise.all(cameras.slice(0, count).map((c, i) => pixels(tile(p, i), c)));
              await expect(badge(p)).toContainText(count === 2 ? '480p' : '360p');
              if (pages.indexOf(p) < count) {
                const profile = expect.objectContaining({ maxBitrate: count === 2 ? 500000 : 280000,
                  scaleResolutionDownBy: expect.closeTo(count === 2 ? 1 : 1.35, 2) });
                await expect.poll(() => encodings(p)).toEqual([profile, profile]);
              }
            }));
          }
          await checkGroup(2);
          await Promise.all(pages.map(p => expect.poll(() => music(p)).toBeGreaterThan(0)));
          await camera(minh).click();
          await checkGroup(3);
          const before = await encodings(host);
          await host.getByTestId('flip-camera-btn').click();
          await Promise.all([lan, minh].map(p => pixels(tile(p, 0), flipped)));
          expect(await encodings(host)).toEqual(before);
          await shot(minh, 'group');
        } else {
          await camera(host).click();
          await share(host).click();
          await pixels(lan.getByTestId('screen-share-video'), screens[0]);
          await join(2);
          const start = Date.now();
          await expect(share(minh)).toBeDisabled();
          await Promise.all([pixels(tile(minh, 0), cameras[0]), pixels(minh.getByTestId('screen-share-video'), screens[0])]);
          expect(Date.now() - start).toBeLessThanOrEqual(5000);
          await shot(minh, 'mobile');
          for (const fps of [15, 30]) {
            if (fps === 30) await host.getByTestId('screen-share-mode-toggle').click();
            await expect.poll(async () => (await encodings(host, true)).map(e => e.maxFramerate)).toEqual([fps, fps]);
            await expect(badge(minh)).toContainText(fps + 'fps');
          }
          await share(lan).click();
          await expect(share(host)).toHaveAttribute('aria-pressed', 'false');
          await Promise.all(pages.map(p => pixels(p.getByTestId('screen-share-video'), screens[1])));
          await expect(badge(minh)).toBeVisible();
          async function exerciseZoom(root: Locator, name: string) {
            const video = root.getByTestId('screen-share-video');
            const original = await video.elementHandle();
            const viewport = root.getByTestId('video-zoom-viewport');
            const content = root.getByTestId('video-zoom-content');
            const full = root.getByTestId('video-fullscreen-btn');
            const zoom = (n: number) => root.getByTestId('video-zoom-' + n + 'x').click();
            for (const level of [2, 3, 4]) {
              await zoom(level);
              await expect(content).toHaveCSS('transform', 'matrix(' + level + ', 0, 0, ' + level + ', 0, 0)');
              if (level === 3) await shot(host, name + '-3x');
            }
            await zoom(2);
            await viewport.scrollIntoViewIfNeeded();
            const box = (await viewport.boundingBox())!;
            await host.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await host.mouse.down();
            await host.mouse.move(box.x + box.width * 2, box.y + box.height * 2);
            await host.mouse.up();
            const y = await viewport.evaluate(el => Math.round(el.clientHeight / 2));
            await expect(content).toHaveCSS('transform', new RegExp(', ' + y + '\\)$'));
            await full.click();
            await expect(viewport).toHaveAttribute('data-full-view', 'true');
            await expect.poll(() => root.evaluate(el => {
              const r = el.getBoundingClientRect();
              return [r.left, r.top, r.width - innerWidth, r.height - innerHeight];
            })).toEqual([0, 0, 0, 0]);
            const time = await music(host);
            const frame = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
            await pixels(video, screens[1]);
            await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(frame);
            await expect.poll(() => music(host)).toBeGreaterThan(time);
            expect(await video.evaluate((v, before) => v === before, original)).toBe(true);
            await shot(host, name + '-full');
            await host.keyboard.press('Escape');
            await expect(viewport).toHaveAttribute('data-full-view', 'false');
            await full.click();
            await full.click();
            await expect(viewport).toHaveAttribute('data-full-view', 'false');
            await zoom(1);
            await expect(content).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
            expect(await video.evaluate((v, before) => v === before, original)).toBe(true);
          }
          await exerciseZoom(host.getByTestId('video-stage-dock'), 'room');
          await host.getByTestId('open-whiteboard-header-btn').click();
          const strip = host.getByTestId('whiteboard-video-strip');
          await pixels(strip.getByTestId('screen-share-video'), screens[1]);
          await pixels(tile(strip, 0), cameras[0]);
          await exerciseZoom(strip, 'strip');
          const times = await Promise.all(pages.map(music));
          expect(Math.min(...times)).toBeGreaterThan(0);
          await host.getByTestId('whiteboard-chat-input').fill('Lan xem màn hình nhé');
          await host.getByTestId('whiteboard-chat-send-btn').click();
          await expect(lan.getByText('Lan xem màn hình nhé', { exact: true })).toBeVisible();
          await Promise.all(pages.map((p, i) => expect.poll(() => music(p)).toBeGreaterThan(times[i] + 0.3)));
          await shot(host, 'board');
          await minh.getByTestId('mobile-tab-comms').click();
          await camera(minh).click();
          await pixels(tile(strip, 2), cameras[2]);
          await camera(minh).click();
          await expect(tile(strip, 2)).toHaveCount(0);
          await minh.getByTestId('mobile-tab-player').click();
          await pixels(minh.getByTestId('screen-share-video'), screens[1]);
        }
        expect(errors).toEqual([]);
      } finally {
        await Promise.all(contexts.map(c => c.close()));
        await server?.close();
      }
    });
}
