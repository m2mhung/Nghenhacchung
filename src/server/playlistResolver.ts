import { canonicalSoundCloudUrl, isReservedSoundCloudPath, SOUNDCLOUD_ROUTE_ERROR } from '../shared/soundCloudLinks.js';
import type { ResolvedTrack } from '../shared/types.js';
import {
  assertSoundCloudEmbedStatus,
  extractYouTubeVideoId,
  resolveSoundCloudShareUrl,
  stripSoundCloudAuthor,
  LinkResolutionError,
  resolveMusicLink,
} from './linkResolver.js';

export { LinkResolutionError };

export interface PlaylistResolverOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTracks?: number;
  concurrency?: number;
}

export interface PlaylistResolveResult {
  ok: true;
  playlistTitle?: string;
  tracks: ResolvedTrack[];
  skippedCount?: number;
  errors?: string[];
}

const DEFAULT_MAX_TRACKS = 50;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_PLAYLIST_TIMEOUT_MS = 4000;

const YOUTUBE_PLAYLIST_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'www.youtu.be',
]);

const SOUNDCLOUD_HOSTS = new Set([
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
]);

function humanizeSlug(rawSlug: string): string {
  let decoded = rawSlug;
  try {
    decoded = decodeURIComponent(rawSlug);
  } catch {
    decoded = rawSlug;
  }
  const withoutExt = decoded.replace(/\.[a-z0-9]{2,5}$/i, '');
  const cleaned = withoutExt.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Danh sách phát';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/**
 * Splits multi-line, comma-separated, or whitespace-separated link inputs,
 * removes list bullets/numbering, deduplicates, and caps at maxLinks.
 */
export function splitBatchLinkCandidates(
  input: string,
  maxLinks: number = DEFAULT_MAX_TRACKS
): string[] {
  if (typeof input !== 'string') return [];

  const rawTokens = input
    .split(/[\r\n,\s;]+/)
    .map((token) => token.trim().replace(/^["'<({\[]+|["'>)}\]]+$/g, ''))
    .filter(Boolean)
    .filter((token) => !/^(\d+[.)]|[-*•#]+)$/.test(token));

  const seen = new Set<string>();
  const unique: string[] = [];

  for (const token of rawTokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    unique.push(token);
    if (unique.length >= maxLinks) break;
  }

  return unique;
}

export function extractYouTubePlaylistId(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_PLAYLIST_HOSTS.has(host)) {
    return null;
  }
  const listParam = parsed.searchParams.get('list')?.trim() ?? '';
  if (!listParam || !/^[A-Za-z0-9_-]{2,128}$/.test(listParam)) {
    return null;
  }
  return listParam;
}

export function isSoundCloudSetUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (!SOUNDCLOUD_HOSTS.has(host)) return false;
  const segments = parsed.pathname.split('/').filter(Boolean);
  return segments.length >= 3 && segments[1].toLowerCase() === 'sets';
}

function extractYouTubeText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (!value || typeof value !== 'object') return undefined;

  const record = value as Record<string, unknown>;
  if (typeof record.simpleText === 'string' && record.simpleText.trim()) {
    return record.simpleText.trim();
  }
  if (Array.isArray(record.runs)) {
    const joined = record.runs
      .map((run) => {
        if (run && typeof run === 'object' && typeof (run as Record<string, unknown>).text === 'string') {
          return (run as Record<string, unknown>).text as string;
        }
        return '';
      })
      .join('')
      .trim();
    return joined || undefined;
  }
  return undefined;
}

function parseDurationTextToSeconds(rawText: string | undefined): number | undefined {
  if (!rawText) return undefined;
  const parts = rawText
    .trim()
    .split(':')
    .map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    return undefined;
  }
  let seconds = 0;
  for (const part of parts) {
    seconds = seconds * 60 + part;
  }
  return seconds > 0 ? Math.round(seconds) : undefined;
}

function extractBalancedJsonObject(source: string, startBraceIndex: number): string | null {
  if (startBraceIndex < 0 || startBraceIndex >= source.length || source[startBraceIndex] !== '{') {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBraceIndex; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIndex, i + 1);
      }
    }
  }

  return null;
}

