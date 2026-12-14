import type { RequestHandler } from 'express';
import {
  canonicalSoundCloudUrl,
  isReservedSoundCloudPath,
  SOUNDCLOUD_HOSTS,
  SOUNDCLOUD_ROUTE_ERROR,
} from '../shared/soundCloudLinks.js';
import { AudioProxyError, validateSafeExternalUrl } from './audioProxy.js';
import { LinkResolutionError, resolveSoundCloudShareUrl } from './linkResolver.js';
import {
  defaultPinnedStreamRequest,
  openValidatedMediaStream,
  YouTubeAudioStreamError,
  type YouTubeAudioStreamOptions,
} from './youtubeAudioStream.js';

const DEFAULT_SOUNDCLOUD_AUDIO_TIMEOUT_MS = 3500;
const MAX_SOUNDCLOUD_AUDIO_TIMEOUT_MS = 4000;
const CACHE_TTL_MS = 90_000;
const MAX_CACHE_ENTRIES = 128;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const NO_PROGRESSIVE = 'No progressive SoundCloud audio stream available; falling back to widget iframe.';

export class SoundCloudAudioStreamError extends Error {
  readonly fallback = 'iframe' as const;

  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

export type SoundCloudAudioStreamOptions = Pick<
  YouTubeAudioStreamOptions,
  'fetchFn' | 'lookupFn' | 'requestFn' | 'timeoutMs' | 'maxRedirects' | 'disableCache'
>;

interface ProgressiveAudio {
  url: string;
  mimeType: string;
}

interface Sound {
  policy?: string;
  streamable?: boolean;
  track_authorization?: string;
  media?: { transcodings?: Array<{ url?: string; format?: { protocol?: string; mime_type?: string } }> };
}

const progressiveCache = new Map<string, { audio: ProgressiveAudio; expiresAt: number }>();

export function clearSoundCloudAudioStreamCache(): void {
  progressiveCache.clear();
}

function deadline(options: SoundCloudAudioStreamOptions): number {
  return Date.now() + Math.min(MAX_SOUNDCLOUD_AUDIO_TIMEOUT_MS,
    Math.max(1, options.timeoutMs ?? DEFAULT_SOUNDCLOUD_AUDIO_TIMEOUT_MS));
}

function normalizeError(error: unknown): SoundCloudAudioStreamError {
  if (error instanceof SoundCloudAudioStreamError) return error;
  if (error instanceof AudioProxyError || error instanceof LinkResolutionError ||
      error instanceof YouTubeAudioStreamError) {
    return new SoundCloudAudioStreamError(error.statusCode, error.message);
  }
  return new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);
}

function parseTrackUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SoundCloudAudioStreamError(400, 'Missing or invalid SoundCloud track URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !SOUNDCLOUD_HOSTS.has(parsed.hostname) ||
      parsed.username || parsed.password || parsed.port) {
    throw new SoundCloudAudioStreamError(400, 'Invalid SoundCloud track URL.');
  }
  if (isReservedSoundCloudPath(parsed)) {
    throw new SoundCloudAudioStreamError(422, SOUNDCLOUD_ROUTE_ERROR);
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parsed.hostname !== 'on.soundcloud.com' && parts.length !== 2) {
    throw new SoundCloudAudioStreamError(400, 'Expected a single SoundCloud track URL.');
  }
  return parsed;
}

function withinDeadline<T>(operation: () => Promise<T>, deadlineAtMs: number): Promise<T> {
  const remaining = deadlineAtMs - Date.now();
  const error = new SoundCloudAudioStreamError(502, 'SoundCloud audio request timed out.');
  if (remaining <= 0) return Promise.reject(error);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(error), remaining);
    Promise.resolve().then(operation).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function requestMetadata(
  url: string,
  options: SoundCloudAudioStreamOptions,
  deadlineAtMs: number
): Promise<Response> {
  const target = await withinDeadline(() => validateSafeExternalUrl(url, options.lookupFn), deadlineAtMs);
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) throw new SoundCloudAudioStreamError(502, 'SoundCloud audio request timed out.');
  if (options.fetchFn) {
    return withinDeadline(() => options.fetchFn!(target.url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining),
    }), deadlineAtMs);
  }

  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': 'NgheNhacChung-SoundCloudAudio/1.0', 'Accept-Encoding': 'identity' };
    const req = defaultPinnedStreamRequest(target, headers, remaining, (res) => {
      const status = res.statusCode ?? 502;
      const responseHeaders = new Headers();
      if (res.headers.location) responseHeaders.set('location', res.headers.location);
      if (status !== 200) {
        res.on('error', reject);
        res.destroy();
        resolve(new Response(null, { status, headers: responseHeaders }));
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_METADATA_BYTES) {
          req.destroy(new Error('SoundCloud metadata exceeds the size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve(new Response(Buffer.concat(chunks).toString('utf8'))));
    });
    const timer = setTimeout(() => req.destroy(new Error('SoundCloud metadata timed out.')), remaining);
    req.once('error', reject);
    req.once('close', () => clearTimeout(timer));
    req.end();
  });
}

async function readMetadata<T>(
  url: string,
  options: SoundCloudAudioStreamOptions,
  deadlineAtMs: number,
  read: (response: Response) => Promise<T>
): Promise<T> {
  for (let redirects = options.maxRedirects ?? 3; ; redirects--) {
    const response = await requestMetadata(url, options, deadlineAtMs);
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location && redirects > 0) {
      await response.body?.cancel();
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);
    }
    return withinDeadline(() => read(response), deadlineAtMs);
  }
}

