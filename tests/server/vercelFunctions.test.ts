import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_TRACK_LIST, GET as getDemoTracks } from '../../api/demo-tracks.js';
import { GET as getHealth } from '../../api/health.js';
import { GET as getProxyAudio } from '../../api/proxy-audio.js';
import { POST as postResolveLink } from '../../api/resolve-link.js';
import { POST as postRooms } from '../../api/rooms.js';
import { createVercelStatelessServer } from '../../e2e/vercelStatelessServer.js';
import { SHORT_ROOM_ID_REGEX } from '../../src/server/roomStore.js';

describe('Vercel Serverless Functions (api/*.ts & vercel.json)', () => {
  let upstreamServer: http.Server;
  let upstreamPort: number;

  const sampleWavBytes = Buffer.alloc(320);
  sampleWavBytes.write('RIFF', 0, 4, 'ascii');
  sampleWavBytes.writeUInt32LE(sampleWavBytes.length - 8, 4);
  sampleWavBytes.write('WAVE', 8, 4, 'ascii');
  sampleWavBytes.write('fmt ', 12, 4, 'ascii');
  for (let i = 44; i < sampleWavBytes.length; i++) {
    sampleWavBytes[i] = (i * 7) % 251;
  }

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      if (req.url === '/redirect-to-metadata.mp3') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }

      if (req.url === '/not-audio.mp3') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><html><body>Login page</body></html>');
        return;
      }

      const rangeHeader = req.headers.range;
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Accept-Ranges', 'bytes');

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const [startRaw, endRaw] = rangeHeader.replace('bytes=', '').split('-');
        const start = Number(startRaw);
        const end = endRaw
          ? Math.min(Number(endRaw), sampleWavBytes.length - 1)
          : sampleWavBytes.length - 1;
        const slice = sampleWavBytes.subarray(start, end + 1);
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${sampleWavBytes.length}`);
        res.setHeader('Content-Length', String(slice.length));
        res.end(slice);
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Length', String(sampleWavBytes.length));
      res.end(sampleWavBytes);
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, '127.0.0.1', () => resolve());
    });
    upstreamPort = (upstreamServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('enforces Fluid Compute Node.js named exports across api/*.ts and SPA rewrites in vercel.json', () => {
    const rootDir = process.cwd();
    const vercelConfigRaw = fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8');
    const vercelConfig = JSON.parse(vercelConfigRaw) as {
      buildCommand?: string;
      outputDirectory?: string;
      rewrites?: Array<{ source: string; destination: string }>;
    };

    const expectedSource =
      '/((?!api/|demo-tracks/|assets/|icons/|sw\\.js$|manifest\\.webmanifest$|.*\\.wav$).*)';
    expect(vercelConfig.buildCommand).toBe('npm run build');
    expect(vercelConfig.outputDirectory).toBe('dist/client');
    expect(vercelConfig.rewrites).toEqual(
      expect.arrayContaining([
        {
          source: expectedSource,
          destination: '/index.html',
        },
      ])
    );

    const spaRegex = new RegExp(`^${expectedSource}$`);
    expect(spaRegex.test('/')).toBe(true);
    expect(spaRegex.test('/r-7k2')).toBe(true);
    expect(spaRegex.test('/phong-ab12cd')).toBe(true);
    expect(spaRegex.test('/api/health')).toBe(false);
    expect(spaRegex.test('/demo-tracks/dem-mua-sai-gon.wav')).toBe(false);
    expect(spaRegex.test('/assets/index-abc.js')).toBe(false);
    expect(spaRegex.test('/icons/icon-192.png')).toBe(false);
    expect(spaRegex.test('/sw.js')).toBe(false);
    expect(spaRegex.test('/manifest.webmanifest')).toBe(false);
    expect(spaRegex.test('/custom.wav')).toBe(false);

    const apiFiles = [
      'api/health.ts',
      'api/demo-tracks.ts',
      'api/rooms.ts',
      'api/resolve-link.ts',
      'api/proxy-audio.ts',
    ];

    for (const relPath of apiFiles) {
      const source = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      expect(source).toMatch(/export\s+async\s+function\s+(GET|POST)\b/);
      expect(source).not.toMatch(/export\s+default\s+function/);
      expect(source).not.toMatch(/runtime\s*[=:]\s*['"]edge['"]/);
      expect(source).not.toMatch(/from\s+['"](express|multer)['"]/);
      expect(source).not.toMatch(/writeFile(Sync)?\(|fs\.writeFile/);
      expect(source).toMatch(/console\.error/);
    }
  });

  it('GET /api/health returns serverless P2P mode metadata for automatic client detection', async () => {
    const res = await getHealth(new Request('https://nghenhac.vercel.app/api/health'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      mode: string;
      transport: string;
      rooms: number;
      uptimeSec: number;
    };
    expect(body).toEqual({
      ok: true,
      mode: 'serverless',
      transport: 'p2p',
      rooms: 0,
      uptimeSec: expect.any(Number),
    });
  });

  it('GET /api/demo-tracks returns all 3 static demo WAV tracks', async () => {
    const res = await getDemoTracks(new Request('https://nghenhac.vercel.app/api/demo-tracks'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; tracks: typeof DEMO_TRACK_LIST };
    expect(body.ok).toBe(true);
    expect(body.tracks).toHaveLength(3);
    expect(body.tracks.map((t) => t.url)).toEqual([
      '/demo-tracks/dem-mua-sai-gon.wav',
      '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
      '/demo-tracks/song-bien-hoang-hon.wav',
    ]);
  });

  it('POST /api/rooms statelessly generates short r-xxx slugs and honors legacy phong-xxxx & custom roomId', async () => {
    const autoRes = await postRooms(
      new Request('https://nghenhac.vercel.app/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: 'Minh Acoustic' }),
      })
    );
    expect(autoRes.status).toBe(201);
    const autoBody = (await autoRes.json()) as {
      ok: boolean;
      roomId: string;
      room: { roomId: string; name: string; participants: unknown[]; queue: unknown[] };
    };
    expect(autoBody.ok).toBe(true);
    expect(autoBody.roomId).toMatch(SHORT_ROOM_ID_REGEX);
    expect(autoBody.room.name).toBe('Phòng của Minh Acoustic');
    expect(autoBody.room.participants).toEqual([]);
    expect(autoBody.room.queue).toEqual([]);

    const legacyRes = await postRooms(
      new Request('https://nghenhac.vercel.app/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: 'phong-ab12cd' }),
      })
    );
    expect(legacyRes.status).toBe(201);
    const legacyBody = (await legacyRes.json()) as { ok: boolean; roomId: string };
    expect(legacyBody.roomId).toBe('phong-ab12cd');

    const customRes = await postRooms(
      new Request('https://nghenhac.vercel.app/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: 'Chill Lounge 2026', name: 'Phòng Chill Cuối Tuần' }),
      })
    );
    expect(customRes.status).toBe(201);
    const customBody = (await customRes.json()) as { ok: boolean; roomId: string; room: { name: string } };
    expect(customBody.roomId).toBe('chill-lounge-2026');
    expect(customBody.room.name).toBe('Phòng Chill Cuối Tuần');

    const badJsonRes = await postRooms(
      new Request('https://nghenhac.vercel.app/api/rooms', {
        method: 'POST',
        body: '{invalid-json',
      })
    );
    expect(badJsonRes.status).toBe(400);

    // Stateless Vercel server SPA rewrite serves index.html on /r-7k2 & /phong-ab12cd without rewriting /api/*, /sw.js, /manifest.webmanifest, /assets/*, /icons/*, or /*.wav
    const tempDist = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-vercel-spa-'));
    fs.writeFileSync(path.join(tempDist, 'index.html'), '<!doctype html><title>Stateless SPA</title>');
    fs.writeFileSync(path.join(tempDist, 'sw.js'), '/* vercel sw */');
    const stateless = createVercelStatelessServer({ clientDistDir: tempDist });
    try {
      const { url } = await stateless.start(0, '127.0.0.1');
      const soundCloud = await fetch(`${url}/api/soundcloud-audio`);
      expect(soundCloud.status).toBe(400);
      expect(await soundCloud.json()).toMatchObject({ ok: false, fallback: 'iframe' });
      expect(stateless.apiInvocationCounts.soundCloudAudio).toBe(1);

      const shortRoute = await fetch(`${url}/r-7k2`);
      expect(shortRoute.status).toBe(200);
      expect(shortRoute.headers.get('content-type')).toContain('text/html');
      expect(await shortRoute.text()).toContain('Stateless SPA');

      const swRoute = await fetch(`${url}/sw.js`);
      expect(swRoute.status).toBe(200);
      expect(await swRoute.text()).toBe('/* vercel sw */');

      for (const excluded of [
        '/api/unknown',
        '/manifest.webmanifest',
        '/assets/missing.js',
        '/icons/missing.png',
        '/demo-tracks/missing.wav',
        '/missing.wav',
      ]) {
        const r = await fetch(`${url}${excluded}`);
        expect(r.status, `Expected 404 for ${excluded}`).toBe(404);
      }
    } finally {
      await stateless.close();
      fs.rmSync(tempDist, { recursive: true, force: true });
    }
  });

  it('POST /api/resolve-link resolves YouTube, SoundCloud, direct audio & demo tracks and rejects invalid links', async () => {
    const mockFetch: typeof fetch = async () =>
      Response.json({
        title: 'Nơi Này Có Anh (Acoustic)',
        author_name: 'Indie Studio',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      });

    const ytRes = await postResolveLink(
      new Request('https://nghenhac.vercel.app/api/resolve-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
      }),
      { fetchFn: mockFetch }
    );
    expect(ytRes.status).toBe(200);
    const ytBody = (await ytRes.json()) as {
      ok: boolean;
      track: { sourceType: string; externalId: string; title: string };
    };
    expect(ytBody.ok).toBe(true);
    expect(ytBody.track.sourceType).toBe('youtube');
    expect(ytBody.track.externalId).toBe('dQw4w9WgXcQ');
    expect(ytBody.track.title).toBe('Nơi Này Có Anh (Acoustic)');

    const demoRes = await postResolveLink(
      new Request('https://nghenhac.vercel.app/api/resolve-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: '/demo-tracks/dem-mua-sai-gon.wav' }),
      })
    );
    expect(demoRes.status).toBe(200);
    const demoBody = (await demoRes.json()) as { ok: boolean; track: { title: string; sourceType: string } };
    expect(demoBody.track.title).toBe('Đêm Mưa Sài Gòn');
    expect(demoBody.track.sourceType).toBe('audio');

    const invalidRes = await postResolveLink(
      new Request('https://nghenhac.vercel.app/api/resolve-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'javascript:alert(1)' }),
      })
    );
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { ok: boolean; error: string };
    expect(invalidBody.ok).toBe(false);
  });

  it('GET /api/proxy-audio enforces DNS-pinned SSRF protection (400/403) and streams 200/206 Range via Web ReadableStream', async () => {
    const proxyTestOptions = {
      lookupFn: async (hostname: string) => {
        if (hostname === 'rebind-loopback.example.test') {
          return [{ address: '127.0.0.1', family: 4 }];
        }
        if (hostname === 'rebind-private.example.test') {
          return [{ address: '10.10.1.9', family: 4 }];
        }
        if (hostname === 'cdn.audio-stream.example.test') {
          return [{ address: '93.184.216.34', family: 4 }];
        }
        throw new Error(`Unexpected hostname: ${hostname}`);
      },
      requestFn: (
        target: { url: URL },
        headers: http.OutgoingHttpHeaders,
        onResponse: (res: http.IncomingMessage) => void
      ) =>
        http.request(
          {
            hostname: '127.0.0.1',
            port: upstreamPort,
            path: `${target.url.pathname}${target.url.search}`,
            method: 'GET',
            headers,
          },
          onResponse
        ),
    };

    const blockedUrls = [
      '',
      'http://127.0.0.1/secret.mp3',
      'http://localhost:3000/secret.mp3',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.8/internal.mp3',
      'http://172.16.0.4/internal.mp3',
      'http://192.168.1.20/router.mp3',
      'http://[::1]/loopback.mp3',
      'http://[::ffff:127.0.0.1]/mapped.mp3',
      'http://[fe80::1]/link-local.mp3',
      'http://[fc00::1]/ula.mp3',
      'file:///etc/passwd',
      'ftp://93.184.216.34/audio.mp3',
      'http://rebind-loopback.example.test/song.mp3',
      'http://rebind-private.example.test/song.mp3',
      'http://cdn.audio-stream.example.test/redirect-to-metadata.mp3',
    ];

    for (const badUrl of blockedUrls) {
      const endpoint = badUrl
        ? `https://nghenhac.vercel.app/api/proxy-audio?url=${encodeURIComponent(badUrl)}`
        : 'https://nghenhac.vercel.app/api/proxy-audio';
      const blockedRes = await getProxyAudio(new Request(endpoint), proxyTestOptions);
      expect([400, 403]).toContain(blockedRes.status);
    }

    // Rejects HTML disguised as .mp3 with 415
    const htmlRes = await getProxyAudio(
      new Request(
        `https://nghenhac.vercel.app/api/proxy-audio?url=${encodeURIComponent(
          'http://cdn.audio-stream.example.test/not-audio.mp3'
        )}`
      ),
      proxyTestOptions
    );
    expect(htmlRes.status).toBe(415);

    // Full 200 ReadableStream response
    const validTarget = 'http://cdn.audio-stream.example.test/chill-beat.wav';
    const fullRes = await getProxyAudio(
      new Request(
        `https://nghenhac.vercel.app/api/proxy-audio?url=${encodeURIComponent(validTarget)}`
      ),
      proxyTestOptions
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.body).toBeInstanceOf(ReadableStream);
    expect(fullRes.headers.get('Content-Type')).toBe('audio/wav');
    expect(fullRes.headers.get('Accept-Ranges')).toBe('bytes');
    expect(fullRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const fullReceived = Buffer.from(await fullRes.arrayBuffer());
    expect(fullReceived.equals(sampleWavBytes)).toBe(true);

    // 206 Partial Content Range ReadableStream response
    const rangeRes = await getProxyAudio(
      new Request(
        `https://nghenhac.vercel.app/api/proxy-audio?url=${encodeURIComponent(validTarget)}`,
        {
          headers: { Range: 'bytes=0-63' },
        }
      ),
      proxyTestOptions
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.body).toBeInstanceOf(ReadableStream);
    expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 0-63/${sampleWavBytes.length}`);
    expect(rangeRes.headers.get('Accept-Ranges')).toBe('bytes');
    expect(rangeRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const partialReceived = Buffer.from(await rangeRes.arrayBuffer());
    expect(partialReceived.length).toBe(64);
    expect(partialReceived.equals(sampleWavBytes.subarray(0, 64))).toBe(true);
  });
});