function extractYtInitialDataObject(html: string): Record<string, unknown> | null {
  const markers = [
    'var ytInitialData =',
    'window["ytInitialData"] =',
    "window['ytInitialData'] =",
    'ytInitialData =',
  ];

  for (const marker of markers) {
    let searchFrom = 0;
    while (searchFrom < html.length) {
      const idx = html.indexOf(marker, searchFrom);
      if (idx === -1) break;

      let cursor = idx + marker.length;
      while (cursor < html.length && /\s/.test(html[cursor])) {
        cursor++;
      }

      if (html[cursor] === '{') {
        const jsonSlice = extractBalancedJsonObject(html, cursor);
        if (jsonSlice) {
          try {
            const parsed = JSON.parse(jsonSlice) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            // Try next occurrence if any
          }
        }
      } else if (html.slice(cursor, cursor + 11) === 'JSON.parse(') {
        const quoteChar = html[cursor + 11];
        if (quoteChar === '"' || quoteChar === "'") {
          let endIdx = cursor + 12;
          let esc = false;
          while (endIdx < html.length) {
            const c = html[endIdx];
            if (esc) {
              esc = false;
            } else if (c === '\\') {
              esc = true;
            } else if (c === quoteChar) {
              break;
            }
            endIdx++;
          }
          if (endIdx < html.length) {
            const rawLiteral = html.slice(cursor + 11, endIdx + 1);
            try {
              const decodedStr =
                quoteChar === '"'
                  ? (JSON.parse(rawLiteral) as string)
                  : rawLiteral.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
              const parsed = JSON.parse(decodedStr) as unknown;
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
              }
            } catch {
              // ignore malformed JSON.parse block
            }
          }
        }
      }

      searchFrom = idx + marker.length;
    }
  }

  return null;
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractYouTubePlaylistTitle(
  initialData: Record<string, unknown>,
  html: string
): string | undefined {
  const metadata = initialData.metadata as Record<string, unknown> | undefined;
  const metaRenderer = metadata?.playlistMetadataRenderer as Record<string, unknown> | undefined;
  const fromMeta = extractYouTubeText(metaRenderer?.title);
  if (fromMeta) return fromMeta;

  const header = initialData.header as Record<string, unknown> | undefined;
  const playlistHeader = header?.playlistHeaderRenderer as Record<string, unknown> | undefined;
  const fromHeader = extractYouTubeText(playlistHeader?.title);
  if (fromHeader) return fromHeader;

  const pageHeader = header?.pageHeaderRenderer as Record<string, unknown> | undefined;
  const fromPageHeader = extractYouTubeText(pageHeader?.pageTitle);
  if (fromPageHeader) return fromPageHeader;

  const microformat = initialData.microformat as Record<string, unknown> | undefined;
  const microRenderer = microformat?.microformatDataRenderer as Record<string, unknown> | undefined;
  const fromMicro = extractYouTubeText(microRenderer?.title);
  if (fromMicro) return fromMicro;

  const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleTagMatch?.[1]) {
    const cleaned = decodeBasicHtmlEntities(titleTagMatch[1])
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .trim();
    if (cleaned && cleaned.toLowerCase() !== 'youtube') {
      return cleaned;
    }
  }

  return undefined;
}

function parseVideoRendererNode(node: Record<string, unknown>): ResolvedTrack | null {
  const videoId = typeof node.videoId === 'string' ? node.videoId.trim() : '';
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
    return null;
  }

  if (node.isPlayable === false) {
    return null;
  }

  const title = extractYouTubeText(node.title) ?? `YouTube Music (${videoId})`;
  const artist =
    extractYouTubeText(node.shortBylineText) ??
    extractYouTubeText(node.longBylineText) ??
    'YouTube';

  let thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const thumbObj = node.thumbnail as Record<string, unknown> | undefined;
  const thumbnails = Array.isArray(thumbObj?.thumbnails) ? thumbObj.thumbnails : [];
  for (let i = thumbnails.length - 1; i >= 0; i--) {
    const candidate = thumbnails[i] as Record<string, unknown> | undefined;
    const rawThumbUrl = typeof candidate?.url === 'string' ? candidate.url.trim() : '';
    if (!rawThumbUrl) continue;
    if (rawThumbUrl.startsWith('https://') || rawThumbUrl.startsWith('http://')) {
      thumbnailUrl = rawThumbUrl;
      break;
    }
    if (rawThumbUrl.startsWith('//')) {
      thumbnailUrl = `https:${rawThumbUrl}`;
      break;
    }
  }

  let durationSec: number | undefined;
  if (node.lengthSeconds !== undefined && node.lengthSeconds !== null) {
    const parsedSec = Number(node.lengthSeconds);
    if (Number.isFinite(parsedSec) && parsedSec > 0) {
      durationSec = Math.round(parsedSec);
    }
  }
  if (!durationSec) {
    durationSec = parseDurationTextToSeconds(extractYouTubeText(node.lengthText));
  }

  return {
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title,
    artist,
    thumbnailUrl,
    ...(durationSec ? { durationSec } : {}),
    sourceType: 'youtube',
    externalId: videoId,
  };
}

