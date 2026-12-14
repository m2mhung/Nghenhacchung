import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET } from '../../api/soundcloud-audio.js';
import { createAppServer } from '../../src/server/index.js';
import type { SoundCloudAudioStreamOptions } from '../../src/server/soundCloudAudioStream.js';

describe('SoundCloud progressive audio across Express and Web GET', () => {
  let origin: string;
  let app: ReturnType<typeof createAppServer>;
  const upstream = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/' }).end();
      return;
    }
    if (req.headers.range !== 'bytes=1-3') {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(206, { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 1-3/4' }).end('MP3');
  });

  const options: SoundCloudAudioStreamOptions = {
    lookupFn: async (hostname) => [{
      address: hostname === 'private.example.test' ? '192.168.1.1' : '93.184.216.34',
      family: 4,
    }],
    fetchFn: async (input, init) => {
      expect(init?.redirect).toBe('manual');
      const url = new URL(String(input));
      if (url.hostname === 'on.soundcloud.com') {
        return Response.redirect('https://soundcloud.com/artist/progressive');
      }
      if (url.hostname === 'soundcloud.com') {
        const slug = url.pathname.split('/').at(-1);
        const endpoint = slug === 'media-dns' ? 'https://private.example.test' : 'https://api-v2.soundcloud.com';
        const data = [
          { hydratable: 'apiClient', data: { id: 'fixture-client' } },
          { hydratable: 'sound', data: { track_authorization: 'fixture-auth',
            streamable: slug !== 'blocked', media: { transcodings: [
              { url: endpoint + '/' + slug, format: { protocol: 'hls', mime_type: 'audio/mpeg' } },
              { url: endpoint + '/' + slug, format: { protocol: slug === 'hls' ? 'hls' : 'progressive',
                mime_type: 'audio/mpeg' } },
            ] } } },
        ];
        return new Response('<script>window.__sc_hydration = ' + JSON.stringify(data) + ';</script>');
      }
      expect(url.hostname).toBe('api-v2.soundcloud.com');
      expect(url.searchParams.get('client_id')).toBe('fixture-client');
      expect(url.searchParams.get('track_authorization')).toBe('fixture-auth');
      const mediaUrls: Record<string, string> = {
        '/loopback': 'http://127.0.0.1/',
        '/cdn-dns': 'https://private.example.test/audio',
        '/redirect': 'https://cdn.example.test/redirect',
      };
      return Response.json({ url: mediaUrls[url.pathname] ?? 'https://cdn.example.test/audio' });
    },
    requestFn: (target, headers, onResponse) => http.request({
      hostname: '127.0.0.1', port: (upstream.address() as AddressInfo).port,
      path: target.url.pathname, headers,
    }, onResponse),
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    app = createAppServer({ soundCloudAudioOptions: options });
    origin = (await app.start(0, '127.0.0.1')).url;
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  for (const transport of ['Express', 'Web GET']) {
    const request = (url: string) => {
      const endpoint = origin + '/api/soundcloud-audio?url=' + encodeURIComponent(url);
      const init = { headers: { Range: 'bytes=1-3' } };
      return transport === 'Express' ? fetch(endpoint, init) : GET(new Request(endpoint, init), options);
    };

    it(transport + ' streams a short share URL as progressive MP3 with Range', async () => {
      const response = await request('https://on.soundcloud.com/fixture');
      expect(response.status).toBe(206);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        'content-type': 'audio/mpeg', 'content-range': 'bytes 1-3/4',
        'accept-ranges': 'bytes', 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*',
      });
      expect(await response.text()).toBe('MP3');
    });

    it.each([
      ['', 400],
      ['artist/sets/playlist', 400],
      ['discover/sets/personalized-tracks::fixture', 422],
      ['artist/blocked', 422],
      ['artist/hls', 502],
      ['artist/loopback', 403],
      ['artist/cdn-dns', 403],
      ['artist/media-dns', 403],
      ['artist/redirect', 403],
    ] as const)(transport + ' returns iframe fallback for %s (%s)', async (path, status) => {
      const response = await request(path ? 'https://soundcloud.com/' + path : '');
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ ok: false, fallback: 'iframe' });
    });
  }
});
