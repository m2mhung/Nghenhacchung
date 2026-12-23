import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createAppServer } from '../src/server/index.js';
import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';
import { createVercelStatelessServer } from './vercelStatelessServer.js';

let stateful = process.env.VERIFY_UI_BASE_URL;
let stateless = process.env.VERIFY_UI_SERVERLESS_URL;
let closeServers: (() => Promise<void>) | undefined;
const clientDistDir = path.resolve('dist/client');
const shots = process.env.VERIFY_UI_OUTPUT_DIR ?? path.resolve('test-results/offline-livestream');
const fileTranscript = 'Chúng ta thống nhất lịch đào tạo nội bộ vào sáng thứ 4. Giao cho Hùng gửi slide bài giảng trước thứ 3.';
const tabTranscript = 'Chốt lịch livestream ra mắt sản phẩm vào tối thứ 6. Giao cho Lan chuẩn bị kịch bản livestream trước thứ 5.';

test.beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  if (stateful && stateless) return;
  if (!fs.existsSync(path.join(clientDistDir, 'index.html'))) {
    if (process.platform === 'win32') {
      execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { stdio: 'inherit' });
    } else {
      execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
    }
  }
  const scratch = fs.mkdtempSync(path.resolve('test-results/notes-server-'));
  const express = createAppServer({
    clientDistDir, uploadsDir: path.join(scratch, 'uploads'), demoTracksDir: path.join(scratch, 'tracks'),
  });
  const vercel = createVercelStatelessServer({ clientDistDir });
  closeServers = async () => { await Promise.all([express.close(), vercel.close()]); };
  stateful = (await express.start(0, '127.0.0.1')).url;
  stateless = (await vercel.start(0, '127.0.0.1')).url;
});

test.afterAll(async () => { await closeServers?.(); });

function watchErrors(page: Page, errors: string[]) {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (event) => {
    if (event.type() === 'error') errors.push(event.text() + ' ' + event.location().url);
  });
}

function wavFixture() {
  const samples = 32000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < 24000; i++) {
    wav.writeInt16LE(Math.round(5000 * Math.sin(i / 9) * (0.5 + 0.5 * Math.sin(i / 200))), 44 + i * 2);
  }
  return wav;
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}

test('true offline reload, local WAV transcription, persistence, and Markdown export', async ({ page, context }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  await context.addInitScript((text) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      const destination = audio.createMediaStreamDestination();
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.connect(gain).connect(destination);
      gain.gain.value = 0;
      gain.gain.setValueAtTime(0.2, audio.currentTime + 0.2);
      gain.gain.setValueAtTime(0, audio.currentTime + 1.7);
      oscillator.start();
      oscillator.stop(audio.currentTime + 2);
      oscillator.onended = () => { void audio.close(); };
      await audio.resume();
      return destination.stream;
    };
    window.__nncOfflineSttMock = {
      prepareModel: async ({ onProgress }) => { onProgress?.(50); },
      transcribePcm16k: async ({ pcm16k }) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return pcm16k.length > 1000 ? text : '';
      },
    };
  }, fileTranscript);
  await page.goto(stateful!);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.getByTestId('open-offline-notes-btn').click();
  await page.getByTestId('offline-stt-download-btn').click();
  await expect(page.getByTestId('offline-stt-status-badge')).toContainText('Sẵn sàng');

  await context.setOffline(true);
  await page.reload();
  await page.getByTestId('open-offline-notes-btn').click();
  await page.getByTestId('meeting-file-input').setInputFiles({
    name: 'dao-tao.wav', mimeType: 'audio/wav', buffer: wavFixture(),
  });
  await expect(page.getByTestId('meeting-file-progress')).toBeVisible();
  // "đào tạo nội bộ" is not a task for a person called "dao-tao.wav".
  await expect(page.getByTestId('task-assignee-input-0')).toHaveValue('Hùng');
  await expect(page.getByTestId('task-due-input-0')).toHaveValue(/thứ 3/i);
  await expect(page.getByTestId('task-row-1')).toHaveCount(0);
  await expect(page.getByTestId('minutes-decisions-input')).toHaveValue(/lịch đào tạo/i);
  await page.getByTestId('meeting-tab-transcript').click();
  await expect(page.getByTestId('transcript-entry-item')).toContainText('📁 File ghi âm');

  await page.reload();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByTestId('open-offline-notes-btn').click();
  await expect(page.getByTestId('task-assignee-input-0')).toHaveValue('Hùng');
  await page.getByTestId('meeting-copy-md-btn').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(fileTranscript);
  await page.getByTestId('meeting-tab-transcript').click();
  await expect(page.getByTestId('transcript-entry-item')).toContainText(fileTranscript);
  await expectNoOverflow(page);
  await page.screenshot({ path: path.join(shots, 'offline-studio-375px.png') });
  await page.getByTestId('modal-meeting-record-btn').click();
  await expect(page.getByTestId('transcript-entry-item').filter({ hasText: '🎙 Mic Offline' })).toContainText(fileTranscript);
  await page.getByTestId('modal-meeting-record-btn').click();
  await expect(page.getByTestId('modal-meeting-record-btn')).toContainText('📝 Ghi biên bản');
  expect(errors).toEqual([]);
  await page.getByTestId('meeting-modal-close-btn').click();
  await context.setOffline(false);
  await expect(page.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
  expect(errors).toEqual([]);
});

