import { describe, expect, it, vi } from 'vitest';
import * as resolvePlaylistApiModule from '../../api/resolve-playlist.js';
import { POST as postResolvePlaylist } from '../../api/resolve-playlist.js';
import {
  LinkResolutionError,
  parseYouTubeInitialDataFromHtml,
  resolvePlaylistOrLinks,
  splitBatchLinkCandidates,
} from '../../src/server/playlistResolver.js';

function buildMockYouTubePlaylistHtml(playlistTitle: string, items: unknown[]): string {
  const ytInitialData = {
    metadata: {
      playlistMetadataRenderer: {
        title: playlistTitle,
      },
    },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    {
                      itemSectionRenderer: {
                        contents: [
                          {
                            playlistVideoListRenderer: {
                              contents: items,
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  return `<!DOCTYPE html>
<html lang="vi">
  <head><title>${playlistTitle} - YouTube</title></head>
  <body>
    <script nonce="test123">var ytInitialData = ${JSON.stringify(ytInitialData)};</script>
  </body>
</html>`;
}

describe('playlistResolver & api/resolve-playlist', () => {
  it('parses multi-line, comma-separated, and numbered URL batches with bounded concurrency <= 5 and caps at 50', async () => {
    let inFlight = 0;
    let peakInFlight = 0;

    const mockFetch = vi.fn(async (urlInput: string | URL | Request) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 8));
      inFlight--;

      const urlStr = String(urlInput);
      return new Response(
        JSON.stringify({
          title: `Bài hát ${urlStr.slice(-6)}`,
          author_name: 'Nghệ sĩ Indie',
          thumbnail_url: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const batchLines = [
      '1. https://www.youtube.com/watch?v=jfKfPfyJRdk',
      'https://youtu.be/jfKfPfyJRdk', // duplicate of video 1 — should deduplicate
      '2. https://soundcloud.com/indie-viet/chieu-hoang-hon, /demo-tracks/dem-mua-sai-gon.wav',
      'https://cdn.example.org/audio/chill-beat-01.mp3',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=AbCdEfGh101',
      'https://www.youtube.com/watch?v=AbCdEfGh102',
      'https://www.youtube.com/watch?v=AbCdEfGh103',
      'https://www.youtube.com/watch?v=AbCdEfGh104',
      'https://www.youtube.com/watch?v=AbCdEfGh105',
      'https://example.com/not-a-music-link.html', // invalid link skipped gracefully
    ].join('\n');

    const result = await resolvePlaylistOrLinks(batchLines, {
      fetchFn: mockFetch,
      concurrency: 5,
    });

    expect(result.ok).toBe(true);
    expect(peakInFlight).toBeLessThanOrEqual(5);
    expect(result.tracks).toHaveLength(10);
    expect(result.skippedCount).toBe(1);
    expect(result.tracks[0].externalId).toBe('jfKfPfyJRdk');
    expect(result.tracks[1].sourceType).toBe('soundcloud');
    expect(result.tracks[2].title).toBe('Đêm Mưa Sài Gòn');
    expect(result.tracks[3].sourceType).toBe('audio');

    // Verify 50-link hard cap on splitBatchLinkCandidates
    const sixtyLinks = Array.from(
      { length: 60 },
      (_, idx) => `https://cdn.example.org/song-${idx + 1}.mp3`
    ).join('\n');
    expect(splitBatchLinkCandidates(sixtyLinks)).toHaveLength(50);
  });

  it('extracts YouTube playlist (?list=...) tracks from ytInitialData playlistVideoRenderer up to 50 items', async () => {
    const html = buildMockYouTubePlaylistHtml('Tuyển Tập Lofi Đêm Mưa Sài Gòn', [
      {
        playlistVideoRenderer: {
          videoId: 'vidAlpha001',
          title: { runs: [{ text: 'Mưa Trên Phố Huế (Lofi Chill)' }] },
          shortBylineText: { runs: [{ text: 'Lofi Việt Official' }] },
          lengthSeconds: '245',
          thumbnail: {
            thumbnails: [
              { url: 'https://i.ytimg.com/vi/vidAlpha001/default.jpg', width: 120 },
              { url: 'https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg', width: 480 },
            ],
          },
        },
      },
      {
        playlistVideoRenderer: {
          videoId: 'vidBeta0002',
          title: { simpleText: 'Cà Phê Sáng Chủ Nhật; Bản Đặc Biệt' },
          shortBylineText: { simpleText: 'Acoustic Sài Gòn' },
          lengthText: { simpleText: '04:12' },
          thumbnail: {
            thumbnails: [{ url: '//i.ytimg.com/vi/vidBeta0002/mqdefault.jpg' }],
          },
        },
      },
      {
        playlistVideoRenderer: {
          videoId: 'vidDeleted3',
          title: { simpleText: '[Deleted video]' },
          isPlayable: false,
        },
      },
    ]);

    const mockFetch = vi.fn(async (urlInput: string | URL | Request) => {
      const urlStr = String(urlInput);
      expect(urlStr).toContain('youtube.com/playlist?list=PL_LOFI_VN_2026');
      return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }) as unknown as typeof fetch;

    const result = await resolvePlaylistOrLinks(
      'https://music.youtube.com/playlist?list=PL_LOFI_VN_2026',
      { fetchFn: mockFetch }
    );

    expect(result.ok).toBe(true);
    expect(result.playlistTitle).toBe('Tuyển Tập Lofi Đêm Mưa Sài Gòn');
    expect(result.tracks).toHaveLength(2);

    expect(result.tracks[0]).toEqual({
      url: 'https://www.youtube.com/watch?v=vidAlpha001',
      title: 'Mưa Trên Phố Huế (Lofi Chill)',
      artist: 'Lofi Việt Official',
      thumbnailUrl: 'https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg',
      durationSec: 245,
      sourceType: 'youtube',
      externalId: 'vidAlpha001',
    });

    expect(result.tracks[1]).toEqual({
      url: 'https://www.youtube.com/watch?v=vidBeta0002',
      title: 'Cà Phê Sáng Chủ Nhật; Bản Đặc Biệt',
      artist: 'Acoustic Sài Gòn',
      thumbnailUrl: 'https://i.ytimg.com/vi/vidBeta0002/mqdefault.jpg',
      durationSec: 252,
      sourceType: 'youtube',
      externalId: 'vidBeta0002',
    });

    // Verify 50-track cap on parseYouTubeInitialDataFromHtml
    const seventyRenderers = Array.from({ length: 70 }, (_, idx) => ({
      playlistVideoRenderer: {
        videoId: `vidCap${String(idx).padStart(5, '0')}`,
        title: { simpleText: `Track ${idx + 1}` },
        shortBylineText: { simpleText: 'Artist' },
        lengthSeconds: '180',
      },
    }));
    const capped = parseYouTubeInitialDataFromHtml(
      buildMockYouTubePlaylistHtml('Big List', seventyRenderers)
    );
    expect(capped.tracks).toHaveLength(50);
  });

  it('falls back gracefully to primary video v=<videoId> when YouTube playlist fetch times out or fails', async () => {
    const abortingPlaylistFetch = vi.fn(
      (urlInput: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(urlInput);
        if (urlStr.includes('/playlist?list=')) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Timed out', 'AbortError'));
            });
          });
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Bài Hát Chính Khi Playlist Lỗi Mạng',
              author_name: 'Ca Sĩ Việt',
              thumbnail_url: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
    ) as unknown as typeof fetch;

    const fallbackRes = await resolvePlaylistOrLinks(
      'https://www.youtube.com/watch?v=jfKfPfyJRdk&list=PL_BROKEN_TIMEOUT',
      {
        fetchFn: abortingPlaylistFetch,
        timeoutMs: 35,
      }
    );

    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.tracks).toHaveLength(1);
    expect(fallbackRes.tracks[0].externalId).toBe('jfKfPfyJRdk');
    expect(fallbackRes.tracks[0].title).toBe('Bài Hát Chính Khi Playlist Lỗi Mạng');

    // Pure playlist URL without v= when network fails throws LinkResolutionError
    await expect(
      resolvePlaylistOrLinks('https://www.youtube.com/playlist?list=PL_PRIVATE_ONLY', {
        fetchFn: vi.fn(async () => new Response('Unavailable', { status: 503 })) as unknown as typeof fetch,
      })
    ).rejects.toBeInstanceOf(LinkResolutionError);
  });

  it('resolves SoundCloud Set/Playlist URLs (/artist/sets/slug) via SoundCloud oEmbed and offline fallback', async () => {
    const mockScOEmbed = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          title: 'Đêm Acoustic Đà Lạt by Indie Việt',
          author_name: 'Indie Việt',
          thumbnail_url: 'https://i1.sndcdn.com/artworks-dalat-set.jpg',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const scSet = await resolvePlaylistOrLinks(
      'https://soundcloud.com/indie-viet/sets/dem-acoustic-da-lat',
      { fetchFn: mockScOEmbed }
    );

    expect(scSet.ok).toBe(true);
    expect(scSet.playlistTitle).toBe('Đêm Acoustic Đà Lạt');
    expect(scSet.tracks).toHaveLength(1);
    expect(scSet.tracks[0]).toEqual({
      url: 'https://soundcloud.com/indie-viet/sets/dem-acoustic-da-lat',
      title: 'Đêm Acoustic Đà Lạt',
      artist: 'Indie Việt',
      thumbnailUrl: 'https://i1.sndcdn.com/artworks-dalat-set.jpg',
      sourceType: 'soundcloud',
      externalId: 'indie-viet/sets/dem-acoustic-da-lat',
    });

    // Offline fallback on SoundCloud set
    const scOffline = await resolvePlaylistOrLinks(
      'https://soundcloud.com/chill-maker/sets/late-night-vibes',
      {
        fetchFn: vi.fn(async () => {
          throw new Error('Offline');
        }) as unknown as typeof fetch,
      }
    );
    expect(scOffline.ok).toBe(true);
    expect(scOffline.playlistTitle).toBe('Late night vibes (Set)');
    expect(scOffline.tracks[0].artist).toBe('Chill maker');
  });

  it('handles POST /api/resolve-playlist Web Request/Response with named export and proper error codes', async () => {
    // Verify Fluid Compute serverless export conventions (named POST, no default export, no edge runtime)
    expect(typeof resolvePlaylistApiModule.POST).toBe('function');
    expect('default' in resolvePlaylistApiModule).toBe(false);
    expect('runtime' in resolvePlaylistApiModule).toBe(false);

    const okReq = new Request('http://localhost/api/resolve-playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: '/demo-tracks/dem-mua-sai-gon.wav\nhttps://cdn.example.org/lofi-rain.mp3',
      }),
    });

    const okRes = await postResolvePlaylist(okReq);
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      tracks: Array<{ title: string; sourceType: string }>;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.tracks).toHaveLength(2);
    expect(okJson.tracks[0].title).toBe('Đêm Mưa Sài Gòn');
    expect(okJson.tracks[1].sourceType).toBe('audio');

    // Verify error handling + console.error logging on invalid requests
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const badJsonReq = new Request('http://localhost/api/resolve-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      const badJsonRes = await postResolvePlaylist(badJsonReq);
      expect(badJsonRes.status).toBe(400);
      const badBody = (await badJsonRes.json()) as { ok: boolean; error: string };
      expect(badBody.ok).toBe(false);
      expect(errSpy).toHaveBeenCalled();

      const badUrlReq = new Request('http://localhost/api/resolve-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: 'javascript:alert(1)' }),
      });
      const badUrlRes = await postResolvePlaylist(badUrlReq);
      expect(badUrlRes.status).toBe(400);
      const badUrlBody = (await badUrlRes.json()) as { ok: boolean; error: string };
      expect(badUrlBody.ok).toBe(false);
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe('SoundCloud public set hydration', () => {
  const setUrl = 'https://soundcloud.com/forss/sets/soulhack';
  it.each([401, 403, 404])('rejects explicit SoundCloud HTTP %i without loading HTML', async (status) => {
    const fetchFn = vi.fn(async () => new Response(null, { status }));
    await expect(resolvePlaylistOrLinks(setUrl, { fetchFn })).rejects.toMatchObject({ statusCode: 422 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('expands stubs in playlist order, skips blocked tracks and caps the result at 50', async () => {
    const track = (id: number) => ({
      id, permalink_url: `https://m.soundcloud.com/forss/track-${id}/`,
      title: `Track ${id}`, duration: 2300, user: { username: 'Forss' },
      ...(id === 2 ? { policy: 'BLOCK' } : {}),
    });
    const fetchFn: typeof fetch = vi.fn(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/oembed') {
        return Response.json({ title: 'Soulhack by Forss', author_name: 'Forss', thumbnail_url: 'cover.jpg' });
      }
      if (url.hostname === 'api-v2.soundcloud.com') {
        const ids = url.searchParams.get('ids')!.split(',').map(Number);
        expect(ids.length).toBeLessThanOrEqual(50);
        expect(url.searchParams.get('client_id')).toBe('fixture-client');
        return Response.json(ids.reverse().map(track));
      }
      const tracks = [track(1), ...Array.from({ length: 55 }, (_, index) => ({ id: index + 2 }))];
      return new Response(`<script>window.__sc_hydration = ${JSON.stringify([
        { hydratable: 'apiClient', data: { id: 'fixture-client' } },
        { hydratable: 'playlist', data: { tracks } },
      ])};</script>`);
    });
    const result = await resolvePlaylistOrLinks(setUrl, { fetchFn });
    expect(result.playlistTitle).toBe('Soulhack');
    expect(result.tracks.map((item) => item.title)).toEqual([
      'Track 1', ...Array.from({ length: 49 }, (_, index) => `Track ${index + 3}`),
    ]);
    expect(result.tracks[0]).toMatchObject({
      url: 'https://soundcloud.com/forss/track-1', artist: 'Forss',
      thumbnailUrl: 'cover.jpg', durationSec: 2, externalId: 'forss/track-1',
    });
  });
});
