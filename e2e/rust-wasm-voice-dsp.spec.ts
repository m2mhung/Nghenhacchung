import { execSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createAppServer } from '../src/server/index.js';
import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';
import { createVercelStatelessServer } from './vercelStatelessServer.js';

let stateful = process.env.VERIFY_UI_BASE_URL;
let serverless = process.env.VERIFY_UI_SERVERLESS_URL;
const servers: Array<{ close(): Promise<void> }> = [];

test.beforeAll(async () => {
  if (stateful && serverless) return;
  execSync('npm run build', { stdio: 'inherit' });
  const clientDistDir = path.resolve('dist/client');
  if (!stateful) {
    const server = createAppServer({
      clientDistDir,
      uploadsDir: path.resolve('test-results/dsp/uploads'),
      demoTracksDir: path.resolve('test-results/dsp/demo-tracks'),
    });
    servers.push(server);
    stateful = (await server.start(0, '127.0.0.1')).url;
  }
  if (!serverless) {
    const server = createVercelStatelessServer({ clientDistDir });
    servers.push(server);
    serverless = (await server.start(0, '127.0.0.1')).url;
  }
});

test.afterAll(async () => {
  await Promise.all(servers.map(server => server.close()));
});

async function join(page: Page, url: string, name: string) {
  await page.goto(url);
  await expect(page.getByTestId('invited-room-code')).toBeVisible();
  await page.getByTestId('nickname-input').fill(name);
  await page.getByTestId('join-room-submit').click();
  await expect(page.getByTestId('active-room-id')).toBeVisible();
}

const music = (page: Page) => page.getByTestId('html5-audio-element');
const connected = (page: Page) =>
  expect(page.getByTestId('voice-status-bar')).toHaveAttribute('data-voice-connected-peers', '1');

async function checkAudio(page: Page) {
  await connected(page);
  const remote = page.locator('audio[data-testid^="voice-peer-audio-"]');
  await expect(remote).toHaveJSProperty('paused', false);
  const start = await remote.evaluate((el: HTMLAudioElement) => el.currentTime);
  await expect.poll(() => remote.evaluate((el: HTMLAudioElement) => {
    const track = (el.srcObject as MediaStream)?.getAudioTracks()[0];
    return track?.readyState === 'live' && !track.muted && !el.paused ? el.currentTime : 0;
  })).toBeGreaterThan(start);
  await expect(music(page)).toHaveJSProperty('paused', false);
}

for (const p2p of [false, true]) {
  test('Rust WASM mic during music over ' + (p2p ? 'Vercel P2P' : 'Socket.IO'), async ({ browser, page: host }) => {
    const base = p2p ? serverless : stateful;
    const guest = await browser.newPage();
    const peers = [host, guest];
    const errors: string[] = [];
    for (const page of peers) {
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
      if (p2p) {
        const checkUrl = (url: string) => { if (url.includes('/socket.io')) errors.push(url); };
        page.on('request', req => checkUrl(req.url()));
        page.on('websocket', socket => checkUrl(socket.url()));
        // Relay signalling only. Chromium carries the actual media and data channels.
        await page.exposeBinding('__nncLocalP2PSignalSend', async (_, packet: LocalWebRtcSignalPacket) => {
          await Promise.all(peers.map(target => target.evaluate(
            pkt => window.__nncLocalP2PSignalReceive?.(pkt), packet
          )));
        });
      }
    }
    for (const resource of ['/', '/assets/voice-dsp.wasm']) {
      const response = await host.request.get(base + resource);
      expect(response.ok()).toBe(true);
      for (const policy of ['embedder', 'opener']) {
        expect(response.headers()).not.toHaveProperty('cross-origin-' + policy + '-policy');
      }
    }
    if (p2p) {
      const created = await host.request.post(base + '/api/rooms', { data: { nickname: 'Minh' } });
      expect(created.status()).toBe(201);
      const url = base + '/' + (await created.json()).roomId + '?transport=p2p-local';
      await join(host, url, 'Minh');
      await join(guest, url, 'Lan');
    } else {
      await host.goto(base + '/');
      await host.getByTestId('nickname-input').fill('Minh');
      await host.getByTestId('create-room-btn').click();
      const id = await host.getByTestId('active-room-id').innerText();
      await join(guest, base + '/' + id.trim(), 'Lan');
    }
    for (const page of peers) await expect(page.getByTestId('online-count')).toHaveText('2');
    await host.getByTestId('music-url-input').fill(base + '/demo-tracks/dem-mua-sai-gon.wav');
    await host.getByTestId('play-now-btn').click();
    for (const page of peers) {
      await expect(music(page)).toHaveJSProperty('paused', false);
      await page.getByTestId('music-volume-slider').fill('100');
      await page.getByTestId('voice-join-btn').click();
      await expect(page.getByTestId('voice-dsp-toggle-btn')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('voice-dsp-status')).toContainText(/Rust WASM.*AGC.*dB/);
    }
    await Promise.all(peers.map(checkAudio));
    const monitors = await Promise.all(peers.map(page =>
      page.evaluateHandle(() => {
        const bar = document.querySelector('[data-testid="voice-status-bar"]')!;
        const key = 'data-voice-connected-peers';
        const monitor = new MutationObserver(records => {
          if (bar.getAttribute(key) !== '1' || records.some(r => r.oldValue !== '1')) {
            console.error('Voice disconnected during DSP toggle');
          }
        });
        monitor.observe(bar, { attributeFilter: [key], attributeOldValue: true });
        document.querySelector('[data-testid="html5-audio-element"]')!
          .addEventListener('pause', () => console.error('Music paused during voice'));
        return monitor;
      })
    ));
    await host.screenshot({ path: 'test-results/dsp/' + (p2p ? 'p2p' : 'socket') + '.png' });
    const toggle = host.getByTestId('voice-dsp-toggle-btn');
    for (const board of [false, true]) {
      if (board) await host.getByTestId('open-whiteboard-header-btn').click();
      const button = board ? host.getByTestId('whiteboard-voice-dsp-toggle-btn') : toggle;
      if (board) {
        await expect(button).not.toHaveClass(/wb-speaking/);
        await expect(button).toContainText(/·\s*\d+ dB/);
      }
      for (const enabled of ['false', 'true']) {
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', enabled);
        await expect(toggle).toHaveAttribute('aria-pressed', enabled);
        await expect.poll(() => host.evaluate(() => localStorage.getItem('nnc_voice_dsp_enabled'))).toBe(enabled);
        await Promise.all(peers.map(connected));
      }
      if (board) await host.getByTestId('whiteboard-close-btn').click();
    }
    await Promise.all(peers.map(checkAudio));
    await Promise.all(monitors.map(handle => handle.evaluate(monitor => monitor.disconnect())));
    await host.getByTestId('voice-leave-btn').click();
    await expect(host.getByTestId('voice-leave-btn')).toHaveCount(0);
    const audio = music(host);
    const time = await audio.evaluate((el: HTMLAudioElement) => el.currentTime);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(time + 0.3);
    await expect(audio).toHaveJSProperty('paused', false);
    await expect(audio).toHaveJSProperty('muted', false);
    await expect(audio).toHaveJSProperty('volume', 1);
    expect(errors).toEqual([]);
    await guest.close();
  });
}
