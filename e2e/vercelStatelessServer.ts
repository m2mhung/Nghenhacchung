import { GET as getSoundCloudAudio } from '../api/soundcloud-audio.js';
import type { SoundCloudAudioStreamOptions } from '../src/server/soundCloudAudioStream.js';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { GET as getDemoTracks } from '../api/demo-tracks.js';
import { GET as getHealth } from '../api/health.js';
import { GET as getProxyAudio } from '../api/proxy-audio.js';
import { POST as postResolveLink } from '../api/resolve-link.js';
import { POST as postResolvePlaylist } from '../api/resolve-playlist.js';
import { POST as postRooms } from '../api/rooms.js';
import { GET as getYouTubeAudio } from '../api/youtube-audio.js';
import type { YouTubeAudioStreamOptions } from '../src/server/youtubeAudioStream.js';

export interface VercelReadinessSummary {
  vercelJsonValid: boolean;
  fluidEnabled: boolean;
  outputDirectory: string;
  apiFunctionsVerified: string[];
  staticDemoWavFiles: Array<{ filename: string; bytes: number }>;
}

const EXPECTED_API_FUNCTIONS: Array<{ relPath: string; method: 'GET' | 'POST' }> = [
  { relPath: 'api/health.ts', method: 'GET' },
  { relPath: 'api/demo-tracks.ts', method: 'GET' },
  { relPath: 'api/rooms.ts', method: 'POST' },
  { relPath: 'api/resolve-link.ts', method: 'POST' },
  { relPath: 'api/resolve-playlist.ts', method: 'POST' },
  { relPath: 'api/proxy-audio.ts', method: 'GET' },
  { relPath: 'api/soundcloud-audio.ts', method: 'GET' },
  { relPath: 'api/youtube-audio.ts', method: 'GET' },
];

const EXPECTED_STATIC_DEMO_WAVS = [
  'dem-mua-sai-gon.wav',
  'lofi-chieu-cuoi-tuan.wav',
  'song-bien-hoang-hon.wav',
];

