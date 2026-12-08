import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, type Page, test } from '@playwright/test';
import { CHROMIUM_MEDIA_LAUNCH_ARGS } from '../playwright.config.js';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';

interface VoiceAndMusicDomSnapshot {
  musicExists: boolean;
  musicPaused: boolean;
  musicMuted: boolean;
  musicCurrentTime: number;
  musicVolume: number;
  voiceAudioCount: number;
  voiceAudioPlaying: boolean;
  voiceLiveRemoteTracks: number;
  pcInstanceCount: number;
  latestSenderTrackState: string;
}

declare global {
  interface Window {
    __nncE2EVoicePcs?: RTCPeerConnection[];
    __nncE2ELocalStreams?: MediaStream[];
    __nncE2ESetIceBlackout?: (enabled: boolean) => void;
    __nncE2EForceActiveVoiceDropout?: () => number;
    __nncE2ESimulateMicHardwareDisconnect?: () => boolean;
    __nncE2EMusicPauseEvents?: number;
  }
}

async function installWebRtcDiagnosticHooks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const NativePC = window.RTCPeerConnection;
    const trackedPcs: RTCPeerConnection[] = [];
    const trackedStreams: MediaStream[] = [];
    let iceBlackoutEnabled = false;

    const failPcInstance = (pc: RTCPeerConnection) => {
      try {
        Object.defineProperty(pc, 'connectionState', {
          configurable: true,
          get: () => 'failed',
        });
        Object.defineProperty(pc, 'iceConnectionState', {
          configurable: true,
          get: () => 'failed',
        });
      } catch {
        // ignore descriptor errors
      }
      const onConnChange = pc.onconnectionstatechange;
      const onIceChange = pc.oniceconnectionstatechange;
      try {
        NativePC.prototype.close.call(pc);
      } catch {
        // ignore
      }
      try {
        onIceChange?.call(pc, new Event('iceconnectionstatechange'));
      } catch {
        // ignore
      }
      try {
        onConnChange?.call(pc, new Event('connectionstatechange'));
      } catch {
        // ignore
      }
    };

    class InstrumentedRTCPeerConnection extends NativePC {
      constructor(config?: RTCConfiguration) {
        super(config);
        trackedPcs.push(this);
      }

      override async setLocalDescription(desc?: RTCLocalSessionDescriptionInit): Promise<void> {
        await super.setLocalDescription(desc);
        if (iceBlackoutEnabled && (!desc || desc.type === 'offer')) {
          window.setTimeout(() => {
            if (iceBlackoutEnabled) {
              failPcInstance(this);
            }
          }, 60);
        }
      }
    }

    window.RTCPeerConnection = InstrumentedRTCPeerConnection;
    window.__nncE2EVoicePcs = trackedPcs;
    window.__nncE2ELocalStreams = trackedStreams;

    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
        const stream = await origGetUserMedia(constraints);
        trackedStreams.push(stream);
        return stream;
      };
    }

    window.__nncE2ESetIceBlackout = (enabled: boolean) => {
      iceBlackoutEnabled = Boolean(enabled);
    };

    window.__nncE2EForceActiveVoiceDropout = () => {
      let disrupted = 0;
      for (const pc of trackedPcs) {
        if (pc.connectionState !== 'closed' && pc.signalingState !== 'closed') {
          disrupted += 1;
          failPcInstance(pc);
        }
      }
      return disrupted;
    };

    window.__nncE2ESimulateMicHardwareDisconnect = () => {
      const latestStream = trackedStreams[trackedStreams.length - 1];
      if (!latestStream) return false;
      const tracks = latestStream.getAudioTracks();
      if (tracks.length === 0) return false;
      for (const track of tracks) {
        track.stop();
        track.dispatchEvent(new Event('ended'));
      }
      return true;
    };
  });
}