export function parseYouTubeInitialDataFromHtml(
  html: string,
  maxTracks: number = DEFAULT_MAX_TRACKS
): { playlistTitle?: string; tracks: ResolvedTrack[] } {
  const initialData = extractYtInitialDataObject(html);
  if (!initialData) {
    return { tracks: [] };
  }

  const playlistTitle = extractYouTubePlaylistTitle(initialData, html);
  const tracks: ResolvedTrack[] = [];
  const seenVideoIds = new Set<string>();

  const visit = (node: unknown, depth: number): void => {
    if (tracks.length >= maxTracks || depth > 36 || !node || typeof node !== 'object') {
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        if (tracks.length >= maxTracks) break;
        visit(item, depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    const rendererCandidate =
      record.playlistVideoRenderer ?? record.playlistPanelVideoRenderer;
    if (rendererCandidate && typeof rendererCandidate === 'object' && !Array.isArray(rendererCandidate)) {
      const parsedTrack = parseVideoRendererNode(rendererCandidate as Record<string, unknown>);
      if (parsedTrack?.externalId && !seenVideoIds.has(parsedTrack.externalId)) {
        seenVideoIds.add(parsedTrack.externalId);
        tracks.push(parsedTrack);
        if (tracks.length >= maxTracks) return;
      }
    }

    for (const key of Object.keys(record)) {
      if (key === 'playlistVideoRenderer' || key === 'playlistPanelVideoRenderer') {
        continue;
      }
      if (tracks.length >= maxTracks) break;
      visit(record[key], depth + 1);
    }
  };

  visit(initialData, 0);

  return {
    ...(playlistTitle ? { playlistTitle } : {}),
    tracks,
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveYouTubePlaylist(
  parsedUrl: URL,
  listId: string,
  options: Required<Pick<PlaylistResolverOptions, 'timeoutMs' | 'maxTracks'>> & {
    fetchFn?: typeof fetch;
  }
): Promise<{ playlistTitle?: string; tracks: ResolvedTrack[] }> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const primaryVideoId = extractYouTubeVideoId(parsedUrl);
  const playlistPageUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}&hl=vi`;

  if (fetchFn) {
    try {
      const res = await fetchWithTimeout(
        playlistPageUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
          },
        },
        fetchFn,
        options.timeoutMs
      );

      if (res.ok) {
        const html = await res.text();
        const extracted = parseYouTubeInitialDataFromHtml(html, options.maxTracks);
        if (extracted.tracks.length > 0) {
          return extracted;
        }
      }
    } catch {
      // Fall through to primaryVideoId fallback if available
    }
  }

  // Graceful fallback: if YouTube playlist HTML fetch fails/times out AND URL has v=<videoId>
  if (primaryVideoId) {
    const primaryTrack = await resolveMusicLink(
      `https://www.youtube.com/watch?v=${primaryVideoId}`,
      {
        fetchFn,
        timeoutMs: Math.min(options.timeoutMs, 2500),
      }
    );
    return {
      tracks: [primaryTrack],
    };
  }

  throw new LinkResolutionError(
    'Không thể tải danh sách phát YouTube hoặc playlist đang ở chế độ riêng tư.',
    502
  );
}

