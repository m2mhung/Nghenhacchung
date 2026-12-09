import { describe, expect, it, vi } from 'vitest';
import { LinkResolutionError, resolveMusicLink } from '../../src/server/linkResolver.js';

describe('linkResolver', () => {
  it('resolves YouTube watch, youtu.be, music.youtube.com, shorts, and embed URLs with oEmbed metadata', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          title: 'Lofi Hip Hop Radio — Beats to Relax/Study to',
          author_name: 'Lofi Girl',
          thumbnail_url: 'https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const watchTrack = await resolveMusicLink('https://www.youtube.com/watch?v=jfKfPfyJRdk', {
      fetchFn: mockFetch,
    });
    expect(watchTrack.sourceType).toBe('youtube');
    expect(watchTrack.externalId).toBe('jfKfPfyJRdk');
    expect(watchTrack.title).toBe('Lofi Hip Hop Radio — Beats to Relax/Study to');
    expect(watchTrack.artist).toBe('Lofi Girl');

    const shortTrack = await resolveMusicLink('https://youtu.be/jfKfPfyJRdk?si=share123', {
      fetchFn: mockFetch,
    });
    expect(shortTrack.sourceType).toBe('youtube');
    expect(shortTrack.externalId).toBe('jfKfPfyJRdk');

    const ytMusicTrack = await resolveMusicLink(
      'https://music.youtube.com/watch?v=dQw4w9WgXcQ&feature=share',
      { fetchFn: mockFetch }
    );
    expect(ytMusicTrack.sourceType).toBe('youtube');
    expect(ytMusicTrack.externalId).toBe('dQw4w9WgXcQ');

    const shortsTrack = await resolveMusicLink('https://www.youtube.com/shorts/AbCdEfGh123', {
      fetchFn: mockFetch,
    });
    expect(shortsTrack.sourceType).toBe('youtube');
    expect(shortsTrack.externalId).toBe('AbCdEfGh123');

    const embedTrack = await resolveMusicLink('https://www.youtube.com/embed/AbCdEfGh123', {
      fetchFn: mockFetch,
    });
    expect(embedTrack.sourceType).toBe('youtube');
    expect(embedTrack.externalId).toBe('AbCdEfGh123');
  });

  it('falls back cleanly when oEmbed times out or fails offline', async () => {
    const slowFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })
    ) as unknown as typeof fetch;

    const ytFallback = await resolveMusicLink('https://youtu.be/jfKfPfyJRdk', {
      fetchFn: slowFetch,
      timeoutMs: 40,
    });
    expect(ytFallback.sourceType).toBe('youtube');
    expect(ytFallback.externalId).toBe('jfKfPfyJRdk');
    expect(ytFallback.title).toContain('jfKfPfyJRdk');
    expect(ytFallback.thumbnailUrl).toContain('jfKfPfyJRdk');

    const scFallback = await resolveMusicLink(
      'https://soundcloud.com/chillhopdotcom/warm-breeze-lofi',
      {
        fetchFn: vi.fn(async () => {
          throw new Error('Network offline');
        }) as unknown as typeof fetch,
      }
    );
    expect(scFallback.sourceType).toBe('soundcloud');
    expect(scFallback.title).toBe('Warm breeze lofi');
    expect(scFallback.artist).toBe('Chillhopdotcom');
  });

  it('resolves SoundCloud URLs with oEmbed metadata when available', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          title: ' Chiều Hoàng Hôn Sài Gòn ',
          author_name: ' Indie Việt ',
          thumbnail_url: 'https://i1.sndcdn.com/artworks-test.jpg',
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const sc = await resolveMusicLink('https://soundcloud.com/indie-viet/chieu-hoang-hon', {
      fetchFn: mockFetch,
    });
    expect(sc.sourceType).toBe('soundcloud');
    expect(sc.title).toBe('Chiều Hoàng Hôn Sài Gòn');
    expect(sc.artist).toBe('Indie Việt');
    expect(sc.thumbnailUrl).toBe('https://i1.sndcdn.com/artworks-test.jpg');
  });

  it('resolves direct audio URLs, demo tracks, and upload paths', async () => {
    const mp3 = await resolveMusicLink('https://cdn.music.example.org/tracks/acoustic-rain.mp3?dl=1');
    expect(mp3.sourceType).toBe('audio');
    expect(mp3.title).toBe('Acoustic rain');
    expect(mp3.url).toBe('https://cdn.music.example.org/tracks/acoustic-rain.mp3?dl=1');

    const flac = await resolveMusicLink('https://cdn.music.example.org/lossless/piano-solo.flac');
    expect(flac.sourceType).toBe('audio');
    expect(flac.title).toBe('Piano solo');

    const demoRelative = await resolveMusicLink('/demo-tracks/dem-mua-sai-gon.wav');
    expect(demoRelative.sourceType).toBe('audio');
    expect(demoRelative.title).toBe('Đêm Mưa Sài Gòn');
    expect(demoRelative.durationSec).toBe(15);

    const demoFullUrl = await resolveMusicLink(
      'http://127.0.0.1:4321/demo-tracks/dem-mua-sai-gon.wav'
    );
    expect(demoFullUrl.sourceType).toBe('audio');
    expect(demoFullUrl.title).toBe('Đêm Mưa Sài Gòn');

    const uploaded = await resolveMusicLink('/uploads/1730000000123-ab12cd34-ban-tinh-ca.m4a');
    expect(uploaded.sourceType).toBe('upload');
    expect(uploaded.title).toBe('Ban tinh ca');
  });

  it('rejects javascript:, file:, malformed, path-traversal, and unsupported HTML URLs', async () => {
    const invalidInputs = [
      '',
      '   ',
      'not-a-valid-url',
      'javascript:alert(document.cookie)',
      'file:///etc/passwd',
      'data:audio/wav;base64,UklGRg==',
      'ftp://files.example.com/song.mp3',
      '/demo-tracks/../package.json',
      'https://www.youtube.com/watch',
      'https://soundcloud.com/',
      'https://example.com/articles/top-10-songs.html',
    ];

    for (const bad of invalidInputs) {
      await expect(resolveMusicLink(bad)).rejects.toBeInstanceOf(LinkResolutionError);
    }
  });
});

