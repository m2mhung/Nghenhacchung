import path from 'node:path';
import type { ResolvedTrack } from '../shared/types.js';
import { findDemoTrackByFilename } from './demoTracks.js';

export class LinkResolutionError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'LinkResolutionError';
    this.statusCode = statusCode;
  }
}

export interface LinkResolverOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const DIRECT_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.opus',
  '.weba',
]);

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const SOUNDCLOUD_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
]);

function humanizeSlug(rawSlug: string): string {
  let decoded = rawSlug;
  try {
    decoded = decodeURIComponent(rawSlug);
  } catch {
    decoded = rawSlug;
  }
  const withoutExt = decoded.replace(/\.[a-z0-9]{2,5}$/i, '');
  // Strip leading timestamp-hex upload prefix if present (e.g. "1730000000000-a1b2c3-my-song")
  const strippedUploadPrefix = withoutExt.replace(/^\d{10,15}-[a-f0-9]{4,12}-/i, '');
  const cleaned = strippedUploadPrefix.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Bản nhạc âm thanh';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function extractYouTubeVideoId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    return /^[A-Za-z0-9_-]{6,20}$/.test(seg) ? seg : null;
  }

  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (parsed.pathname === '/watch' || segments[0] === 'watch') {
    const v = parsed.searchParams.get('v') ?? '';
    return /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
  }

  if (
    (segments[0] === 'shorts' ||
      segments[0] === 'embed' ||
      segments[0] === 'live' ||
      segments[0] === 'v') &&
    segments[1]
  ) {
    const id = segments[1];
    return /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  }

  return null;
}

interface OEmbedResult {
  title?: string;
  authorName?: string;
  thumbnailUrl?: string;
}

async function fetchOEmbedSafe(
  oembedEndpoint: string,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<OEmbedResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(oembedEndpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Record<string, unknown>;
    return {
      title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : undefined,
      authorName:
        typeof data.author_name === 'string' && data.author_name.trim()
          ? data.author_name.trim()
          : undefined,
      thumbnailUrl:
        typeof data.thumbnail_url === 'string' && data.thumbnail_url.trim()
          ? data.thumbnail_url.trim()
          : undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveMusicLink(
  rawUrl: string,
  options: LinkResolverOptions = {}
): Promise<ResolvedTrack> {
  if (typeof rawUrl !== 'string') {
    throw new LinkResolutionError('Vui lòng nhập đường dẫn nhạc hợp lệ.');
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new LinkResolutionError('Đường dẫn nhạc trống hoặc quá dài.');
  }

  // Handle safe relative server paths (/demo-tracks/* and /uploads/*)
  if (trimmed.startsWith('/demo-tracks/') || trimmed.startsWith('/uploads/')) {
    if (trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
      throw new LinkResolutionError('Đường dẫn tệp nội bộ không hợp lệ.');
    }
    const cleanPath = trimmed.split('?')[0].split('#')[0];
    const baseName = path.posix.basename(cleanPath);
    if (!baseName) {
      throw new LinkResolutionError('Không tìm thấy tên tệp âm thanh.');
    }

    if (cleanPath.startsWith('/demo-tracks/')) {
      const demo = findDemoTrackByFilename(baseName);
      if (demo) {
        return {
          url: cleanPath,
          title: demo.title,
          artist: demo.artist,
          durationSec: demo.durationSec,
          sourceType: 'audio',
        };
      }
      return {
        url: cleanPath,
        title: humanizeSlug(baseName),
        artist: 'Nhạc mẫu',
        sourceType: 'audio',
      };
    }

    return {
      url: cleanPath,
      title: humanizeSlug(baseName),
      artist: 'Tệp tải lên',
      sourceType: 'upload',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new LinkResolutionError('Đường dẫn URL không đúng định dạng.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new LinkResolutionError(
      `Giao thức "${parsed.protocol}" không được hỗ trợ. Chỉ chấp nhận http:// hoặc https://.`
    );
  }

  if (!parsed.hostname) {
    throw new LinkResolutionError('Thiếu tên miền trong đường dẫn URL.');
  }

  const host = parsed.hostname.toLowerCase();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 2500;

  // 1. YouTube & YouTube Music
  if (host === 'youtu.be' || host === 'www.youtu.be' || YOUTUBE_HOSTS.has(host)) {
    const videoId = extractYouTubeVideoId(parsed);
    if (!videoId) {
      throw new LinkResolutionError('Không tìm thấy mã video hợp lệ trong link YouTube.');
    }
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const defaultThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const meta = fetchFn ? await fetchOEmbedSafe(oembedUrl, fetchFn, timeoutMs) : null;

    return {
      url: canonicalUrl,
      title: meta?.title ?? `YouTube Music (${videoId})`,
      artist: meta?.authorName ?? 'YouTube',
      thumbnailUrl: meta?.thumbnailUrl ?? defaultThumb,
      sourceType: 'youtube',
      externalId: videoId,
    };
  }

  // 2. SoundCloud
  if (SOUNDCLOUD_HOSTS.has(host)) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0 || (host !== 'on.soundcloud.com' && segments.length < 2)) {
      throw new LinkResolutionError('Link SoundCloud cần trỏ tới một bài nhạc cụ thể.');
    }
    const cleanScUrl = `${parsed.origin}${parsed.pathname}`;
    const oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(cleanScUrl)}`;
    const meta = fetchFn ? await fetchOEmbedSafe(oembedUrl, fetchFn, timeoutMs) : null;
    const trackSlug = segments[segments.length - 1];
    const artistSlug = segments.length >= 2 ? segments[0] : 'SoundCloud';

    return {
      url: cleanScUrl,
      title: meta?.title ?? humanizeSlug(trackSlug),
      artist: meta?.authorName ?? humanizeSlug(artistSlug),
      thumbnailUrl: meta?.thumbnailUrl,
      sourceType: 'soundcloud',
      externalId: segments.join('/'),
    };
  }

  // 3. Full URL pointing to /demo-tracks/* or /uploads/*
  if (parsed.pathname.startsWith('/demo-tracks/') && !parsed.pathname.includes('..')) {
    const baseName = path.posix.basename(parsed.pathname);
    const demo = findDemoTrackByFilename(baseName);
    return {
      url: parsed.toString(),
      title: demo?.title ?? humanizeSlug(baseName),
      artist: demo?.artist ?? 'Nhạc mẫu',
      durationSec: demo?.durationSec,
      sourceType: 'audio',
    };
  }

  if (parsed.pathname.startsWith('/uploads/') && !parsed.pathname.includes('..')) {
    const baseName = path.posix.basename(parsed.pathname);
    return {
      url: parsed.toString(),
      title: humanizeSlug(baseName),
      artist: 'Tệp tải lên',
      sourceType: 'upload',
    };
  }

  // 4. Direct Audio File URLs (.mp3, .wav, .m4a, .ogg, .aac, .flac, .opus, .weba)
  const ext = path.posix.extname(parsed.pathname).toLowerCase();
  if (DIRECT_AUDIO_EXTENSIONS.has(ext)) {
    const baseName = path.posix.basename(parsed.pathname);
    return {
      url: parsed.toString(),
      title: humanizeSlug(baseName),
      artist: parsed.hostname,
      sourceType: 'audio',
    };
  }

  throw new LinkResolutionError(
    'Link nhạc chưa được hỗ trợ. Hãy dán link YouTube, SoundCloud hoặc link tệp âm thanh trực tiếp (.mp3, .wav, .m4a, .ogg, .aac, .flac).'
  );
}
