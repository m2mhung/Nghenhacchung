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
  '01-landing.png',
  '02-host-playing-synced.png',
  '03-guest-synced-and-chat.png',
  '04-voice-webrtc-connected.png',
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

async function buildProductionClient() {
  if (process.platform === 'win32') {
    await runStepCommand('Building production client (npm run build)', 'cmd.exe', [
      '/d',
      '/s',
      '/c',
      'npm run build',
    ]);
  } else {
    await runStepCommand('Building production client (npm run build)', 'npm', ['run', 'build']);
  }

  const indexHtmlPath = path.resolve(ROOT_DIR, 'dist', 'client', 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Expected built SPA at ${indexHtmlPath}, but file was not found.`);
  }
}

function prepareCleanScreenshotDir() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  for (const name of EXPECTED_SCREENSHOTS) {
    const filePath = path.join(SCREENSHOT_DIR, name);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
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
  let server = null;
  let unregisterTsx = null;

  try {
    // 1. Ensure Chromium is cached
    const chromiumBinary = await ensureChromiumInstalled();
    console.log(`[verify:ui] ✓ Chromium ready: ${chromiumBinary}`);

    // 2. Build production client
    await buildProductionClient();

    // 3. Boot real Express + Socket.IO server on dynamic ephemeral port with isolated temp dirs
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-verify-ui-'));
    const tempUploadsDir = path.join(tempDir, 'uploads');
    const tempDemoTracksDir = path.join(tempDir, 'demo-tracks');
    const metricsFilePath = path.join(tempDir, 'verify-metrics.json');
    const clientDistDir = path.resolve(ROOT_DIR, 'dist', 'client');

    unregisterTsx = register();
    const { createAppServer } = await import('../src/server/index.ts');
    server = createAppServer({
      uploadsDir: tempUploadsDir,
      demoTracksDir: tempDemoTracksDir,
      clientDistDir,
    });

    const { port, url: baseUrl } = await server.start(0, '127.0.0.1');
    console.log(`[verify:ui] ✓ Real server booted on ${baseUrl} (isolated temp dir: ${tempDir})`);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    if (!healthRes.ok) {
      throw new Error(`Health check failed with HTTP ${healthRes.status}`);
    }
    const healthJson = await healthRes.json();
    if (!healthJson?.ok) {
      throw new Error('Health check payload did not report ok: true');
    }

    // 4. Prepare screenshot output directory & execute 2-browser Playwright verification
    prepareCleanScreenshotDir();

    const playwrightTestCli = path.resolve(
      ROOT_DIR,
      'node_modules',
      '@playwright',
      'test',
      'cli.js'
    );
    await runStepCommand(
      'Running 2-Browser Chromium Playwright E2E Suite (Host "Minh" + Guest "Lan")',
      process.execPath,
      [playwrightTestCli, 'test', '--config=playwright.config.ts'],
      {
        VERIFY_UI_BASE_URL: baseUrl,
        VERIFY_UI_OUTPUT_DIR: SCREENSHOT_DIR,
        VERIFY_UI_METRICS_FILE: metricsFilePath,
      }
    );

    // 5. Validate zero console/page errors & 4 non-empty PNG screenshots
    const verifiedPngs = verifyPngScreenshots();

    if (!fs.existsSync(metricsFilePath)) {
      throw new Error('Playwright verification did not produce telemetry metrics file.');
    }
    const metrics = JSON.parse(fs.readFileSync(metricsFilePath, 'utf8'));

    if ((metrics.consoleErrors?.length ?? 0) > 0 || (metrics.pageErrors?.length ?? 0) > 0) {
      throw new Error(
        `Browser runtime errors detected (consoleErrors=${metrics.consoleErrors?.length ?? 0}, pageErrors=${metrics.pageErrors?.length ?? 0})`
      );
    }

    const totalElapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(2);

    console.log('\n====================================================================');
    console.log('  NGHENHACCHUNG — REAL-APP 2-BROWSER UI VERIFICATION REPORT (PASS)');
    console.log('====================================================================');
    console.log(`  Server URL        : ${baseUrl} (ephemeral port ${port})`);
    console.log(`  Room & Join       : #${metrics.roomId} (Host online=${metrics.onlineCountHost}, Guest online=${metrics.onlineCountGuest})`);
    console.log(
      `  Initial WAV Sync  : Host=${metrics.initialSync.hostTimeSec}s, Guest=${metrics.initialSync.guestTimeSec}s, Drift=${metrics.initialSync.driftSec}s (< 1.0s)`
    );
    console.log(
      `  Seek -> 8s Sync   : Host=${metrics.seekSync.hostTimeSec}s, Guest=${metrics.seekSync.guestTimeSec}s (>= 7.3s in ${metrics.seekSync.elapsedMs}ms, Drift=${metrics.seekSync.driftSec}s)`
    );
    console.log(`  YouTube Queue     : Synced on both browsers (1 queued item)`);
    console.log(
      `  Chat & Reaction   : "${metrics.chatVerified.hostSent}" <-> "${metrics.chatVerified.guestReplied}" + ${metrics.chatVerified.reactionEmoji}`
    );
    console.log(
      `  WebRTC P2P Voice  : Host peers=${metrics.voiceWebRtc.hostConnectedPeers}, Guest peers=${metrics.voiceWebRtc.guestConnectedPeers} (${metrics.voiceWebRtc.connectElapsedMs}ms), Minh mute synced=${metrics.voiceWebRtc.minhMutedOnGuest}`
    );
    console.log(
      `  Runtime Errors    : console.error=${metrics.consoleErrors.length}, pageerror=${metrics.pageErrors.length}`
    );
    console.log('  Screenshots       :');
    for (const shot of verifiedPngs) {
      console.log(`    - ${shot.relPath} (${(shot.bytes / 1024).toFixed(1)} KB)`);
    }
    console.log(`  Total Duration    : ${totalElapsedSec}s`);
    console.log('====================================================================\n');
  } finally {
    if (server) {
      try {
        await server.close();
      } catch (closeErr) {
        console.error('[verify:ui] Warning while closing server:', closeErr);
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
    console.error('\n[verify:ui] ✗ VERIFICATION FAILED:', err instanceof Error ? err.stack ?? err.message : err);
    process.exit(1);
  });