function readHydration(html: string): unknown {
  const marker = /window\.__sc_hydration\s*=\s*\[/.exec(html);
  if (!marker) return null;
  const start = marker.index + marker[0].length - 1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (inString && char === '\\') {
      i++;
    } else if (char === '"') {
      inString = !inString;
    } else if (!inString && char === '[') {
      depth++;
    } else if (!inString && char === ']' && --depth === 0) {
      return JSON.parse(html.slice(start, i + 1));
    }
  }
  return null;
}

export async function resolveSoundCloudProgressiveAudio(
  rawUrl: string,
  options: SoundCloudAudioStreamOptions = {},
  deadlineAtMs = deadline(options)
): Promise<ProgressiveAudio> {
  try {
    let parsed = parseTrackUrl(rawUrl);
    if (parsed.hostname === 'on.soundcloud.com') {
      let shareError: unknown;
      parsed = await resolveSoundCloudShareUrl(parsed, async (url) => {
        try {
          const response = await requestMetadata(String(url), options, deadlineAtMs);
          await response.body?.cancel();
          return response;
        } catch (error) {
          shareError = error;
          throw error;
        }
      }, Math.max(1, deadlineAtMs - Date.now()));
      if (shareError) throw shareError;
      if (parsed.hostname === 'on.soundcloud.com') throw new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);
      parsed = parseTrackUrl(parsed.href);
    }

    const trackUrl = canonicalSoundCloudUrl(parsed);
    const useCache = !options.disableCache && !options.fetchFn && !options.lookupFn;
    const cached = useCache ? progressiveCache.get(trackUrl) : undefined;
    if (cached && cached.expiresAt > Date.now()) return cached.audio;
    const html = await readMetadata(trackUrl, options, deadlineAtMs, (response) => response.text());
    const hydration = readHydration(html);
    if (!Array.isArray(hydration)) throw new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);

    const sound: Sound | undefined = hydration.find((entry) => entry?.hydratable === 'sound')?.data ??
      hydration.find((entry) => entry?.data?.media?.transcodings)?.data ??
      hydration.find((entry) => entry?.media?.transcodings);
    if (sound?.policy === 'BLOCK' || sound?.streamable === false) {
      throw new SoundCloudAudioStreamError(422, 'Track is blocked or not streamable.');
    }
    const clientId: unknown = hydration.find((entry) => entry?.hydratable === 'apiClient')?.data?.id;
    const progressive = sound?.media?.transcodings?.filter((item) =>
      item?.format?.protocol === 'progressive' && item.format.mime_type?.startsWith('audio/'));
    const transcoding = progressive?.find((item) => item.format?.mime_type?.startsWith('audio/mpeg')) ??
      progressive?.[0];
    if (typeof clientId !== 'string' || !clientId || !transcoding?.url) {
      throw new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);
    }

    const mediaUrl = new URL(transcoding.url);
    mediaUrl.searchParams.set('client_id', clientId);
    if (sound?.track_authorization) {
      mediaUrl.searchParams.set('track_authorization', sound.track_authorization);
    }
    const media = await readMetadata(mediaUrl.href, options, deadlineAtMs,
      (response) => response.json() as Promise<{ url?: string }>);
    if (typeof media?.url !== 'string' || !/^https?:\/\//i.test(media.url)) {
      throw new SoundCloudAudioStreamError(502, NO_PROGRESSIVE);
    }
    await withinDeadline(() => validateSafeExternalUrl(media.url!, options.lookupFn), deadlineAtMs);
    const audio = { url: media.url, mimeType: transcoding.format?.mime_type ?? 'audio/mpeg' };
    if (useCache) {
      progressiveCache.delete(trackUrl);
      if (progressiveCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = progressiveCache.keys().next().value;
        if (oldest !== undefined) progressiveCache.delete(oldest);
      }
      progressiveCache.set(trackUrl, { audio, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return audio;
  } catch (error) {
    throw normalizeError(error);
  }
}

export async function openSoundCloudAudioStream(
  rawUrl: string,
  rangeHeader: string | null | undefined,
  options: SoundCloudAudioStreamOptions = {}
) {
  const deadlineAtMs = deadline(options);
  const audio = await resolveSoundCloudProgressiveAudio(rawUrl, options, deadlineAtMs);
  try {
    return await openValidatedMediaStream(audio.url, audio.mimeType, 'NgheNhacChung-SoundCloudAudio/1.0',
      rangeHeader, options.maxRedirects ?? 3, deadlineAtMs, options);
  } catch (error) {
    for (const [key, entry] of progressiveCache) {
      if (entry.audio === audio) progressiveCache.delete(key);
    }
    throw normalizeError(error);
  }
}

export function createSoundCloudAudioStreamHandler(options: SoundCloudAudioStreamOptions = {}): RequestHandler {
  return async (req, res) => {
    try {
      const url = typeof req.query.url === 'string' ? req.query.url : '';
      const { upstreamReq, upstreamRes, statusCode, headers } =
        await openSoundCloudAudioStream(url, req.headers.range, options);
      upstreamRes.once('error', () => res.destroy());
      const abort = () => {
        if (!upstreamRes.complete) upstreamReq.destroy();
      };
      if (res.destroyed) {
        abort();
        return;
      }
      res.once('close', abort);
      res.status(statusCode).set(headers);
      upstreamRes.pipe(res);
    } catch (error) {
      if (res.destroyed) return;
      const { statusCode, message, fallback } = normalizeError(error);
      res.status(statusCode).json({ ok: false, fallback, error: message });
    }
  };
}
