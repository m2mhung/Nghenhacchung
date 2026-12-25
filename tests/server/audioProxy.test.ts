import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as proxyFunction } from '../../api/proxy-audio.js';
import { isPrivateOrReservedIp, playableContentType, requestPinned } from '../../src/server/audioProxy.js';
import { createAppServer, type AppServerInstance } from '../../src/server/index.js';

describe('SSRF-safe Audio Proxy (/api/proxy-audio)', () => {
  let tempDir: string;
  let upstreamServer: http.Server;
  let upstreamPort: number;
  let appServer: AppServerInstance;
  let baseUrl: string;
  let longBytesSent = 0;

  const sampleWavPayload = Buffer.alloc(244);
  sampleWavPayload.write('RIFF', 0, 4, 'ascii');
  sampleWavPayload.writeUInt32LE(236, 4);
  sampleWavPayload.write('WAVE', 8, 4, 'ascii');
  sampleWavPayload.write('fmt ', 12, 4, 'ascii');
  for (let i = 44; i < sampleWavPayload.length; i++) {
    sampleWavPayload[i] = i % 251;
  }

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnc-proxy-test-'));

    // Mock upstream audio server supporting HTTP Range and redirect tests
    upstreamServer = http.createServer((req, res) => {
      if (req.url === '/ssrf-redirect.mp3') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }

      if (req.url === '/html-page.mp3') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<html><body>Not audio</body></html>');
        return;
      }

      if (req.url === '/picture.svg') {
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        return;
      }

      if (req.url === '/long.mp3') {
        res.setHeader('Content-Type', 'audio/mpeg');
        const chunk = Buffer.alloc(64 * 1024);
        const write = () => {
          while (longBytesSent < 40 * 1024 * 1024) {
            longBytesSent += chunk.length;
            if (!res.write(chunk)) { res.once('drain', write); return; }
          }
          res.end();
        };
        write();
        return;
      }

      const rangeHeader = req.headers.range;
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Accept-Ranges', 'bytes');

      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
        const start = Number(startStr);
        const end = endStr ? Math.min(Number(endStr), sampleWavPayload.length - 1) : sampleWavPayload.length - 1;
        const slice = sampleWavPayload.subarray(start, end + 1);
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${sampleWavPayload.length}`);
        res.setHeader('Content-Length', String(slice.length));
        res.end(slice);
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Length', String(sampleWavPayload.length));
      res.end(sampleWavPayload);
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, '127.0.0.1', () => resolve());
    });
    upstreamPort = (upstreamServer.address() as AddressInfo).port;

    appServer = createAppServer({
      demoTracksDir: path.join(tempDir, 'demo-tracks'),
      uploadsDir: path.join(tempDir, 'uploads'),
      audioProxyOptions: {
        lookupFn: async (hostname) => {
          if (hostname === 'rebind-loopback.example.test') {
            return [{ address: '127.0.0.1', family: 4 }];
          }
          if (hostname === 'rebind-private.example.test') {
            return [{ address: '10.24.0.8', family: 4 }];
          }
          if (hostname === 'cdn.public-audio.example.test') {
            // Simulate a valid public CDN IP so SSRF checks pass, then route transport to local upstream
            return [{ address: '93.184.216.34', family: 4 }];
          }
          throw new Error(`Unknown test host: ${hostname}`);
        },
        requestFn: (target, headers, onResponse) => {
          return http.request(
            {
              hostname: '127.0.0.1',
              port: upstreamPort,
              path: `${target.url.pathname}${target.url.search}`,
              method: 'GET',
              headers,
            },
            onResponse
          );
        },
      },
    });

    const started = await appServer.start(0, '127.0.0.1');
    baseUrl = started.url;
  });

  afterAll(async () => {
    await appServer.close();
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('accurately classifies private, loopback, link-local, IPv6, and public IPs', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('127.255.255.254')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.31.255.255')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fd00::1234')).toBe(true);

    // Public routable IPs
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('172.15.255.255')).toBe(false);
    expect(isPrivateOrReservedIp('172.32.0.1')).toBe(false);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('rejects loopback, localhost, link-local, RFC1918 private IPs, non-http schemes, and DNS rebinding with 400/403', async () => {
    const blockedTargets = [
      'http://127.0.0.1/audio.mp3',
      'http://localhost/audio.mp3',
      'http://localhost:3000/demo-tracks/dem-mua-sai-gon.wav',
      'http://[::1]/audio.mp3',
      'http://[::ffff:127.0.0.1]/audio.mp3',
      'http://2130706433/audio.mp3',
      'http://169.254.169.254/latest/meta-data/',
      'http://192.168.1.1/router.mp3',
      'http://10.0.0.1/internal.mp3',
      'http://172.16.10.5/private.mp3',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://93.184.216.34/song.mp3',
      'http://rebind-loopback.example.test/song.mp3',
      'http://rebind-private.example.test/song.mp3',
      'http://cdn.public-audio.example.test/ssrf-redirect.mp3',
    ];

    for (const target of blockedTargets) {
      const res = await fetch(`${baseUrl}/api/proxy-audio?url=${encodeURIComponent(target)}`);
      expect([400, 403]).toContain(res.status);
    }

    const missingRes = await fetch(`${baseUrl}/api/proxy-audio`);
    expect(missingRes.status).toBe(400);
  });

  it('streams public audio and preserves HTTP Range 206 Partial Content headers and bytes', async () => {
    const targetUrl = 'http://cdn.public-audio.example.test/track.wav';

    // Full 200 stream
    const fullRes = await fetch(`${baseUrl}/api/proxy-audio?url=${encodeURIComponent(targetUrl)}`);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('content-type')).toContain('audio/wav');
    expect(fullRes.headers.get('accept-ranges')).toBe('bytes');
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    expect(fullBuf.length).toBe(sampleWavPayload.length);
    expect(fullBuf.subarray(0, 4).toString('ascii')).toBe('RIFF');

    // Partial 206 Range request
    const rangeRes = await fetch(
      `${baseUrl}/api/proxy-audio?url=${encodeURIComponent(targetUrl)}`,
      {
        headers: { Range: 'bytes=0-43' },
      }
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-43/${sampleWavPayload.length}`);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    expect(rangeBuf.length).toBe(44);
    expect(rangeBuf.equals(sampleWavPayload.subarray(0, 44))).toBe(true);
  });

  // The other tests replace the network call, so only this one sees how Node really connects.
  it('really connects to the checked address when the link has a hostname', async () => {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = requestPinned(
        { url: new URL(`http://music.example.test:${upstreamPort}/track.wav`), resolvedAddress: '127.0.0.1', resolvedFamily: 4 },
        {},
        resolve
      );
      request.on('error', reject);
      request.end();
    });
    expect(response.statusCode).toBe(200);
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(sampleWavPayload)).toBe(true);
  });

  const functionOptions = {
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    requestFn: ((target, headers, onResponse) =>
      http.request({ hostname: '127.0.0.1', port: upstreamPort, path: target.url.pathname, headers }, onResponse)
    ) satisfies typeof requestPinned,
  };
  const callFunction = (file: string) => proxyFunction(
    new Request(`http://localhost/api/proxy-audio?url=${encodeURIComponent(`http://cdn.public-audio.example.test/${file}`)}`),
    functionOptions
  );

  it('passes on sound and video only, never something a browser could run', async () => {
    for (const type of [undefined, 'audio/mpeg', 'Audio/MP4; codecs="mp4a.40.2"', 'video/mp4', 'application/ogg', 'application/octet-stream', 'binary/octet-stream']) {
      expect(playableContentType(type), String(type)).toBeTruthy();
    }
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/json', 'text/javascript', 'audio/x"><script>']) {
      expect(playableContentType(type), type).toBeNull();
    }
    const target = encodeURIComponent('http://cdn.public-audio.example.test/picture.svg');
    expect((await fetch(`${baseUrl}/api/proxy-audio?url=${target}`)).status).toBe(415);
    expect((await callFunction('picture.svg')).status).toBe(415);
    expect((await callFunction('track.wav')).headers.get('content-security-policy')).toContain('sandbox');
  });

  it('holds a long file back while the listener reads nothing', async () => {
    const response = await callFunction('long.mp3');
    const reader = response.body!.getReader();
    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(longBytesSent).toBeLessThan(20 * 1024 * 1024);
    let received = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) received += next.value.length;
    expect(received).toBeGreaterThan(39 * 1024 * 1024);
  });
});