async function inspectVoiceAndMusicState(page: Page): Promise<VoiceAndMusicDomSnapshot> {
  return page.evaluate(() => {
    const musicEl = document.querySelector<HTMLAudioElement>(
      'audio[data-testid="html5-audio-element"]'
    );
    const voiceEls = Array.from(
      document.querySelectorAll<HTMLAudioElement>('audio[data-testid^="voice-peer-audio-"]')
    );

    let liveRemoteTracks = 0;
    let anyPlaying = false;
    for (const el of voiceEls) {
      if (!el.paused) {
        anyPlaying = true;
      }
      const stream = el.srcObject as MediaStream | null;
      if (stream && typeof stream.getAudioTracks === 'function') {
        for (const t of stream.getAudioTracks()) {
          if (t.readyState === 'live') {
            liveRemoteTracks += 1;
          }
        }
      }
    }

    const pcs = window.__nncE2EVoicePcs ?? [];
    let latestSenderTrackState = 'none';
    for (let i = pcs.length - 1; i >= 0; i--) {
      const pc = pcs[i];
      if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected') {
        const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
        if (sender?.track) {
          latestSenderTrackState = sender.track.readyState;
          break;
        }
      }
    }

    return {
      musicExists: Boolean(musicEl),
      musicPaused: musicEl ? musicEl.paused : true,
      musicMuted: musicEl ? musicEl.muted : false,
      musicCurrentTime:
        musicEl && Number.isFinite(musicEl.currentTime) ? musicEl.currentTime : 0,
      musicVolume: musicEl && Number.isFinite(musicEl.volume) ? musicEl.volume : 1,
      voiceAudioCount: voiceEls.length,
      voiceAudioPlaying: anyPlaying,
      voiceLiveRemoteTracks: liveRemoteTracks,
      pcInstanceCount: pcs.length,
      latestSenderTrackState,
    };
  });
}