for (const transport of ['socketio', 'p2p'] as const) {
  test(`syncs live Web Audio tab capture over ${transport} without interrupting music`, async ({ browser, page: host, context }) => {
    const guestContext = await browser.newContext({
      viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
    });
    try {
      const guest = await guestContext.newPage();
      const pages = [host, guest];
      const errors: string[] = [];
      pages.forEach((page) => watchErrors(page, errors));
      await context.addInitScript((text) => {
        window.__nncOfflineSttMock = { transcribePcm16k: () => text };
        navigator.mediaDevices.getUserMedia = async () => { throw new Error('Tab capture opened the mic'); };
        navigator.mediaDevices.getDisplayMedia = async () => {
          const audio = new AudioContext();
          const destination = audio.createMediaStreamDestination();
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.connect(gain).connect(destination);
          gain.gain.value = 0;
          const now = audio.currentTime;
          gain.gain.setValueAtTime(0.2, now + 0.2);
          gain.gain.setValueAtTime(0, now + 1.7);
          oscillator.start();
          oscillator.stop(now + 3);
          await audio.resume();
          return destination.stream;
        };
      }, tabTranscript);
      const baseUrl = transport === 'socketio' ? stateful! : stateless!;
      let roomPath: string;
      if (transport === 'socketio') {
        await host.goto(baseUrl);
        await expect(host.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
        await host.getByTestId('nickname-input').fill('Minh');
        await host.getByTestId('create-room-btn').click();
        roomPath = '/' + await host.getByTestId('active-room-id').innerText();
      } else {
        for (const ctx of [context, guestContext]) {
          await ctx.exposeBinding('__nncLocalP2PSignalSend', (_source, packet: LocalWebRtcSignalPacket) => {
            for (const target of pages) {
              void target.evaluate((message) => window.__nncLocalP2PSignalReceive?.(message), packet).catch(() => {});
            }
          });
        }
        const response = await fetch(baseUrl + '/api/rooms', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname: 'Minh' }),
        });
        expect(response.status).toBe(201);
        const { roomId } = await response.json() as { roomId: string };
        roomPath = `/${roomId}?transport=p2p-local`;
        await host.goto(baseUrl + roomPath);
        await host.getByTestId('nickname-input').fill('Minh');
        await host.getByTestId('join-room-submit').click();
        await expect(host.getByTestId('active-room-id')).toHaveText(roomId);
      }
      await guest.goto(baseUrl + roomPath);
      await guest.getByTestId('nickname-input').fill('Lan');
      await guest.getByTestId('join-room-submit').click();
      await expect(host.getByTestId('online-count')).toHaveText('2');
      await expect(guest.getByTestId('online-count-mobile')).toHaveText('2');

      await host.getByTestId('music-url-input').fill(baseUrl + '/demo-tracks/dem-mua-sai-gon.wav');
      await host.getByTestId('play-now-btn').click();
      for (const target of pages) {
        await expect(target.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
        await target.getByTestId('music-volume-slider').fill('100');
      }
      const playback = (page: Page) => page.getByTestId('html5-audio-element').evaluate((el: HTMLAudioElement) =>
        el.volume === 1 && !el.paused && !el.muted && el.currentTime > 0.2);
      await expect.poll(async () => await playback(host) && await playback(guest)).toBe(true);
      await guest.getByTestId('mobile-tab-comms').click();
      await expect(guest.getByTestId('meeting-livestream-record-btn')).toHaveCount(0);
      await host.getByTestId('meeting-livestream-record-btn').click();
      await expect(host.getByTestId('meeting-recording-banner')).toContainText('📺 Đang nghe & chép lời Tab / Live Stream');
      for (const target of pages) {
        await expect(target.getByTestId('meeting-banner-live-line')).toContainText(tabTranscript);
        await target.getByTestId('meeting-open-modal-btn').click();
        await target.getByTestId('meeting-tab-transcript').click();
        await expect(target.getByTestId('transcript-entry-item')).toContainText('📺 Live Stream');
      }
      await host.getByTestId('meeting-modal-close-btn').click();
      await host.getByTestId('meeting-record-toggle-btn').click();
      await guest.getByTestId('meeting-tab-minutes').click();
      for (const target of pages) {
        await expect(target.getByTestId('task-assignee-input-0')).toHaveValue('Lan');
        await expect(target.getByTestId('task-due-input-0')).toHaveValue(/thứ 5/i);
        await expect(target.getByTestId('minutes-decisions-input')).toHaveValue(/ra mắt sản phẩm/i);
        expect(await playback(target)).toBe(true);
        await expectNoOverflow(target);
      }
      await host.screenshot({ path: path.join(shots, `livestream-${transport}-desktop.png`) });
      await guest.screenshot({ path: path.join(shots, `livestream-${transport}-375px.png`) });
      await host.setViewportSize({ width: 1920, height: 900 });
      await expectNoOverflow(host);
      expect(errors).toEqual([]);
    } finally {
      await guestContext.close();
    }
  });
}
