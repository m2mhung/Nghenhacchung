import { canonicalSoundCloudUrl, isReservedSoundCloudPath, SOUNDCLOUD_HOSTS, SOUNDCLOUD_ROUTE_ERROR } from '../../../shared/soundCloudLinks.js';
import type { ResolvedTrack } from '../../../shared/types.js';
import { extractYouTubeIdFromUrlClient } from './libraryStorage.js';
import type { BatchImportResult } from './types.js';

const MAX_BATCH_LINKS = 50;

const DIRECT_AUDIO_EXT_REGEX = /\.(mp3|wav|m4a|ogg|aac|flac|opus|weba)$/i;

const DEMO_TRACK_META: Record<string, { title: string; artist: string; durationSec: number }> = {
  'dem-mua-sai-gon.wav': {
    title: 'Đêm Mưa Sài Gòn',
    artist: 'NgheNhacChung Studio',
    durationSec: 15,
  },
  'lofi-chieu-cuoi-tuan.wav': {
    title: 'Lofi Chiều Cuối Tuần',
    artist: 'NgheNhacChung Studio',
    durationSec: 15,
  },
  'song-bien-hoang-hon.wav': {
    title: 'Sóng Biển Hoàng Hôn',
    artist: 'NgheNhacChung Studio',
    durationSec: 15,
  },
};