function appendErrorsToVerifyMetricsIfPresent(
  consoleErrors: string[],
  pageErrors: string[]
): void {
  const metricsPath = process.env.VERIFY_UI_METRICS_FILE;
  if (!metricsPath || (consoleErrors.length === 0 && pageErrors.length === 0)) {
    return;
  }
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(metricsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(metricsPath, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  const prevConsole = Array.isArray(existing.consoleErrors) ? existing.consoleErrors : [];
  const prevPage = Array.isArray(existing.pageErrors) ? existing.pageErrors : [];
  const merged = {
    ...existing,
    consoleErrors: [...prevConsole, ...consoleErrors],
    pageErrors: [...prevPage, ...pageErrors],
  };
  fs.writeFileSync(metricsPath, JSON.stringify(merged, null, 2), 'utf8');
}

let ephemeralServer: AppServerInstance | null = null;
let ephemeralTempDir: string | null = null;
let targetBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';

function isClientDistFresh(rootDir: string, clientDistDir: string): boolean {
  const indexHtml = path.join(clientDistDir, 'index.html');
  const demoWav = path.join(clientDistDir, 'demo-tracks', 'dem-mua-sai-gon.wav');
  if (!fs.existsSync(indexHtml) || !fs.existsSync(demoWav)) {
    return false;
  }
  const distMtime = fs.statSync(indexHtml).mtimeMs;
  const watchFiles = [
    path.join(rootDir, 'public', 'sw.js'),
    path.join(rootDir, 'src', 'client', 'lib', 'platformAudio.ts'),
    path.join(rootDir, 'src', 'client', 'features', 'comms', 'useVoiceChat.ts'),
    path.join(rootDir, 'src', 'client', 'features', 'comms', 'VoiceChatBar.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'comms', 'CommsPanel.tsx'),
    path.join(rootDir, 'src', 'client', 'features', 'player', 'useSyncedPlayback.ts'),
    path.join(rootDir, 'src', 'client', 'features', 'player', 'adapters', 'Html5AudioAdapter.ts'),
    path.join(rootDir, 'src', 'client', 'features', 'player', 'adapters', 'YouTubeAdapter.ts'),
    path.join(rootDir, 'src', 'client', 'transport', 'p2pSocketAdapter.ts'),
  ];
  return watchFiles.every((f) => !fs.existsSync(f) || fs.statSync(f).mtimeMs <= distMtime);
}

test.beforeAll(async () => {
  if (targetBaseUrl) {
    return;
  }

  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');

  if (!isClientDistFresh(rootDir, clientDistDir)) {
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

  ephemeralTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-voice-recovery-e2e-'));
  ephemeralServer = createAppServer({
    uploadsDir: path.join(ephemeralTempDir, 'uploads'),
    demoTracksDir: path.join(ephemeralTempDir, 'demo-tracks'),
    clientDistDir,
  });
  const started = await ephemeralServer.start(0, '127.0.0.1');
  targetBaseUrl = started.url;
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

test('T-18 Real 2-Client WebRTC Voice Chat — auto-recovers mid-call voice dropout in <=5s without leaving voice, heals mic ended, and restores forced failed state via 1-tap reconnect with zero music/chat regression', async () => {
  const shotDir = path.resolve(process.cwd(), 'test-results', 'voice-chat-recovery');
  fs.mkdirSync(shotDir, { recursive: true });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const dedicatedBrowser = await chromium.launch({
    headless: true,
    args: CHROMIUM_MEDIA_LAUNCH_ARGS,
  });

  const contextA = await dedicatedBrowser.newContext({
    viewport: { width: 1280, height: 820 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  const contextB = await dedicatedBrowser.newContext({
    viewport: { width: 1280, height: 820 },
    permissions: ['microphone'],
  });

  const hostPage = await contextA.newPage();
  const guestPage = await contextB.newPage();

  const attachWatchers = (page: Page, label: string) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${label} pageerror] ${err.stack ?? err.message ?? String(err)}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`[${label} console.error] ${msg.text()}`);
      }
    });
  };

  attachWatchers(hostPage, 'Host:Minh');
  attachWatchers(guestPage, 'Guest:Lan');

  await installWebRtcDiagnosticHooks(hostPage);
  await installWebRtcDiagnosticHooks(guestPage);

  try {
    // 1. Both clients join the same listening room
    await hostPage.goto(`${targetBaseUrl}/`, { waitUntil: 'domcontentloaded' });
    await expect(hostPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
    await hostPage.getByTestId('nickname-input').fill('Minh Voice');
    await hostPage.getByTestId('create-room-btn').click();
    await expect(hostPage.getByTestId('active-room-id')).toBeVisible();

    const roomId = (await hostPage.getByTestId('active-room-id').innerText()).trim();
    expect(roomId.length).toBeGreaterThan(2);

    await guestPage.goto(`${targetBaseUrl}/${encodeURIComponent(roomId)}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(guestPage.getByText('Máy chủ đồng bộ sẵn sàng')).toBeVisible();
    await guestPage.getByTestId('nickname-input').fill('Lan Voice');
    await guestPage.getByTestId('join-room-submit').click();

    await expect(hostPage.getByTestId('online-count')).toHaveText('2');
    await expect(guestPage.getByTestId('online-count')).toHaveText('2');

    // 2. Start synced music playback + live text chat + 2-way WebRTC Voice Chat
    const demoWavUrl = `${targetBaseUrl}/demo-tracks/dem-mua-sai-gon.wav`;
    await hostPage.getByTestId('music-url-input').fill(demoWavUrl);
    await hostPage.getByTestId('play-now-btn').click();

    await expect(hostPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');
    await expect(guestPage.getByTestId('now-playing-title')).toHaveText('Đêm Mưa Sài Gòn');

    await hostPage.getByTestId('voice-join-btn').click();
    await guestPage.getByTestId('voice-join-btn').click();

    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );
    await expect(guestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 8000 }
    );

    await expect
      .poll(async () => {
        const [a, b] = await Promise.all([
          inspectVoiceAndMusicState(hostPage),
          inspectVoiceAndMusicState(guestPage),
        ]);
        return (
          !a.musicPaused &&
          !b.musicPaused &&
          a.musicCurrentTime > 0.25 &&
          b.musicCurrentTime > 0.25 &&
          a.voiceAudioPlaying &&
          b.voiceAudioPlaying &&
          a.voiceLiveRemoteTracks >= 1 &&
          b.voiceLiveRemoteTracks >= 1
        );
      })
      .toBe(true);

    // 3. Simulate mid-call WebRTC voice dropout while music & text chat continue uninterrupted
    const [beforeDropHost, beforeDropGuest] = await Promise.all([
      inspectVoiceAndMusicState(hostPage),
      inspectVoiceAndMusicState(guestPage),
    ]);

    const dropoutStartedAtMs = Date.now();
    const disruptedCount = await hostPage.evaluate(() =>
      window.__nncE2EForceActiveVoiceDropout ? window.__nncE2EForceActiveVoiceDropout() : 0
    );
    expect(disruptedCount).toBeGreaterThanOrEqual(1);

    // Send live chat messages from BOTH clients right in the middle of voice recovery
    const hostMidCallMsg = 'Voice vừa rớt mạng — đang tự kết nối lại không cần thoát!';
    const guestMidCallMsg = 'Nhạc và tin nhắn phòng nghe vẫn mượt 100%!';
    await hostPage.getByTestId('chat-input').fill(hostMidCallMsg);
    await hostPage.getByTestId('chat-send-btn').click();
    await expect(guestPage.getByTestId('chat-message-list')).toContainText(hostMidCallMsg);

    await guestPage.getByTestId('chat-input').fill(guestMidCallMsg);
    await guestPage.getByTestId('chat-send-btn').click();
    await expect(hostPage.getByTestId('chat-message-list')).toContainText(guestMidCallMsg);

    // Verify Voice Chat automatically self-heals back to data-voice-connected-peers="1" + live <audio> within <= 5000ms!
    await expect
      .poll(
        async () => {
          const [hostPeers, guestPeers, stateA, stateB] = await Promise.all([
            hostPage.getByTestId('voice-status-bar').getAttribute('data-voice-connected-peers'),
            guestPage.getByTestId('voice-status-bar').getAttribute('data-voice-connected-peers'),
            inspectVoiceAndMusicState(hostPage),
            inspectVoiceAndMusicState(guestPage),
          ]);
          return (
            hostPeers === '1' &&
            guestPeers === '1' &&
            stateA.voiceAudioPlaying &&
            stateB.voiceAudioPlaying &&
            stateA.voiceLiveRemoteTracks >= 1 &&
            stateB.voiceLiveRemoteTracks >= 1
          );
        },
        { timeout: 5000, intervals: [80, 120, 150] }
      )
      .toBe(true);

    const autoRecoveryElapsedMs = Date.now() - dropoutStartedAtMs;
    expect(autoRecoveryElapsedMs).toBeLessThanOrEqual(5000);

    await hostPage.evaluate(() => window.scrollTo(0, 0));
    await hostPage.screenshot({
      path: path.join(shotDir, '01-auto-recovered-under-5s.png'),
      fullPage: false,
    });

    // Assert music playback never stopped and kept advancing on both clients
    const [afterAutoHost, afterAutoGuest] = await Promise.all([
      inspectVoiceAndMusicState(hostPage),
      inspectVoiceAndMusicState(guestPage),
    ]);
    expect(afterAutoHost.musicPaused).toBe(false);
    expect(afterAutoGuest.musicPaused).toBe(false);
    expect(afterAutoHost.musicCurrentTime).toBeGreaterThan(beforeDropHost.musicCurrentTime + 0.2);
    expect(afterAutoGuest.musicCurrentTime).toBeGreaterThan(beforeDropGuest.musicCurrentTime + 0.2);
    expect(afterAutoHost.pcInstanceCount).toBeGreaterThan(beforeDropHost.pcInstanceCount);

    // 4. Simulate unexpected local microphone hardware 'ended' + paused remote <audio> -> self-heals via replaceTrack & auto-play
    const micEndedTriggered = await hostPage.evaluate(() => {
      const remoteEl = document.querySelector<HTMLAudioElement>(
        'audio[data-testid^="voice-peer-audio-"]'
      );
      remoteEl?.pause();
      return window.__nncE2ESimulateMicHardwareDisconnect
        ? window.__nncE2ESimulateMicHardwareDisconnect()
        : false;
    });
    expect(micEndedTriggered).toBe(true);

    await expect
      .poll(
        async () => {
          const snap = await inspectVoiceAndMusicState(hostPage);
          return snap.latestSenderTrackState === 'live' && snap.voiceAudioPlaying;
        },
        { timeout: 3000 }
      )
      .toBe(true);

    // 5. Force bounded retry exhaustion -> verify Vietnamese degraded banner + 1-tap "Kết nối lại Voice" recovery
    await hostPage.evaluate(() => {
      window.__nncE2ESetIceBlackout?.(true);
      window.__nncE2EForceActiveVoiceDropout?.();
    });

    await expect(hostPage.getByTestId('voice-degraded-banner')).toBeVisible({ timeout: 6000 });
    await expect(hostPage.getByTestId('voice-reconnect-btn')).toBeVisible();
    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '0'
    );

    await hostPage.evaluate(() => window.scrollTo(0, 0));
    await hostPage.screenshot({
      path: path.join(shotDir, '02-degraded-one-tap-reconnect.png'),
      fullPage: false,
    });

    // Verify automatic retry loop has strictly stopped after bounded attempts
    const pcsAtExhaustion = (await inspectVoiceAndMusicState(hostPage)).pcInstanceCount;
    await hostPage.waitForTimeout(700);
    const pcsAfterIdleWait = (await inspectVoiceAndMusicState(hostPage)).pcInstanceCount;
    expect(pcsAfterIdleWait).toBe(pcsAtExhaustion);

    // Lift network blackout and click 1-tap "Kết nối lại Voice" ONCE -> immediately restores 2-way voice!
    await hostPage.evaluate(() => {
      window.__nncE2ESetIceBlackout?.(false);
    });

    const oneTapStartedAtMs = Date.now();
    await hostPage.getByTestId('voice-reconnect-btn').click();

    await expect(hostPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 5000 }
    );
    await expect(guestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '1',
      { timeout: 5000 }
    );
    await expect(hostPage.getByTestId('voice-degraded-banner')).toHaveCount(0);

    await expect
      .poll(async () => {
        const [a, b] = await Promise.all([
          inspectVoiceAndMusicState(hostPage),
          inspectVoiceAndMusicState(guestPage),
        ]);
        return (
          a.voiceAudioPlaying &&
          b.voiceAudioPlaying &&
          a.voiceLiveRemoteTracks >= 1 &&
          b.voiceLiveRemoteTracks >= 1 &&
          !a.musicPaused &&
          !b.musicPaused
        );
      })
      .toBe(true);

    const oneTapElapsedMs = Date.now() - oneTapStartedAtMs;
    expect(oneTapElapsedMs).toBeLessThanOrEqual(5000);

    await hostPage.evaluate(() => window.scrollTo(0, 0));
    await hostPage.screenshot({
      path: path.join(shotDir, '03-one-tap-voice-restored.png'),
      fullPage: false,
    });

    // 6. T-26 Verification: Leaving Voice Chat ("Rời Voice") keeps music playing uninterrupted at full 100% volume (audio.volume === 1, muted === false, paused === false) with zero playback:pause emitted
    const freshTrackUrl = `${targetBaseUrl}/demo-tracks/song-bien-hoang-hon.wav`;
    await hostPage.getByTestId('music-url-input').fill(freshTrackUrl);
    await hostPage.getByTestId('play-now-btn').click();
    await expect(hostPage.getByTestId('now-playing-title')).toHaveText('Sóng Biển Hoàng Hôn');
    await expect(guestPage.getByTestId('now-playing-title')).toHaveText('Sóng Biển Hoàng Hôn');

    // Set host local music volume slider to 100%
    await hostPage.getByTestId('music-volume-slider').fill('100');
    await expect(hostPage.getByTestId('music-volume-percent')).toHaveText('100%');

    await expect
      .poll(async () => {
        const [a, b] = await Promise.all([
          inspectVoiceAndMusicState(hostPage),
          inspectVoiceAndMusicState(guestPage),
        ]);
        return (
          !a.musicPaused &&
          !b.musicPaused &&
          a.musicCurrentTime > 0.25 &&
          b.musicCurrentTime > 0.25 &&
          a.voiceAudioPlaying &&
          b.voiceAudioPlaying
        );
      })
      .toBe(true);

    // Attach pause event counters onto the active music <audio> on both clients before clicking "Rời Voice"
    for (const pg of [hostPage, guestPage]) {
      await pg.evaluate(() => {
        window.__nncE2EMusicPauseEvents = 0;
        const musicEl = document.querySelector<HTMLAudioElement>(
          'audio[data-testid="html5-audio-element"]'
        );
        musicEl?.addEventListener('pause', () => {
          window.__nncE2EMusicPauseEvents = (window.__nncE2EMusicPauseEvents ?? 0) + 1;
        });
      });
    }

    const [beforeLeaveHost, beforeLeaveGuest] = await Promise.all([
      inspectVoiceAndMusicState(hostPage),
      inspectVoiceAndMusicState(guestPage),
    ]);

    // Click "Rời Voice" during active 2-peer Voice Chat + active music playback
    await hostPage.getByTestId('voice-leave-btn').click();

    await expect(hostPage.getByTestId('voice-join-btn')).toBeVisible();
    await expect(hostPage.getByTestId('voice-leave-btn')).toHaveCount(0);
    await expect(hostPage.getByTestId('music-volume-percent')).toHaveText('100%');
    await expect(hostPage.getByTestId('ducking-active-badge')).toHaveCount(0);
    await expect(guestPage.getByTestId('voice-status-bar')).toHaveAttribute(
      'data-voice-connected-peers',
      '0',
      { timeout: 5000 }
    );

    const immediatePostLeaveHost = await inspectVoiceAndMusicState(hostPage);
    expect(immediatePostLeaveHost.musicVolume).toBe(1);
    expect(immediatePostLeaveHost.musicMuted).toBe(false);
    expect(immediatePostLeaveHost.musicPaused).toBe(false);
    expect(immediatePostLeaveHost.voiceAudioCount).toBe(0);

    // Wait past 90ms and 260ms post-settle ticks and confirm uninterrupted playback at 100% volume
    await hostPage.waitForTimeout(450);

    const [afterLeaveHost, afterLeaveGuest, hostPauseEvents, guestPauseEvents, hostMicTracksReleased] =
      await Promise.all([
        inspectVoiceAndMusicState(hostPage),
        inspectVoiceAndMusicState(guestPage),
        hostPage.evaluate(() => window.__nncE2EMusicPauseEvents ?? 0),
        guestPage.evaluate(() => window.__nncE2EMusicPauseEvents ?? 0),
        hostPage.evaluate(() => {
          const streams = window.__nncE2ELocalStreams ?? [];
          const latest = streams[streams.length - 1];
          if (!latest) return false;
          const tracks = latest.getAudioTracks();
          return (
            tracks.length > 0 &&
            tracks.every((t) => t.readyState === 'ended' && t.enabled === false)
          );
        }),
      ]);

    expect(afterLeaveHost.musicVolume).toBe(1);
    expect(afterLeaveHost.musicMuted).toBe(false);
    expect(afterLeaveHost.musicPaused).toBe(false);
    expect(afterLeaveHost.musicCurrentTime).toBeGreaterThan(
      beforeLeaveHost.musicCurrentTime + 0.25
    );
    expect(afterLeaveGuest.musicPaused).toBe(false);
    expect(afterLeaveGuest.musicCurrentTime).toBeGreaterThan(
      beforeLeaveGuest.musicCurrentTime + 0.25
    );
    expect(hostPauseEvents).toBe(0);
    expect(guestPauseEvents).toBe(0);
    expect(hostMicTracksReleased).toBe(true);
    await expect(hostPage.getByTestId('play-pause-btn')).toHaveAttribute('aria-label', 'Tạm dừng');
    await expect(guestPage.getByTestId('play-pause-btn')).toHaveAttribute('aria-label', 'Tạm dừng');

    await hostPage.evaluate(() => window.scrollTo(0, 0));
    await hostPage.screenshot({
      path: path.join(shotDir, '04-voice-leave-full-music-volume.png'),
      fullPage: false,
    });

    // Save structured E2E timing summary for evidence audit
    fs.writeFileSync(
      path.join(shotDir, 'voice-recovery-e2e-summary.json'),
      JSON.stringify(
        {
          roomId,
          autoRecoveryElapsedMs,
          oneTapElapsedMs,
          pcsAtExhaustion,
          pcsAfterIdleWait,
          voiceLeaveVolumeRecovery: {
            postLeaveVolume: afterLeaveHost.musicVolume,
            postLeaveMuted: afterLeaveHost.musicMuted,
            postLeavePaused: afterLeaveHost.musicPaused,
            timeBeforeLeaveSec: Number(beforeLeaveHost.musicCurrentTime.toFixed(3)),
            timeAfterLeaveSec: Number(afterLeaveHost.musicCurrentTime.toFixed(3)),
            hostMusicPauseEvents: hostPauseEvents,
            guestMusicPauseEvents: guestPauseEvents,
            hostMicTracksReleased,
          },
          consoleErrorsCount: consoleErrors.length,
          pageErrorsCount: pageErrors.length,
        },
        null,
        2
      ),
      'utf8'
    );

    appendErrorsToVerifyMetricsIfPresent(consoleErrors, pageErrors);
    expect(pageErrors, `Unexpected pageerror(s):\n${pageErrors.join('\n')}`).toEqual([]);
    expect(consoleErrors, `Unexpected console.error(s):\n${consoleErrors.join('\n')}`).toEqual([]);
  } finally {
    await contextA.close();
    await contextB.close();
    await dedicatedBrowser.close();
  }
});
