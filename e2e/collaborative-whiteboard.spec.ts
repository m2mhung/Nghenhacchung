import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

import path from 'node:path';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import type { LocalWebRtcSignalPacket } from '../src/client/transport/p2pSocketAdapter.js';
import { createAppServer, type AppServerInstance } from '../src/server/index.js';
import {
  createVercelStatelessServer,
  type StatelessVercelServerInstance,
} from './vercelStatelessServer.js';

async function wireStatelessWebRtcSignalRelay(
  contexts: BrowserContext[],
  getPages: () => Page[]
): Promise<void> {
  for (const ctx of contexts) {
    await ctx.exposeBinding(
      '__nncLocalP2PSignalSend',
      (_source, packet: LocalWebRtcSignalPacket) => {
        for (const targetPage of getPages()) {
          if (targetPage.isClosed()) continue;
          void targetPage
            .evaluate((pkt) => {
              window.__nncLocalP2PSignalReceive?.(pkt);
            }, packet)
            .catch(() => {
              // ignore transient navigation/close
            });
        }
      }
    );
  }
}

let ephemeralStatefulServer: AppServerInstance | null = null;
let ephemeralServerlessServer: StatelessVercelServerInstance | null = null;
let ephemeralTempDir: string | null = null;
let statefulBaseUrl = process.env.VERIFY_UI_BASE_URL ?? '';
let serverlessBaseUrl = process.env.VERIFY_UI_SERVERLESS_URL ?? '';

test.beforeAll(async () => {
  if (statefulBaseUrl && serverlessBaseUrl) {
    return;
  }

  const rootDir = process.cwd();
  const clientDistDir = path.resolve(rootDir, 'dist', 'client');

  {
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

  ephemeralTempDir = fs.mkdtempSync(path.join(rootDir, 'nnc-whiteboard-e2e-'));

  if (!statefulBaseUrl) {
    ephemeralStatefulServer = createAppServer({
      uploadsDir: path.join(ephemeralTempDir, 'uploads'),
      demoTracksDir: path.join(ephemeralTempDir, 'demo-tracks'),
      clientDistDir,
    });
    const startedStateful = await ephemeralStatefulServer.start(0, '127.0.0.1');
    statefulBaseUrl = startedStateful.url;
  }

  if (!serverlessBaseUrl) {
    ephemeralServerlessServer = createVercelStatelessServer({ clientDistDir });
    const startedServerless = await ephemeralServerlessServer.start(0, '127.0.0.1');
    serverlessBaseUrl = startedServerless.url;
  }
});

test.afterAll(async () => {
  if (ephemeralStatefulServer) {
    await ephemeralStatefulServer.close();
    ephemeralStatefulServer = null;
  }
  if (ephemeralServerlessServer) {
    await ephemeralServerlessServer.close();
    ephemeralServerlessServer = null;
  }
  if (ephemeralTempDir && fs.existsSync(ephemeralTempDir)) {
    fs.rmSync(ephemeralTempDir, { recursive: true, force: true });
    ephemeralTempDir = null;
  }
});
