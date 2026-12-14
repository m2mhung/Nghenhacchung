import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as getYouTubeAudioServerless } from '../../api/youtube-audio.js';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';
import {
  clearYouTubeAudioStreamCache,
  type YouTubeAudioStreamOptions,
} from '../../src/server/youtubeAudioStream.js';

describe('T-14 YouTube Direct Audio Stream Resolver (/api/youtube-audio & api/youtube-audio.ts)', () => {
  let tempDir: string;
  let upstreamMediaServer: http.Server;
  let upstreamMediaPort: number;
  let appServer: AppServerInstance;
  let baseUrl: string;

  // Deterministic fake m4a payload (ftyp box header + audio frames)
  const sampleM4aBytes = Buffer.alloc(512);
  sampleM4aBytes.writeUInt32BE(24, 0);
  sampleM4aBytes.write('ftypM4A ', 4, 8, 'ascii');
  for (let i = 12; i < sampleM4aBytes.length; i++) {
    sampleM4aBytes[i] = (i * 13 + 7) & 0xff;
  }

  let dynamicFetchImpl: typeof fetch;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-yt-audio-test-'));

    upstreamMediaServer = http.createServer((req, res) => {
      if (req.url === '/ssrf-redirect.m4a') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }

      if (req.url === '/blocked-html.m4a') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><html><body>Captcha challenge</body></html>');
        return;
      }

      if (req.url === '/upstream-403.m4a') {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }

      const rangeHeader = req.headers.range;
      res.setHeader('Content-Type', 'audio/mp4');
      res.setHeader('Accept-Ranges', 'bytes');

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const [startRaw, endRaw] = rangeHeader.replace('bytes=', '').split('-');
        const start = Number(startRaw);
        const end = endRaw
          ? Math.min(Number(endRaw), sampleM4aBytes.length - 1)
          : sampleM4aBytes.length - 1;
        const slice = sampleM4aBytes.subarray(start, end + 1);
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${sampleM4aBytes.length}`);
        res.setHeader('Content-Length', String(slice.length));
        res.end(slice);
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Length', String(sampleM4aBytes.length));
      res.end(sampleM4aBytes);
    });

    await new Promise<void>((resolve) => {
      upstreamMediaServer.listen(0, '127.0.0.1', () => resolve());
    });
    upstreamMediaPort = (upstreamMediaServer.address() as AddressInfo).port;

    const sharedOptions: YouTubeAudioStreamOptions = {
      fetchFn: (...args) => dynamicFetchImpl(...args),
      lookupFn: async (hostname) => {
        if (hostname === 'rr1---sn-media.googlevideo.example.test') {
          return [{ address: '142.250.190.46', family: 4 }];
        }
        if (hostname === 'piped-cdn.example.test') {
          return [{ address: '93.184.216.34', family: 4 }];
        }
        if (hostname === 'rebind-loopback.example.test') {
          return [{ address: '127.0.0.1', family: 4 }];
        }
        if (hostname === 'rebind-private.example.test') {
          return [{ address: '10.12.0.5', family: 4 }];
        }
        throw new Error(`Unexpected DNS lookup host: ${hostname}`);
      },
      requestFn: (target, headers, onResponse) =>
        http.request(
          {
            hostname: '127.0.0.1',
            port: upstreamMediaPort,
            path: `${target.url.pathname}${target.url.search}`,
            method: 'GET',
            headers,
          },
          onResponse
        ),
    };

    appServer = createAppServer({
      demoTracksDir: path.join(tempDir, 'demo-tracks'),
      uploadsDir: path.join(tempDir, 'uploads'),
      youtubeAudioOptions: sharedOptions,
    });
    const started = await appServer.start(0, '127.0.0.1');
    baseUrl = started.url;
  });

  beforeEach(() => {
    clearYouTubeAudioStreamCache();
    dynamicFetchImpl = async () =>
      Response.json(
        { playabilityStatus: { status: 'LOGIN_REQUIRED' } },
        { status: 200 }
      );
  });

  afterAll(async () => {
    await appServer.close();
    await new Promise<void>((resolve) => upstreamMediaServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects missing or malformed videoId values with HTTP 400 on both Express and Vercel Serverless GET', async () => {
    const invalidIds = [
      '',
      'short',
      'too-long-video-id-123',
      'bad/char123',
      'dQw4w9WgXc!',
      '../etc/pass',
    ];

    for (const badId of invalidIds) {
      const qs = badId ? `?videoId=${encodeURIComponent(badId)}` : '';
      const expressRes = await fetch(`${baseUrl}/api/youtube-audio${qs}`);
      expect(expressRes.status).toBe(400);
      const expressBody = (await expressRes.json()) as { ok: boolean; fallback: string };
      expect(expressBody.ok).toBe(false);
      expect(expressBody.fallback).toBe('iframe');

      const vercelRes = await getYouTubeAudioServerless(
        new Request(`https://nghenhac.vercel.app/api/youtube-audio${qs}`)
      );
      expect(vercelRes.status).toBe(400);
      const vercelBody = (await vercelRes.json()) as { ok: boolean; fallback: string };
      expect(vercelBody.ok).toBe(false);
      expect(vercelBody.fallback).toBe('iframe');
    }
  });

  it('prefers audio/mp4 (itag 140) from Innertube and streams 200 full + 206 HTTP Range bytes across Express and Vercel GET', async () => {
    dynamicFetchImpl = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('youtubei/v1/player')) {
        return Response.json({
          playabilityStatus: { status: 'OK' },
          streamingData: {
            adaptiveFormats: [
              {
                itag: 251,
                mimeType: 'audio/webm; codecs="opus"',
                bitrate: 160000,
                url: 'https://rr1---sn-media.googlevideo.example.test/track.webm',
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                contentLength: String(sampleM4aBytes.length),
                url: 'https://rr1---sn-media.googlevideo.example.test/track.m4a',
              },
            ],
          },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    // 1. Express 200 full stream
    const fullRes = await fetch(`${baseUrl}/api/youtube-audio?videoId=jfKfPfyJRdk`);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('content-type')).toBe('audio/mp4');
    expect(fullRes.headers.get('accept-ranges')).toBe('bytes');
    expect(fullRes.headers.get('x-content-type-options')).toBe('nosniff');
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    expect(fullBuf.equals(sampleM4aBytes)).toBe(true);

    // 2. Express 206 Range request (iOS Safari byte-range probe & seek)
    const rangeRes = await fetch(`${baseUrl}/api/youtube-audio?videoId=jfKfPfyJRdk`, {
      headers: { Range: 'bytes=0-63' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-63/${sampleM4aBytes.length}`);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    expect(rangeBuf.length).toBe(64);
    expect(rangeBuf.equals(sampleM4aBytes.subarray(0, 64))).toBe(true);

    // 3. Vercel Fluid Compute Serverless GET Web ReadableStream (206 Range)
    const serverlessRes = await getYouTubeAudioServerless(
      new Request('https://nghenhac.vercel.app/api/youtube-audio?videoId=dQw4w9WgXcQ', {
        headers: { Range: 'bytes=12-43' },
      }),
      {
        fetchFn: dynamicFetchImpl,
        lookupFn: async () => [{ address: '142.250.190.46', family: 4 }],
        requestFn: (target, headers, onResponse) =>
          http.request(
            {
              hostname: '127.0.0.1',
              port: upstreamMediaPort,
              path: `${target.url.pathname}${target.url.search}`,
              method: 'GET',
              headers,
            },
            onResponse
          ),
      }
    );
    expect(serverlessRes.status).toBe(206);
    expect(serverlessRes.body).toBeInstanceOf(ReadableStream);
    expect(serverlessRes.headers.get('Content-Type')).toBe('audio/mp4');
    expect(serverlessRes.headers.get('Content-Range')).toBe(
      `bytes 12-43/${sampleM4aBytes.length}`
    );
    const serverlessSlice = Buffer.from(await serverlessRes.arrayBuffer());
    expect(serverlessSlice.equals(sampleM4aBytes.subarray(12, 44))).toBe(true);
  });

  it('falls back to Piped API when Innertube declines datacenter IP', async () => {
    dynamicFetchImpl = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('youtubei/v1/player')) {
        return Response.json({
          playabilityStatus: {
            status: 'LOGIN_REQUIRED',
            reason: 'Sign in to confirm you are not a bot',
          },
        });
      }
      if (url.includes('/streams/dQw4w9WgXcQ')) {
        return Response.json({
          audioStreams: [
            {
              url: 'https://piped-cdn.example.test/piped-track.m4a',
              mimeType: 'audio/mp4',
              format: 'M4A',
              itag: 140,
              bitrate: 128000,
            },
          ],
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await fetch(`${baseUrl}/api/youtube-audio?videoId=dQw4w9WgXcQ`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mp4');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.equals(sampleM4aBytes)).toBe(true);
  });

  it('enforces DNS-pinned SSRF protection on resolved stream URLs and upstream redirects (403)', async () => {
    const blockedMediaUrls = [
      'http://127.0.0.1/secret.m4a',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal.m4a',
      'https://rebind-loopback.example.test/audio.m4a',
      'https://rebind-private.example.test/audio.m4a',
      'https://rr1---sn-media.googlevideo.example.test/ssrf-redirect.m4a',
    ];

    for (const maliciousUrl of blockedMediaUrls) {
      dynamicFetchImpl = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('youtubei/v1/player')) {
          return Response.json({
            playabilityStatus: { status: 'OK' },
            streamingData: {
              adaptiveFormats: [
                {
                  itag: 140,
                  mimeType: 'audio/mp4',
                  url: maliciousUrl,
                },
              ],
            },
          });
        }
        return new Response('Not found', { status: 404 });
      };

      const res = await fetch(`${baseUrl}/api/youtube-audio?videoId=jfKfPfyJRdk`);
      expect(res.status).toBe(403);
      const body = (await res.json()) as { ok: boolean; fallback: string };
      expect(body.ok).toBe(false);
      expect(body.fallback).toBe('iframe');
    }
  });

  it('returns fast 502 { ok: false, fallback: "iframe" } within <= 3.5s when upstream blocks or times out', async () => {
    // 1. Both Innertube & Piped block extraction
    dynamicFetchImpl = async () =>
      Response.json({ playabilityStatus: { status: 'ERROR', reason: 'Video unavailable' } });

    const blockedStart = Date.now();
    const blockedRes = await fetch(`${baseUrl}/api/youtube-audio?videoId=jfKfPfyJRdk`);
    const blockedElapsed = Date.now() - blockedStart;
    expect(blockedRes.status).toBe(502);
    expect(blockedElapsed).toBeLessThan(3500);
    const blockedBody = (await blockedRes.json()) as {
      ok: boolean;
      fallback: string;
      error: string;
    };
    expect(blockedBody.ok).toBe(false);
    expect(blockedBody.fallback).toBe('iframe');

    // 2. Extraction hangs completely -> bounded timeout resolves 502 quickly
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('Aborted by timeout'));
        });
      });

    const timeoutStart = Date.now();
    const timeoutRes = await getYouTubeAudioServerless(
      new Request('https://nghenhac.vercel.app/api/youtube-audio?videoId=jfKfPfyJRdk'),
      {
        fetchFn: hangingFetch,
        timeoutMs: 600,
      }
    );
    const timeoutElapsed = Date.now() - timeoutStart;
    expect(timeoutRes.status).toBe(502);
    expect(timeoutElapsed).toBeLessThan(2000);
    const timeoutBody = (await timeoutRes.json()) as { ok: boolean; fallback: string };
    expect(timeoutBody.ok).toBe(false);
    expect(timeoutBody.fallback).toBe('iframe');
  });
});

describe('YouTube upstream header deadline', () => {
  it('clears the socket idle timeout and streams after a pause longer than three seconds', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === '/hang') return;
      res.writeHead(req.headers.range ? 206 : 200, { 'Content-Type': 'audio/mp4' });
      res.write('start');
      setTimeout(() => res.end('finish'), 3100);
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const port = (upstream.address() as AddressInfo).port;
    const clearedTimeouts: number[] = [];
    const requestAudio = (pathname: string, range?: string) => getYouTubeAudioServerless(
      new Request('https://example.test/api/youtube-audio?videoId=jfKfPfyJRdk', {
        headers: range ? { Range: range } : {},
      }), {
        timeoutMs: 450,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: async () => Response.json({ streamingData: { adaptiveFormats: [
          { itag: 140, mimeType: 'audio/mp4', url: 'https://media.example.test' + pathname },
        ] } }),
        requestFn: (target, headers, onResponse) => {
          const req = http.request({ host: '127.0.0.1', port, path: target.url.pathname, headers,
            timeout: 300 }, onResponse);
          const setTimeout = req.setTimeout.bind(req);
          req.setTimeout = (ms, callback) => {
            clearedTimeouts.push(ms);
            return setTimeout(ms, callback);
          };
          return req;
        },
      }
    );
    try {
      const [full, partial, hung] = await Promise.all([
        requestAudio('/audio'), requestAudio('/audio', 'bytes=0-'), requestAudio('/hang'),
      ]);
      expect([full.status, partial.status, hung.status]).toEqual([200, 206, 502]);
      expect(clearedTimeouts).toEqual([0, 0]);
      expect(await hung.json()).toMatchObject({ ok: false, fallback: 'iframe' });
      expect(await Promise.all([full.text(), partial.text()])).toEqual(['startfinish', 'startfinish']);
    } finally {
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  }, 8000);
});