export function verifyVercelDeployReadiness(rootDir: string): VercelReadinessSummary {
  const vercelJsonPath = path.join(rootDir, 'vercel.json');
  if (!fs.existsSync(vercelJsonPath)) {
    throw new Error(`Missing vercel.json at ${vercelJsonPath}`);
  }

  const vercelConfig = JSON.parse(fs.readFileSync(vercelJsonPath, 'utf8')) as {
    fluid?: boolean;
    buildCommand?: string;
    outputDirectory?: string;
    rewrites?: Array<{ source?: string; destination?: string }>;
  };

  if (vercelConfig.buildCommand !== 'npm run build') {
    throw new Error(
      `vercel.json buildCommand must be "npm run build", got "${String(vercelConfig.buildCommand)}"`
    );
  }
  if (vercelConfig.outputDirectory !== 'dist/client') {
    throw new Error(
      `vercel.json outputDirectory must be "dist/client", got "${String(vercelConfig.outputDirectory)}"`
    );
  }

  const expectedRewriteSource =
    '/((?!api/|demo-tracks/|assets/|icons/|sw\\.js$|manifest\\.webmanifest$|.*\\.wav$).*)';
  const hasSpaRewrite =
    Array.isArray(vercelConfig.rewrites) &&
    vercelConfig.rewrites.some(
      (r) => r.source === expectedRewriteSource && r.destination === '/index.html'
    );
  if (!hasSpaRewrite) {
    throw new Error(
      'vercel.json is missing required SPA rewrite rule excluding /api/, /demo-tracks/, /assets/, /icons/, /sw.js, /manifest.webmanifest, and /*.wav.'
    );
  }

  const verifiedApiFiles: string[] = [];
  for (const fnSpec of EXPECTED_API_FUNCTIONS) {
    const absPath = path.join(rootDir, fnSpec.relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing Vercel serverless function: ${fnSpec.relPath}`);
    }
    const src = fs.readFileSync(absPath, 'utf8');
    const methodRegex = new RegExp(`export\\s+async\\s+function\\s+${fnSpec.method}\\b`);
    if (!methodRegex.test(src)) {
      throw new Error(
        `${fnSpec.relPath} must export named async function ${fnSpec.method}(request: Request)`
      );
    }
    if (/export\s+default\s+function/.test(src)) {
      throw new Error(`${fnSpec.relPath} must not use legacy default function export.`);
    }
    if (/runtime\s*[=:]\s*['"]edge['"]/.test(src)) {
      throw new Error(`${fnSpec.relPath} must use Node.js runtime, not Edge runtime.`);
    }
    if (/from\s+['"](express|multer)['"]/.test(src)) {
      throw new Error(`${fnSpec.relPath} must not import stateful Express/Multer modules.`);
    }
    if (/writeFile(Sync)?\(|fs\.writeFile/.test(src)) {
      throw new Error(`${fnSpec.relPath} must not write to ephemeral serverless disk.`);
    }
    verifiedApiFiles.push(`${fnSpec.relPath} (${fnSpec.method})`);
  }

  const clientDistDir = path.join(rootDir, 'dist', 'client');
  const indexHtmlPath = path.join(clientDistDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath) || fs.statSync(indexHtmlPath).size < 128) {
    throw new Error(`Built SPA entry missing or empty at ${indexHtmlPath}`);
  }

  const demoWavs: Array<{ filename: string; bytes: number }> = [];
  for (const wavName of EXPECTED_STATIC_DEMO_WAVS) {
    const wavPath = path.join(clientDistDir, 'demo-tracks', wavName);
    if (!fs.existsSync(wavPath)) {
      throw new Error(`Missing built static demo track for Vercel CDN: ${wavPath}`);
    }
    const stat = fs.statSync(wavPath);
    if (stat.size < 100_000) {
      throw new Error(`Static demo WAV ${wavName} is unexpectedly small (${stat.size} bytes)`);
    }
    const header = Buffer.alloc(12);
    const fd = fs.openSync(wavPath, 'r');
    try {
      fs.readSync(fd, header, 0, 12, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error(`Static demo WAV ${wavName} does not have a valid RIFF/WAVE header.`);
    }
    demoWavs.push({ filename: wavName, bytes: stat.size });
  }

  return {
    vercelJsonValid: true,
    fluidEnabled: Boolean(vercelConfig.fluid),
    outputDirectory: vercelConfig.outputDirectory,
    apiFunctionsVerified: verifiedApiFiles,
    staticDemoWavFiles: demoWavs,
  };
}

const MIME_BY_EXT: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

async function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

async function toWebRequest(req: http.IncomingMessage, baseOrigin: string): Promise<Request> {
  const method = (req.method ?? 'GET').toUpperCase();
  const fullUrl = new URL(req.url ?? '/', baseOrigin).toString();
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else if (typeof v === 'string') {
      headers.set(k, v);
    }
  }

  const abortController = new AbortController();
  req.on('close', () => {
    if (!req.complete) {
      abortController.abort();
    }
  });

  if (method === 'GET' || method === 'HEAD') {
    return new Request(fullUrl, {
      method,
      headers,
      signal: abortController.signal,
    });
  }

  const bodyBuf = await readIncomingBody(req);
  return new Request(fullUrl, {
    method,
    headers,
    body: new Uint8Array(bodyBuf),
    signal: abortController.signal,
  });
}

async function writeWebResponse(webRes: Response, res: http.ServerResponse): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });

  if (!webRes.body) {
    res.end();
    return;
  }

  const nodeStream = Readable.fromWeb(webRes.body as unknown as WebReadableStream);
  await new Promise<void>((resolve, reject) => {
    nodeStream.on('error', reject);
    res.on('close', resolve);
    res.on('finish', resolve);
    nodeStream.pipe(res);
  });
}

function serveStaticFileWithRange(
  filePath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [startStr, endStr] = rangeHeader.slice('bytes='.length).split('-');
    const start = Number(startStr);
    const end = endStr ? Math.min(Number(endStr), stat.size - 1) : stat.size - 1;

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.end();
      return;
    }

    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', String(stat.size));
  fs.createReadStream(filePath).pipe(res);
}

export interface StatelessVercelServerInstance {
  httpServer: http.Server;
  socketIoRequestsCount: () => number;
  apiInvocationCounts: Record<string, number>;
  start: (port?: number, host?: string) => Promise<{ port: number; url: string }>;
  close: () => Promise<void>;
}

/**
 * Boots a 100% stateless Vercel Fluid Compute simulation server:
 * - Mounts ONLY `api/*.ts` Web Request/Response functions + static `dist/client` CDN files + `vercel.json` SPA fallback.
 * - Contains ZERO Socket.IO server and ZERO in-memory RoomStore!
 */
export function createVercelStatelessServer(options: {
  clientDistDir: string;
  soundCloudAudioOptions?: SoundCloudAudioStreamOptions;
  youtubeAudioOptions?: YouTubeAudioStreamOptions;
}): StatelessVercelServerInstance {
  const { clientDistDir, youtubeAudioOptions, soundCloudAudioOptions } = options;
  let socketIoAttempts = 0;
  const apiInvocationCounts: Record<string, number> = {
    health: 0,
    demoTracks: 0,
    rooms: 0,
    resolveLink: 0,
    resolvePlaylist: 0,
    proxyAudio: 0,
    youtubeAudio: 0,
    soundCloudAudio: 0,
  };

  let baseOrigin = 'http://127.0.0.1:0';

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      try {
        const parsedUrl = new URL(req.url ?? '/', baseOrigin);
        const pathname = decodeURIComponent(parsedUrl.pathname);
        const method = (req.method ?? 'GET').toUpperCase();

        if (pathname.startsWith('/socket.io')) {
          socketIoAttempts += 1;
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: 'Serverless mode has no Socket.IO endpoint.' }));
          return;
        }

        // Stateless Vercel Serverless API Routes
        if (pathname === '/api/health' && method === 'GET') {
          apiInvocationCounts.health += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await getHealth(webReq), res);
          return;
        }
        if (pathname === '/api/demo-tracks' && method === 'GET') {
          apiInvocationCounts.demoTracks += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await getDemoTracks(webReq), res);
          return;
        }
        if (pathname === '/api/rooms' && method === 'POST') {
          apiInvocationCounts.rooms += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await postRooms(webReq), res);
          return;
        }
        if (pathname === '/api/resolve-link' && method === 'POST') {
          apiInvocationCounts.resolveLink += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await postResolveLink(webReq), res);
          return;
        }
        if (pathname === '/api/resolve-playlist' && method === 'POST') {
          apiInvocationCounts.resolvePlaylist += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await postResolvePlaylist(webReq), res);
          return;
        }
        if (pathname === '/api/proxy-audio' && method === 'GET') {
          apiInvocationCounts.proxyAudio += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await getProxyAudio(webReq), res);
          return;
        }
        if (pathname === '/api/soundcloud-audio' && method === 'GET') {
          apiInvocationCounts.soundCloudAudio += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await getSoundCloudAudio(webReq, soundCloudAudioOptions), res);
          return;
        }

        if (pathname === '/api/youtube-audio' && method === 'GET') {
          apiInvocationCounts.youtubeAudio += 1;
          const webReq = await toWebRequest(req, baseOrigin);
          await writeWebResponse(await getYouTubeAudio(webReq, youtubeAudioOptions), res);
          return;
        }

        if (pathname === '/api' || pathname.startsWith('/api/')) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: 'Stateless Vercel endpoint not found.' }));
          return;
        }

        // Static files inside dist/client (Vercel filesystem precedence before rewrites)
        const safeRel = pathname.replace(/^\/+/, '');
        const candidatePath = path.resolve(clientDistDir, safeRel);
        if (
          safeRel &&
          candidatePath.startsWith(path.resolve(clientDistDir)) &&
          fs.existsSync(candidatePath) &&
          fs.statSync(candidatePath).isFile()
        ) {
          serveStaticFileWithRange(candidatePath, req, res);
          return;
        }

        // vercel.json SPA rewrite: /((?!api/|demo-tracks/|assets/|icons/|sw\.js$|manifest\.webmanifest$|.*\.wav$).*) -> /index.html
        const lowerPathname = pathname.toLowerCase();
        if (
          lowerPathname !== '/api' &&
          !lowerPathname.startsWith('/api/') &&
          lowerPathname !== '/socket.io' &&
          !lowerPathname.startsWith('/socket.io/') &&
          lowerPathname !== '/demo-tracks' &&
          !lowerPathname.startsWith('/demo-tracks/') &&
          lowerPathname !== '/uploads' &&
          !lowerPathname.startsWith('/uploads/') &&
          lowerPathname !== '/assets' &&
          !lowerPathname.startsWith('/assets/') &&
          lowerPathname !== '/icons' &&
          !lowerPathname.startsWith('/icons/') &&
          lowerPathname !== '/sw.js' &&
          lowerPathname !== '/manifest.webmanifest' &&
          !lowerPathname.endsWith('.wav')
        ) {
          const indexHtml = path.join(clientDistDir, 'index.html');
          if (fs.existsSync(indexHtml)) {
            serveStaticFileWithRange(indexHtml, req, res);
            return;
          }
        }

        res.statusCode = 404;
        res.end('Not Found');
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : 'Internal server error',
          })
        );
      }
    })();
  });

  return {
    httpServer,
    socketIoRequestsCount: () => socketIoAttempts,
    apiInvocationCounts,
    async start(port = 0, host = '127.0.0.1') {
      if (!httpServer.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer.once('error', reject);
          httpServer.listen(port, host, () => {
            httpServer.off('error', reject);
            resolve();
          });
        });
      }
      const addr = httpServer.address() as AddressInfo;
      baseOrigin = `http://${host}:${addr.port}`;
      return { port: addr.port, url: baseOrigin };
    },
    async close() {
      if (httpServer.listening) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}

/**
 * Synthesizes a valid stereo 16-bit PCM RIFF/WAVE buffer (> 2 * 64KB chunks when durationSec >= 4)
 * for deterministic P2P chunked file-upload & synced HTML5 <audio> playback verification.
 */
export function synthesizeTestStereoWavBuffer(durationSec = 6, sampleRate = 11025): Buffer {
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = numChannels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const totalSamples = Math.floor(durationSec * sampleRate);
  const dataSize = totalSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  const twoPi = Math.PI * 2;
  const notes = [329.63, 392.0, 440.0, 523.25];
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const noteHz = notes[Math.floor(t * 2) % notes.length];
    const env = Math.min(1, t / 0.1) * Math.min(1, Math.max(0, (durationSec - t) / 0.2));
    const left = Math.sin(twoPi * noteHz * t) * 0.45 * env;
    const right = Math.sin(twoPi * (noteHz * 1.25) * t) * 0.45 * env;
    const offset = 44 + i * 4;
    buf.writeInt16LE(Math.round(left * 32767), offset);
    buf.writeInt16LE(Math.round(right * 32767), offset + 2);
  }

  return buf;
}