function humanizeFilenameOrSlug(raw: string): string {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const noExt = decoded.replace(/\.[a-z0-9]{2,5}$/i, '');
  const strippedPrefix = noExt.replace(/^\d{10,15}-[a-f0-9]{4,12}-/i, '');
  const cleaned = strippedPrefix.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Bản nhạc âm thanh';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function splitClientLinkCandidates(
  rawInput: string,
  maxLinks: number = MAX_BATCH_LINKS
): string[] {
  if (typeof rawInput !== 'string') return [];

  const tokens = rawInput
    .split(/[\r\n,\s;]+/)
    .map((item) => item.trim().replace(/^["'<({\[]+|["'>)}\]]+$/g, ''))
    .filter(Boolean)
    .filter((item) => !/^(\d+[.)]|[-*•#]+)$/.test(item));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    unique.push(token);
    if (unique.length >= maxLinks) break;
  }
  return unique;
}

export function isPlaylistOrMultiLinkInput(rawInput: string): boolean {
  const candidates = splitClientLinkCandidates(rawInput, 3);
  if (candidates.length > 1) return true;
  if (candidates.length === 0) return false;

  const single = candidates[0];
  try {
    const parsed = new URL(single);
    const host = parsed.hostname.toLowerCase();
    if (
      (host.endsWith('youtube.com') || host === 'youtu.be' || host === 'www.youtu.be') &&
      Boolean(parsed.searchParams.get('list')?.trim())
    ) {
      return true;
    }
    if (host === 'on.soundcloud.com') return true;
    if (SOUNDCLOUD_HOSTS.has(host)) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length >= 3 && segments[1].toLowerCase() === 'sets') {
        return true;
      }
    }
  } catch {
    // not an absolute URL
  }
  return false;
}

export function resolveSingleLinkClientFallback(rawUrl: string): ResolvedTrack | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  if (trimmed.startsWith('/demo-tracks/') && !trimmed.includes('..')) {
    const cleanPath = trimmed.split('?')[0].split('#')[0];
    const fileName = cleanPath.split('/').pop() ?? '';
    const demo = DEMO_TRACK_META[fileName];
    return {
      url: cleanPath,
      title: demo?.title ?? humanizeFilenameOrSlug(fileName),
      artist: demo?.artist ?? 'Nhạc mẫu',
      ...(demo?.durationSec ? { durationSec: demo.durationSec } : {}),
      sourceType: 'audio',
    };
  }

  if (trimmed.startsWith('/uploads/') && !trimmed.includes('..')) {
    const cleanPath = trimmed.split('?')[0].split('#')[0];
    const fileName = cleanPath.split('/').pop() ?? '';
    return {
      url: cleanPath,
      title: humanizeFilenameOrSlug(fileName),
      artist: 'Tệp tải lên',
      sourceType: 'upload',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const ytId = extractYouTubeIdFromUrlClient(trimmed);
  if (ytId) {
    return {
      url: `https://www.youtube.com/watch?v=${ytId}`,
      title: `YouTube Music (${ytId})`,
      artist: 'YouTube',
      thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      sourceType: 'youtube',
      externalId: ytId,
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (SOUNDCLOUD_HOSTS.has(host)) {
    if (isReservedSoundCloudPath(parsed)) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2) {
      const cleanScUrl = canonicalSoundCloudUrl(parsed);
      const isSet = segments.length >= 3 && segments[1].toLowerCase() === 'sets';
      const slug = isSet ? segments[2] : segments[1];
      return {
        url: cleanScUrl,
        title: isSet ? `${humanizeFilenameOrSlug(slug)} (Set)` : humanizeFilenameOrSlug(slug),
        artist: humanizeFilenameOrSlug(segments[0]),
        sourceType: 'soundcloud',
        externalId: segments.join('/'),
      };
    }
  }

  if (parsed.pathname.startsWith('/demo-tracks/') && !parsed.pathname.includes('..')) {
    const fileName = parsed.pathname.split('/').pop() ?? '';
    const demo = DEMO_TRACK_META[fileName];
    return {
      url: parsed.toString(),
      title: demo?.title ?? humanizeFilenameOrSlug(fileName),
      artist: demo?.artist ?? 'Nhạc mẫu',
      ...(demo?.durationSec ? { durationSec: demo.durationSec } : {}),
      sourceType: 'audio',
    };
  }

  if (DIRECT_AUDIO_EXT_REGEX.test(parsed.pathname)) {
    const fileName = parsed.pathname.split('/').pop() ?? 'audio';
    return {
      url: parsed.toString(),
      title: humanizeFilenameOrSlug(fileName),
      artist: parsed.hostname,
      sourceType: 'audio',
    };
  }

  return null;
}

export async function importBatchLinksClient(
  rawInput: string,
  options: { fetchFn?: typeof fetch } = {}
): Promise<BatchImportResult> {
  const candidates = splitClientLinkCandidates(rawInput, MAX_BATCH_LINKS);
  if (candidates.length === 0) {
    return {
      ok: false,
      tracks: [],
      error: 'Vui lòng dán ít nhất một đường dẫn bài hát hoặc playlist.',
    };
  }

  const fetchFn =
    options.fetchFn ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  if (fetchFn) {
    try {
      const res = await fetchFn('/api/resolve-playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: rawInput }),
      });

      if (res && res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          playlistTitle?: string;
          tracks?: ResolvedTrack[];
          skippedCount?: number;
          error?: string;
        };
        if (data.ok && Array.isArray(data.tracks) && data.tracks.length > 0) {
          return {
            ok: true,
            ...(data.playlistTitle ? { playlistTitle: data.playlistTitle } : {}),
            tracks: data.tracks,
            ...(data.skippedCount ? { skippedCount: data.skippedCount } : {}),
          };
        }
      } else if (res && res.status >= 400 && res.status < 500) {
        const errData = await res.json().catch(() => null) as { error?: unknown } | null;
        if (typeof errData?.error === 'string' || [400, 403, 404, 422].includes(res.status)) {
          return {
            ok: false,
            tracks: [],
            error: typeof errData?.error === 'string' ? errData.error : 'Đường dẫn nhạc hoặc playlist không hợp lệ.',
          };
        }
      }
    } catch {
      // Offline or local test without server running — fall back to client parser
    }
  }

  const hasReservedSoundCloudLink = candidates.some((candidate) => {
    try {
      const url = new URL(candidate);
      return SOUNDCLOUD_HOSTS.has(url.hostname) && isReservedSoundCloudPath(url);
    } catch {
      return false;
    }
  });
  const fallbackTracks: ResolvedTrack[] = [];
  const seenKeys = new Set<string>();
  let skippedCount = 0;

  for (const candidate of candidates) {
    const resolved = resolveSingleLinkClientFallback(candidate);
    if (!resolved) {
      skippedCount++;
      continue;
    }
    const key = resolved.externalId
      ? `${resolved.sourceType}:${resolved.externalId}`
      : resolved.url;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    fallbackTracks.push(resolved);
  }

  if (fallbackTracks.length === 0) {
    return {
      ok: false,
      tracks: [],
      error: hasReservedSoundCloudLink ? SOUNDCLOUD_ROUTE_ERROR : 'Không tìm thấy bài nhạc hợp lệ nào trong danh sách đã nhập.',
    };
  }

  return {
    ok: true,
    tracks: fallbackTracks,
    ...(skippedCount > 0 ? { skippedCount } : {}),
  };
}