interface SoundCloudHydrationTrack {
  id?: number;
  permalink_url?: string;
  title?: string;
  policy?: string;
  streamable?: boolean;
  user?: { username?: string };
  publisher_metadata?: { artist?: string };
  artwork_url?: string;
  duration?: number;
}

async function expandSoundCloudHydration(
  url: string,
  fetchFn: typeof fetch,
  options: { timeoutMs: number; maxTracks: number },
  artist: string,
  thumbnailUrl?: string
): Promise<ResolvedTrack[]> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  try {
    const response = await fetchFn(url, { signal, redirect: 'error' });
    if (!response.ok) return [];
    const html = await response.text();
    const json = /window\.__sc_hydration\s*=\s*(\[[\s\S]*?\])\s*;?\s*<\/script>/i.exec(html)?.[1];
    if (!json) return [];
    const entries = JSON.parse(json) as Array<{
      hydratable: string;
      data?: { tracks?: SoundCloudHydrationTrack[]; id?: string };
    }>;
    if (!Array.isArray(entries)) return [];
    const tracks = entries.find((entry) => entry.hydratable === 'playlist')?.data?.tracks;
    if (!Array.isArray(tracks)) return [];
    const clientId = entries.find((entry) => entry.hydratable === 'apiClient')?.data?.id;
    const eligible = tracks.filter((track) => track && track.policy !== 'BLOCK' && track.streamable !== false);
    const resolved: ResolvedTrack[] = [];

    for (let offset = 0; offset < eligible.length && resolved.length < options.maxTracks; offset += 50) {
      const batch = eligible.slice(offset, offset + 50);
      const ids = batch.filter((item) => !item.permalink_url || !item.title)
        .map((item) => item.id).filter(Number.isSafeInteger);
      const lookups = new Map<number, SoundCloudHydrationTrack>();
      if (ids.length && typeof clientId === 'string' && clientId && !signal.aborted) {
        try {
          const endpoint = new URL('https://api-v2.soundcloud.com/tracks');
          endpoint.search = new URLSearchParams({ ids: ids.join(','), client_id: clientId }).toString();
          const result = await fetchFn(endpoint.toString(), { signal, redirect: 'error' });
          if (result.ok) {
            const items: SoundCloudHydrationTrack[] = await result.json();
            for (const item of items) {
              if (typeof item?.id === 'number') lookups.set(item.id, item);
            }
          }
        } catch {
          // Inline tracks are still available when the public lookup fails.
        }
      }
      for (const inline of batch) {
        if (resolved.length >= options.maxTracks) break;
        const item = inline.permalink_url && inline.title ? inline : lookups.get(inline.id ?? -1);
        if (!item?.title || !item.permalink_url || item.policy === 'BLOCK' || item.streamable === false) continue;
        let parsed: URL;
        try {
          parsed = new URL(item.permalink_url);
        } catch {
          continue;
        }
        if (!SOUNDCLOUD_HOSTS.has(parsed.hostname) || isReservedSoundCloudPath(parsed)) continue;
        const trackUrl = canonicalSoundCloudUrl(parsed);
        resolved.push({
          url: trackUrl,
          title: item.title,
          artist: item.user?.username || item.publisher_metadata?.artist || artist,
          thumbnailUrl: item.artwork_url || thumbnailUrl,
          durationSec: typeof item.duration === 'number' && item.duration > 0
            ? Math.round(item.duration / 1000)
            : undefined,
          sourceType: 'soundcloud',
          externalId: trackUrl.slice('https://soundcloud.com/'.length),
        });
      }
    }
    return resolved;
  } catch {
    return [];
  }
}