describe('SoundCloud availability', () => {
  it.each(['discover/sets/personalized-tracks::123', 'you/likes', 'stream', 'search',
    'artist/sets', 'artist/followers', 'artist/station%3A%3A1'])('rejects %s before fetching', async (path) => {
    const fetchFn = vi.fn();
    await expect(resolveMusicLink(`https://soundcloud.com/${path}`, { fetchFn }))
      .rejects.toMatchObject({ name: 'LinkResolutionError', statusCode: 422 });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])('rejects explicit SoundCloud HTTP %i', async (status) => {
    const fetchFn = vi.fn(async () => new Response(null, { status }));
    await expect(resolveMusicLink('https://soundcloud.com/forss/flickermood', { fetchFn }))
      .rejects.toMatchObject({ statusCode: 422 });
  });

  it('canonicalizes mobile share redirects and strips the oEmbed author suffix', async () => {
    const fetchFn = vi.fn(async (input: string) => input.includes('on.soundcloud.com')
      ? Response.redirect('https://m.soundcloud.com/forss/flickermood/s-token/?utm_source=share')
      : Response.json({ title: 'Flickermood by Forss', author_name: 'Forss' }));
    await expect(resolveMusicLink('https://on.soundcloud.com/code', { fetchFn: fetchFn as typeof fetch }))
      .resolves.toMatchObject({
        url: 'https://soundcloud.com/forss/flickermood/s-token',
        title: 'Flickermood', artist: 'Forss',
      });
  });

  it('rejects a short share redirect to a personalized route', async () => {
    const fetchFn = vi.fn(async () => Response.redirect('https://soundcloud.com/you/likes'));
    await expect(resolveMusicLink('https://on.soundcloud.com/code', { fetchFn }))
      .rejects.toMatchObject({ statusCode: 422 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
