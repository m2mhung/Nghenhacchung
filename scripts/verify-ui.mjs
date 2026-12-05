import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SCREENSHOT_DIR = path.resolve(ROOT_DIR, 'test-results', 'verify-ui');
const EXPECTED_SCREENSHOTS = [
  '01-desktop-host-room.png',
  '02-mobile-guest-player-tab.png',
  '03-mobile-guest-comms-voice-tab.png',
  '04-android-guest-synced.png',
  '05-p2p-serverless-file-share.png',
  '06-m5-roles-library-pwa.png',
  '07-mobile-unread-chat-badge.png',
];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function runStepCommand(label, command, args, extraEnv = {}) {
  console.log(`\n[verify:ui] ▶ ${label}...`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...extraEnv,
      },
    });
    child.on('error', (err) => {
      reject(new Error(`${label} failed to spawn: ${err.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`${label} exited with code ${String(code)}`));
      } else {
        resolve();
      }
    });
  });
}

async function ensureChromiumInstalled() {
  const { chromium } = await import('playwright');
  let execPath = '';
  try {
    execPath = chromium.executablePath();
  } catch {
    execPath = '';
  }

  if (execPath && fs.existsSync(execPath)) {
    return execPath;
  }

  const playwrightCli = path.resolve(ROOT_DIR, 'node_modules', 'playwright', 'cli.js');
  await runStepCommand('Installing Playwright Chromium browser', process.execPath, [
    playwrightCli,
    'install',
    'chromium',
  ]);

  const installedPath = chromium.executablePath();
  if (!installedPath || !fs.existsSync(installedPath)) {
    throw new Error('Playwright Chromium executable still missing after installation.');
  }
  return installedPath;
}

async function buildProductionBundle() {
  if (process.platform === 'win32') {
    await runStepCommand('Building production bundle & static demo WAVs (npm run build)', 'cmd.exe', [
      '/d',
      '/s',
      '/c',
      'npm run build',
    ]);
  } else {
    await runStepCommand('Building production bundle & static demo WAVs (npm run build)', 'npm', [
      'run',
      'build',
    ]);
  }
}

function prepareCleanScreenshotDir() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  for (const entry of fs.readdirSync(SCREENSHOT_DIR)) {
    if (entry.toLowerCase().endsWith('.png')) {
      try {
        fs.unlinkSync(path.join(SCREENSHOT_DIR, entry));
      } catch {
        // ignore transient file locks
      }
    }
  }
}

function verifyPngScreenshots() {
  const verified = [];
  for (const name of EXPECTED_SCREENSHOTS) {
    const fullPath = path.join(SCREENSHOT_DIR, name);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Required screenshot was not generated: ${fullPath}`);
    }
    const stat = fs.statSync(fullPath);
    if (stat.size <= 2048) {
      throw new Error(`Screenshot ${name} is unexpectedly small (${stat.size} bytes).`);
    }
    const fd = fs.openSync(fullPath, 'r');
    const header = Buffer.alloc(8);
    try {
      fs.readSync(fd, header, 0, 8, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!header.equals(PNG_SIGNATURE)) {
      throw new Error(`Screenshot ${name} does not have a valid PNG header.`);
    }
    verified.push({
      name,
      relPath: path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/'),
      bytes: stat.size,
    });
  }
  return verified;
}

async function main() {
  const startedAtMs = Date.now();
  let tempDir = null;
  let statefulServer = null;
  let serverlessServer = null;
  let unregisterTsx = null;

  try {
    // 1. Ensure Chromium is cached
    const chromiumBinary = await ensureChromiumInstalled();
    console.log(`[verify:ui] ✓ Chromium ready: ${chromiumBinary}`);

    // 2. Build production client + static demo WAV tracks
    await buildProductionBundle();

    // 3. Register tsx loader & validate Vercel Serverless deploy readiness (vercel.json + api/*.ts + dist/client/demo-tracks/*.wav)
    unregisterTsx = register();
    const { verifyVercelDeployReadiness, createVercelStatelessServer } = await import(
      '../e2e/vercelStatelessServer.ts'
    );
    const vercelReadiness = verifyVercelDeployReadiness(ROOT_DIR);
    console.log(
      `[verify:ui] ✓ Vercel Serverless ready: fluid=${vercelReadiness.fluidEnabled}, functions=[${vercelReadiness.apiFunctionsVerified.join(', ')}], demoWAVs=${vercelReadiness.staticDemoWavFiles.length}`
    );

    // 4. Boot real Express + Socket.IO server (Scenario 1) AND Stateless Vercel HTTP server (Scenario 2)
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-verify-ui-'));
    const tempUploadsDir = path.join(tempDir, 'uploads');
    const tempDemoTracksDir = path.join(tempDir, 'demo-tracks');
    const metricsFilePath = path.join(tempDir, 'verify-metrics.json');
    const clientDistDir = path.resolve(ROOT_DIR, 'dist', 'client');

    const { createAppServer } = await import('../src/server/index.ts');
    statefulServer = createAppServer({
      uploadsDir: tempUploadsDir,
      demoTracksDir: tempDemoTracksDir,
      clientDistDir,
    });
    const { port: statefulPort, url: baseUrl } = await statefulServer.start(0, '127.0.0.1');

    serverlessServer = createVercelStatelessServer({ clientDistDir });
    const { port: serverlessPort, url: serverlessUrl } = await serverlessServer.start(0, '127.0.0.1');

    console.log(`[verify:ui] ✓ Stateful Express+Socket.IO server booted on ${baseUrl}`);
    console.log(
      `[verify:ui] ✓ Stateless Vercel Fluid Compute server booted on ${serverlessUrl} (0 Socket.IO)`
    );

    const [healthStatefulRes, healthServerlessRes] = await Promise.all([
      fetch(`${baseUrl}/api/health`),
      fetch(`${serverlessUrl}/api/health`),
    ]);
    if (!healthStatefulRes.ok || !healthServerlessRes.ok) {
      throw new Error('Server health checks failed before Playwright run.');
    }
    const serverlessHealthJson = await healthServerlessRes.json();
    if (serverlessHealthJson?.mode !== 'serverless' || serverlessHealthJson?.transport !== 'p2p') {
      throw new Error(
        `Unexpected serverless /api/health payload: ${JSON.stringify(serverlessHealthJson)}`
      );
    }

    // 5. Prepare clean screenshot directory & run Cross-Platform + P2P Serverless Playwright E2E suite
    prepareCleanScreenshotDir();

    const playwrightTestCli = path.resolve(
      ROOT_DIR,
      'node_modules',
      '@playwright',
      'test',
      'cli.js'
    );
    await runStepCommand(
      'Running Cross-Platform (Desktop + Mobile iOS/Android) & Vercel Serverless P2P E2E Suite',
      process.execPath,
      [playwrightTestCli, 'test', '--config=playwright.config.ts'],
      {
        VERIFY_UI_BASE_URL: baseUrl,
        VERIFY_UI_SERVERLESS_URL: serverlessUrl,
        VERIFY_UI_OUTPUT_DIR: SCREENSHOT_DIR,
        VERIFY_UI_METRICS_FILE: metricsFilePath,
      }
    );

    // 6. Verify PNG screenshots, zero Socket.IO hits on stateless server, and zero console/page errors
    const verifiedPngs = verifyPngScreenshots();

    if (serverlessServer.socketIoRequestsCount() !== 0) {
      throw new Error(
        `Expected 0 /socket.io requests on stateless Vercel server, got ${serverlessServer.socketIoRequestsCount()}`
      );
    }

    if (!fs.existsSync(metricsFilePath)) {
      throw new Error('Playwright verification did not produce telemetry metrics file.');
    }
    const metrics = JSON.parse(fs.readFileSync(metricsFilePath, 'utf8'));

    if ((metrics.consoleErrors?.length ?? 0) > 0 || (metrics.pageErrors?.length ?? 0) > 0) {
      throw new Error(
        `Browser runtime errors detected (consoleErrors=${metrics.consoleErrors?.length ?? 0}, pageErrors=${metrics.pageErrors?.length ?? 0})`
      );
    }

    if (!metrics.scenario1 || !metrics.scenario2 || !metrics.scenario3) {
      throw new Error('Telemetry metrics missing Scenario 1, Scenario 2, or Scenario 3 results.');
    }

    const s1 = metrics.scenario1;
    const s2 = metrics.scenario2;
    const s3 = metrics.scenario3;
    const totalElapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(2);

    console.log('\n==========================================================================');
    console.log('  NGHENHACCHUNG — CROSS-PLATFORM & VERCEL P2P E2E VERIFICATION (PASS)');
    console.log('==========================================================================');
    console.log('  [Vercel Serverless Static & Runtime Gate]');
    console.log(
      `    vercel.json       : fluid=${vercelReadiness.fluidEnabled}, output=${vercelReadiness.outputDirectory}`
    );
    console.log(`    api/*.ts          : ${vercelReadiness.apiFunctionsVerified.join(', ')}`);
    console.log(
      `    dist demo WAVs    : ${vercelReadiness.staticDemoWavFiles.map((w) => `${w.filename} (${Math.round(w.bytes / 1024)}KB)`).join(', ')}`
    );
    console.log('');
    console.log(`  [Scenario 1 — Desktop + Mobile (iOS Safari & Android Chrome) @ :${statefulPort}]`);
    console.log(
      `    Endpoints         : Desktop(${s1.desktopViewport}) + iPhone(${s1.iphoneViewport}) + Android(${s1.androidViewport})`
    );
    console.log(
      `    Smart Tab Audio   : Desktop share-btn=${s1.desktopHasShareTabBtn}, iPhone note=${s1.mobileHasTabAudioNote}, Android note=${s1.androidHasTabAudioNote}`
    );
    console.log(
      `    WAV Play & Seek   : Initial drift=${s1.initialSync.driftSec}s (<1s) | Seek->8s drift=${s1.seekSync.driftSec}s (${s1.seekSync.elapsedMs}ms) | Android live-join drift=${s1.androidLiveJoinSync.driftSec}s`
    );
    console.log(
      `    Zero-Unmount Tabs : Audio never paused=${s1.mobileTabSwitchPreserved.audioNeverPaused} (${s1.mobileTabSwitchPreserved.timeBeforeSwitchSec}s -> ${s1.mobileTabSwitchPreserved.timeAfterRoundtripSec}s), Voice peers=${s1.mobileTabSwitchPreserved.voicePeersMaintained}`
    );
    console.log(
      `    Voice & Chat      : Host peers=${s1.voiceWebRtc.hostConnectedPeers}, Mobile peers=${s1.voiceWebRtc.mobileConnectedPeers} (${s1.voiceWebRtc.connectElapsedMs}ms), Mute synced=${s1.voiceWebRtc.minhMutedOnMobile}, Unread badge="${s1.chatVerified.unreadBadgeShownCount}"->0, Reaction=${s1.chatVerified.reactionEmoji}`
    );
    console.log('');
    console.log(`  [Scenario 2 — Serverless P2P Mode (?transport=p2p-local) @ :${serverlessPort}]`);
    console.log(
      `    Stateless Server  : mode=${s2.healthMode}, transport=${s2.healthTransport}, /socket.io requests=0`
    );
    console.log(
      `    P2P Demo WAV Sync : Play drift=${s2.demoWavSync.driftSec}s (<1s) | Seek->7s drift=${s2.seekSync.driftSec}s | P2P Voice peers=${s2.p2pVoiceConnectedPeers.host}/${s2.p2pVoiceConnectedPeers.guest} | P2P Unread badge="${s2.p2pMobileUnreadBadge.badgeShownCount}"->0 (audioNeverPaused=${s2.p2pMobileUnreadBadge.audioNeverPaused})`
    );
    console.log(
      `    64KB File Share   : ${s2.uploadedWavFileShare.fileName} (${Math.round(s2.uploadedWavFileShare.fileBytes / 1024)}KB, ${s2.uploadedWavFileShare.expectedChunks64KB} chunks) -> Guest RTCDataChannel rx=${Math.round(s2.uploadedWavFileShare.guestDataChannelBytesReceived / 1024)}KB (${s2.uploadedWavFileShare.guestDataChannelMessagesReceived} msgs), isolated blob:=${s2.uploadedWavFileShare.isolatedBlobUrls}, play drift=${s2.uploadedWavFileShare.driftSec}s`
    );
    console.log('');
    console.log(`  [Scenario 3 — M5 3-User NTP Sync, Roles/Lock, Library & PWA @ :${statefulPort}]`);
    console.log(
      `    3-User Sync Lock  : Minh=${s3.threeUserSync.minhTimeSec}s, Lan=${s3.threeUserSync.lanTimeSec}s, Hùng=${s3.threeUserSync.hungTimeSec}s | maxDrift=${s3.threeUserSync.maxPairwiseDriftSec}s (<0.6s) | Tier-2 smooth rate=${s3.threeUserSync.smoothTier2RateObserved}x`
    );
    console.log(
      `    Roles & Lock      : Minh=${s3.rolesAndPermissions.minhRole}, Lan=${s3.rolesAndPermissions.lanPromotedRole}, Hùng=${s3.rolesAndPermissions.hungRole} | mode="${s3.rolesAndPermissions.lockedModeLabel}" (Hùng blocked=${s3.rolesAndPermissions.hungBlockedWhenLocked}, Lan DJ allowed=${s3.rolesAndPermissions.lanAllowedAsDj})`
    );
    console.log(
      `    Chọn bởi & Library: ${s3.chosenByVerified.nowPlaying} / ${s3.chosenByVerified.queueItem} | Reload stats="${s3.libraryAndPwa.playCountBeforeReload}" -> "${s3.libraryAndPwa.playCountAfterReload}" | PWA standalone=${s3.libraryAndPwa.manifestStandalone}, iOS guide=${s3.libraryAndPwa.iosInstallGuideOpened}`
    );
    console.log('');
    console.log(
      `  Runtime Errors      : console.error=${metrics.consoleErrors.length}, pageerror=${metrics.pageErrors.length}`
    );
    console.log('  Screenshots         :');
    for (const shot of verifiedPngs) {
      console.log(`    - ${shot.relPath} (${(shot.bytes / 1024).toFixed(1)} KB)`);
    }
    console.log(`  Total Duration      : ${totalElapsedSec}s`);
    console.log('==========================================================================\n');
  } finally {
    if (statefulServer) {
      try {
        await statefulServer.close();
      } catch (closeErr) {
        console.error('[verify:ui] Warning while closing stateful server:', closeErr);
      }
    }
    if (serverlessServer) {
      try {
        await serverlessServer.close();
      } catch (closeErr) {
        console.error('[verify:ui] Warning while closing serverless server:', closeErr);
      }
    }
    if (unregisterTsx) {
      try {
        unregisterTsx();
      } catch {
        // ignore
      }
    }
    if (tempDir && fs.existsSync(tempDir)) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore Windows transient file lock cleanup
      }
    }
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error(
      '\n[verify:ui] ✗ VERIFICATION FAILED:',
      err instanceof Error ? err.stack ?? err.message : err
    );
    process.exit(1);
  });