async function resolveSoundCloudSet(
  parsedUrl: URL,
  options: Required<Pick<PlaylistResolverOptions, 'timeoutMs' | 'maxTracks'>> & {
    fetchFn?: typeof fetch;
  }
): Promise<{ playlistTitle?: string; tracks: ResolvedTrack[] }> {
  const segments = parsedUrl.pathname.split('/').filter(Boolean);
  const artistSlug = segments[0];
  const setSlug = segments[2];
  if (isReservedSoundCloudPath(parsedUrl)) throw new LinkResolutionError(SOUNDCLOUD_ROUTE_ERROR, 422);
  const cleanScUrl = canonicalSoundCloudUrl(parsedUrl);
  const oembedUrl = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(cleanScUrl)}`;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  let rawTitle: string | undefined;
  let authorName: string | undefined;
  let thumbnailUrl: string | undefined;
  let embeddedTracks: ResolvedTrack[] = [];

  if (fetchFn) {
    try {
      const res = await fetchWithTimeout(
        oembedUrl,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
        fetchFn,
        options.timeoutMs
      );
      assertSoundCloudEmbedStatus(res.status);
      if (res.ok) {
        const data = (await res.json()) as Record<string, unknown>;
        if (typeof data.title === 'string' && data.title.trim()) {
          rawTitle = data.title.trim();
        }
        if (typeof data.author_name === 'string' && data.author_name.trim()) {
          authorName = data.author_name.trim();
        }
        if (typeof data.thumbnail_url === 'string' && data.thumbnail_url.trim()) {
          thumbnailUrl = data.thumbnail_url.trim();
        }

        if (Array.isArray(data.tracks)) {
          for (const rawItem of data.tracks) {
            if (embeddedTracks.length >= options.maxTracks) break;
            if (!rawItem || typeof rawItem !== 'object') continue;
            const item = rawItem as Record<string, unknown>;
            const itemUrl =
              typeof item.permalink_url === 'string'
                ? item.permalink_url.trim()
                : typeof item.url === 'string'
                  ? item.url.trim()
                  : '';
            if (!itemUrl) continue;
            const itemTitle =
              typeof item.title === 'string' && item.title.trim()
                ? item.title.trim()
                : humanizeSlug(itemUrl.split('/').filter(Boolean).pop() ?? 'soundcloud-track');
            const itemArtist =
              typeof item.artist === 'string' && item.artist.trim()
                ? item.artist.trim()
                : authorName ?? humanizeSlug(artistSlug);
            const itemDurationSec =
              typeof item.duration === 'number' && item.duration > 0
                ? Math.round(item.duration > 10000 ? item.duration / 1000 : item.duration)
                : typeof item.durationSec === 'number' && item.durationSec > 0
                  ? Math.round(item.durationSec)
                  : undefined;

            embeddedTracks.push({
              url: itemUrl,
              title: itemTitle,
              artist: itemArtist,
              thumbnailUrl:
                typeof item.artwork_url === 'string' && item.artwork_url.trim()
                  ? item.artwork_url.trim()
                  : thumbnailUrl,
              ...(itemDurationSec ? { durationSec: itemDurationSec } : {}),
              sourceType: 'soundcloud',
              externalId: itemUrl.replace(/^https?:\/\/[^/]+\//i, ''),
            });
          }
        }
      }
    } catch (error) {
      if (error instanceof LinkResolutionError) throw error;
      // Fall back cleanly to slug-derived metadata
    }
  }

  const resolvedArtist = authorName ?? humanizeSlug(artistSlug);
  const setTitle = stripSoundCloudAuthor(rawTitle, authorName) ?? `${humanizeSlug(setSlug)} (Set)`;
  if (fetchFn && embeddedTracks.length === 0) {
    embeddedTracks = await expandSoundCloudHydration(
      cleanScUrl, fetchFn, options, resolvedArtist, thumbnailUrl
    );
  }

  if (embeddedTracks.length > 0) {
    return {
      playlistTitle: setTitle,
      tracks: embeddedTracks,
    };
  }

  return {
    playlistTitle: setTitle,
    tracks: [
      {
        url: cleanScUrl,
        title: setTitle,
        artist: resolvedArtist,
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        sourceType: 'soundcloud',
        externalId: `${artistSlug}/sets/${setSlug}`,
      },
    ],
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const safeConcurrency = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await mapper(items[current], current);
    }
  };

  await Promise.all(Array.from({ length: safeConcurrency }, () => worker()));
  return results;
}

function getResolvedTrackDedupKey(track: ResolvedTrack): string {
  if (track.sourceType === 'youtube' && track.externalId) {
    return `youtube:${track.externalId}`;
  }
  if (track.sourceType === 'soundcloud' && track.externalId) {
    return `soundcloud:${track.externalId.toLowerCase()}`;
  }
  return `url:${track.url}`;
}

async function resolveCandidateItem(
  candidate: string,
  options: Required<Pick<PlaylistResolverOptions, 'timeoutMs' | 'maxTracks'>> & {
    fetchFn?: typeof fetch;
  }
): Promise<{ playlistTitle?: string; tracks: ResolvedTrack[] }> {
  if (!candidate.startsWith('/demo-tracks/') && !candidate.startsWith('/uploads/')) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(candidate);
    } catch {
      parsed = null;
    }

    if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
      const listId = extractYouTubePlaylistId(parsed);
      if (listId) {
        return resolveYouTubePlaylist(parsed, listId, options);
      }
      if (parsed.hostname === 'on.soundcloud.com') {
        parsed = await resolveSoundCloudShareUrl(parsed, options.fetchFn ?? globalThis.fetch, options.timeoutMs);
        candidate = parsed.href;
      }
      if (isSoundCloudSetUrl(parsed)) {
        return resolveSoundCloudSet(parsed, options);
      }
    }
  }

  const singleTrack = await resolveMusicLink(candidate, {
    fetchFn: options.fetchFn,
    timeoutMs: Math.min(options.timeoutMs, 2500),
  });
  return { tracks: [singleTrack] };
}

export async function resolvePlaylistOrLinks(
  input: string,
  options: PlaylistResolverOptions = {}
): Promise<PlaylistResolveResult> {
  if (typeof input !== 'string' || !input.trim()) {
    throw new LinkResolutionError('Vui lòng nhập đường dẫn bài hát hoặc danh sách phát.');
  }

  const maxTracks = Math.max(1, Math.min(options.maxTracks ?? DEFAULT_MAX_TRACKS, DEFAULT_MAX_TRACKS));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, 10));
  const timeoutMs = options.timeoutMs ?? DEFAULT_PLAYLIST_TIMEOUT_MS;

  const candidates = splitBatchLinkCandidates(input, maxTracks);
  if (candidates.length === 0) {
    throw new LinkResolutionError('Không tìm thấy đường dẫn nhạc hợp lệ nào trong nội dung đã dán.');
  }

  type CandidateOutcome =
    | { ok: true; playlistTitle?: string; tracks: ResolvedTrack[] }
    | { ok: false; error: unknown; message: string };

  const outcomes = await mapWithConcurrency<string, CandidateOutcome>(
    candidates,
    concurrency,
    async (candidate) => {
      try {
        const res = await resolveCandidateItem(candidate, {
          fetchFn: options.fetchFn,
          timeoutMs,
          maxTracks,
        });
        return {
          ok: true,
          playlistTitle: res.playlistTitle,
          tracks: res.tracks,
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Không thể giải mã đường dẫn nhạc.';
        return {
          ok: false,
          error: err,
          message,
        };
      }
    }
  );

  const tracks: ResolvedTrack[] = [];
  const seenTrackKeys = new Set<string>();
  const errors: string[] = [];
  let skippedCount = 0;
  let playlistTitle: string | undefined;
  let firstError: unknown = null;

  for (const outcome of outcomes) {
    if (!outcome.ok) {
      skippedCount++;
      errors.push(outcome.message);
      if (!firstError) firstError = outcome.error;
      continue;
    }

    if (!playlistTitle && outcome.playlistTitle) {
      playlistTitle = outcome.playlistTitle;
    }

    for (const track of outcome.tracks) {
      if (tracks.length >= maxTracks) break;
      const key = getResolvedTrackDedupKey(track);
      if (seenTrackKeys.has(key)) continue;
      seenTrackKeys.add(key);
      tracks.push(track);
    }

    if (tracks.length >= maxTracks) break;
  }

  if (tracks.length === 0) {
    if (firstError instanceof LinkResolutionError) {
      throw firstError;
    }
    throw new LinkResolutionError(
      errors[0] ?? 'Không thể giải mã bất kỳ bài nhạc nào từ đường dẫn đã nhập.'
    );
  }

  return {
    ok: true,
    ...(playlistTitle ? { playlistTitle } : {}),
    tracks,
    ...(skippedCount > 0 ? { skippedCount, errors } : {}),
  };
}
