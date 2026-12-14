import http from 'node:http';
import https from 'node:https';
import type { Request, RequestHandler, Response } from 'express';
import {
  AudioProxyError,
  type AudioProxyOptions,
  type DnsLookupFn,
  type ValidatedTarget,
  validateSafeExternalUrl,
} from './audioProxy.js';

export const YOUTUBE_VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
export const DEFAULT_YOUTUBE_AUDIO_TIMEOUT_MS = 3200;
export const MAX_YOUTUBE_AUDIO_TIMEOUT_MS = 3500;

const DEFAULT_PIPED_BASE_URLS = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.in.projectsegfau.lt',
];
const RESOLVED_STREAM_CACHE_TTL_MS = 90_000;
const RESOLVED_STREAM_CACHE_MAX_ENTRIES = 128;

export class YouTubeAudioStreamError extends Error {
  public readonly statusCode: number;
  public readonly fallback = 'iframe' as const;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'YouTubeAudioStreamError';
    this.statusCode = statusCode;
  }
}

export interface ResolvedYouTubeAudioFormat {
  url: string;
  mimeType: string;
  itag?: number;
  bitrate?: number;
  contentLength?: string;
  userAgent?: string;
}

export interface YouTubeAudioStreamOptions {
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupFn;
  requestFn?: AudioProxyOptions['requestFn'];
  timeoutMs?: number;
  maxRedirects?: number;
  pipedBaseUrls?: string[];
  disableCache?: boolean;
}

interface CachedStreamEntry {
  format: ResolvedYouTubeAudioFormat;
  expiresAtMs: number;
}

const resolvedStreamCache = new Map<string, CachedStreamEntry>();

export function clearYouTubeAudioStreamCache(): void {
  resolvedStreamCache.clear();
}

export function isValidYouTubeVideoId(videoId: unknown): videoId is string {
  return typeof videoId === 'string' && YOUTUBE_VIDEO_ID_REGEX.test(videoId);
}

interface InnertubeClientProfile {
  name: string;
  userAgent: string;
  clientIdHeader: string;
  clientVersion: string;
  context: Record<string, unknown>;
}

const INNERTUBE_PROFILES: InnertubeClientProfile[] = [
  {
    name: 'IOS',
    userAgent:
      'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)',
    clientIdHeader: '5',
    clientVersion: '19.29.1',
    context: {
      client: {
        clientName: 'IOS',
        clientVersion: '19.29.1',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        hl: 'en',
        gl: 'US',
        osName: 'iPhone',
        osVersion: '17.5.1.21F90',
      },
    },
  },
  {
    name: 'ANDROID',
    userAgent: 'com.google.android.youtube/19.29.37 (Linux; U; Android 14) gzip',
    clientIdHeader: '3',
    clientVersion: '19.29.37',
    context: {
      client: {
        clientName: 'ANDROID',
        clientVersion: '19.29.37',
        androidSdkVersion: 34,
        hl: 'en',
        gl: 'US',
        osName: 'Android',
        osVersion: '14',
      },
    },
  },
  {
    name: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
    userAgent:
      'Mozilla/5.0 (PlayStation; PlayStation 4/11.50) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.4 Safari/605.1.15',
    clientIdHeader: '85',
    clientVersion: '2.0',
    context: {
      client: {
        clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
        clientVersion: '2.0',
        hl: 'en',
        gl: 'US',
      },
      thirdParty: {
        embedUrl: 'https://www.youtube.com/',
      },
    },
  },
];

function normalizeAudioMimeType(rawMimeType: string | undefined, itag?: number): string {
  const base = (rawMimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'audio/mp4' || base === 'audio/x-m4a' || base === 'audio/m4a') {
    return 'audio/mp4';
  }
  if (base.startsWith('audio/')) {
    return base;
  }
  if (itag === 139 || itag === 140 || itag === 141) {
    return 'audio/mp4';
  }
  if (itag === 249 || itag === 250 || itag === 251) {
    return 'audio/webm';
  }
  return 'audio/mp4';
}

function scoreAudioCandidate(mimeType: string, itag?: number, bitrate = 0): number {
  const normalizedMime = mimeType.toLowerCase();
  let base = 0;
  if (itag === 140) {
    base = 1000;
  } else if (itag === 141) {
    base = 960;
  } else if (itag === 139) {
    base = 920;
  } else if (normalizedMime.includes('audio/mp4') || normalizedMime.includes('m4a')) {
    base = 880;
  } else if (itag === 251) {
    base = 740;
  } else if (itag === 250) {
    base = 700;
  } else if (itag === 249) {
    base = 660;
  } else if (normalizedMime.includes('audio/webm') || normalizedMime.includes('audio/ogg')) {
    base = 620;
  } else if (normalizedMime.startsWith('audio/')) {
    base = 500;
  } else {
    return -1;
  }
  const safeBitrate = Number.isFinite(bitrate) && bitrate > 0 ? Math.min(bitrate, 500_000) : 0;
  return base + safeBitrate / 1_000_000;
}

interface RawInnertubeFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  signatureCipher?: string;
  cipher?: string;
}

function pickBestInnertubeAudioFormat(
  formats: RawInnertubeFormat[],
  userAgent: string
): ResolvedYouTubeAudioFormat | null {
  let best: { score: number; resolved: ResolvedYouTubeAudioFormat } | null = null;

  for (const fmt of formats) {
    if (!fmt || typeof fmt.url !== 'string' || !fmt.url.startsWith('http')) {
      continue;
    }
    if (fmt.signatureCipher || fmt.cipher) {
      continue;
    }
    const rawMime = typeof fmt.mimeType === 'string' ? fmt.mimeType : '';
    const itag = typeof fmt.itag === 'number' ? fmt.itag : undefined;
    const isKnownAudioItag =
      itag === 139 || itag === 140 || itag === 141 || itag === 249 || itag === 250 || itag === 251;
    if (!rawMime.toLowerCase().startsWith('audio/') && !isKnownAudioItag) {
      continue;
    }
    const bitrate =
      typeof fmt.averageBitrate === 'number'
        ? fmt.averageBitrate
        : typeof fmt.bitrate === 'number'
          ? fmt.bitrate
          : 0;
    const normalizedMime = normalizeAudioMimeType(rawMime, itag);
    const score = scoreAudioCandidate(normalizedMime, itag, bitrate);
    if (score < 0) continue;

    if (!best || score > best.score) {
      best = {
        score,
        resolved: {
          url: fmt.url,
          mimeType: normalizedMime,
          itag,
          bitrate,
          contentLength: typeof fmt.contentLength === 'string' ? fmt.contentLength : undefined,
          userAgent,
        },
      };
    }
  }

  return best?.resolved ?? null;
}

async function withAudioDeadline<T>(operation: Promise<T>, budgetMs: number, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new YouTubeAudioStreamError(502, 'Upstream audio request timed out.'));
          onTimeout?.();
        }, budgetMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithBudget(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  budgetMs: number
): Promise<unknown> {
  const controller = new AbortController();
  const payload = fetchFn(url, { ...init, signal: controller.signal }).then(async (response) => {
    if (response.ok) return response.json();
    await response.body?.cancel();
    return null;
  });
  return withAudioDeadline(payload, budgetMs, () => controller.abort());
}

async function resolveViaInnertube(
  videoId: string,
  fetchFn: typeof fetch,
  deadlineAtMs: number
): Promise<ResolvedYouTubeAudioFormat | null> {
  const endpoint = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

  for (const profile of INNERTUBE_PROFILES) {
    const remainingMs = deadlineAtMs - Date.now();
    if (remainingMs <= 180) {
      break;
    }

    const perAttemptBudgetMs = Math.min(1300, remainingMs - 100);
    try {
      const data = await fetchWithBudget(
        fetchFn,
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': profile.userAgent,
            'X-YouTube-Client-Name': profile.clientIdHeader,
            'X-YouTube-Client-Version': profile.clientVersion,
          },
          body: JSON.stringify({
            context: profile.context,
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        },
        perAttemptBudgetMs
      );

      const payload = data as {
        playabilityStatus?: { status?: string; reason?: string };
        streamingData?: {
          adaptiveFormats?: RawInnertubeFormat[];
          formats?: RawInnertubeFormat[];
        };
      };

      if (payload?.playabilityStatus?.status && payload.playabilityStatus.status !== 'OK') {
        continue;
      }

      const candidates: RawInnertubeFormat[] = [
        ...(Array.isArray(payload?.streamingData?.adaptiveFormats)
          ? payload.streamingData.adaptiveFormats
          : []),
        ...(Array.isArray(payload?.streamingData?.formats) ? payload.streamingData.formats : []),
      ];

      const picked = pickBestInnertubeAudioFormat(candidates, profile.userAgent);
      if (picked) {
        return picked;
      }
    } catch {
      // Try next Innertube client profile or Piped fallback within deadline
    }
  }

  return null;
}

interface RawPipedAudioStream {
  url?: string;
  mimeType?: string;
  format?: string;
  itag?: number;
  bitrate?: number;
  contentLength?: number | string;
}

async function resolveViaPiped(
  videoId: string,
  fetchFn: typeof fetch,
  pipedBaseUrls: string[],
  deadlineAtMs: number
): Promise<ResolvedYouTubeAudioFormat | null> {
  for (const baseUrl of pipedBaseUrls) {
    const remainingMs = deadlineAtMs - Date.now();
    if (remainingMs <= 150) {
      break;
    }
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const endpoint = `${cleanBase}/streams/${encodeURIComponent(videoId)}`;

    try {
      const data = await fetchWithBudget(
        fetchFn,
        endpoint,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'NgheNhacChung-YouTubeAudio/1.0',
          },
        },
        Math.min(1300, remainingMs)
      );

      const payload = data as {
        audioStreams?: RawPipedAudioStream[];
      };

      const streams = Array.isArray(payload?.audioStreams) ? payload.audioStreams : [];
      let best: { score: number; resolved: ResolvedYouTubeAudioFormat } | null = null;

      for (const item of streams) {
        if (!item || typeof item.url !== 'string' || !item.url.startsWith('http')) {
          continue;
        }
        const itag = typeof item.itag === 'number' ? item.itag : undefined;
        const inferredMime =
          typeof item.mimeType === 'string' && item.mimeType
            ? item.mimeType
            : typeof item.format === 'string' && item.format.toUpperCase().includes('M4A')
              ? 'audio/mp4'
              : '';
        const normalizedMime = normalizeAudioMimeType(inferredMime, itag);
        const bitrate = typeof item.bitrate === 'number' ? item.bitrate : 0;
        const score = scoreAudioCandidate(normalizedMime, itag, bitrate);
        if (score < 0) continue;

        if (!best || score > best.score) {
          best = {
            score,
            resolved: {
              url: item.url,
              mimeType: normalizedMime,
              itag,
              bitrate,
              contentLength:
                typeof item.contentLength === 'number' || typeof item.contentLength === 'string'
                  ? String(item.contentLength)
                  : undefined,
            },
          };
        }
      }

      if (best) {
        return best.resolved;
      }
    } catch {
      // Continue to next mirror if any
    }
  }

  return null;
}

export async function resolveYouTubeAudioFormat(
  videoId: string,
  options: YouTubeAudioStreamOptions = {},
  deadlineAtMs?: number
): Promise<ResolvedYouTubeAudioFormat> {
  if (!isValidYouTubeVideoId(videoId)) {
    throw new YouTubeAudioStreamError(400, 'Invalid YouTube videoId.');
  }

  const useCache = !options.disableCache && !options.fetchFn;
  if (useCache) {
    const cached = resolvedStreamCache.get(videoId);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.format;
    }
    if (cached) {
      resolvedStreamCache.delete(videoId);
    }
  }

  const effectiveTimeoutMs = Math.min(
    MAX_YOUTUBE_AUDIO_TIMEOUT_MS,
    Math.max(300, options.timeoutMs ?? DEFAULT_YOUTUBE_AUDIO_TIMEOUT_MS)
  );
  const effectiveDeadline = deadlineAtMs ?? Date.now() + effectiveTimeoutMs;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const pipedBaseUrls = options.pipedBaseUrls ?? DEFAULT_PIPED_BASE_URLS;

  if (typeof fetchFn !== 'function') {
    throw new YouTubeAudioStreamError(502, 'Fetch runtime unavailable for YouTube extraction.');
  }

  const fromInnertube = await resolveViaInnertube(videoId, fetchFn, effectiveDeadline);
  const resolved =
    fromInnertube ?? (await resolveViaPiped(videoId, fetchFn, pipedBaseUrls, effectiveDeadline));

  if (!resolved) {
    throw new YouTubeAudioStreamError(
      502,
      'Unable to extract direct YouTube audio stream; falling back to YT.Player iframe.'
    );
  }

  if (useCache) {
    if (resolvedStreamCache.size >= RESOLVED_STREAM_CACHE_MAX_ENTRIES) {
      const oldestKey = resolvedStreamCache.keys().next().value;
      if (oldestKey) {
        resolvedStreamCache.delete(oldestKey);
      }
    }
    resolvedStreamCache.set(videoId, {
      format: resolved,
      expiresAtMs: Date.now() + RESOLVED_STREAM_CACHE_TTL_MS,
    });
  }

  return resolved;
}

export function defaultPinnedStreamRequest(
  target: ValidatedTarget,
  headers: http.OutgoingHttpHeaders,
  timeoutMs: number,
  onResponse: (res: http.IncomingMessage) => void
): http.ClientRequest {
  const isHttps = target.url.protocol === 'https:';
  const lib = isHttps ? https : http;
  const defaultPort = isHttps ? 443 : 80;
  const port = target.url.port ? Number(target.url.port) : defaultPort;

  return lib.request(
    {
      protocol: target.url.protocol,
      hostname: target.url.hostname.replace(/^\[|\]$/g, ''),
      port,
      path: `${target.url.pathname}${target.url.search}`,
      method: 'GET',
      timeout: timeoutMs,
      family: target.resolvedFamily,
      agent: false,
      headers: {
        ...headers,
        Host: target.url.host,
      },
      // Pin connection to the DNS-validated public IP to prevent DNS rebinding SSRF
      lookup: (_hostname, _opts, cb) => {
        cb(null, target.resolvedAddress, target.resolvedFamily);
      },
    },
    onResponse
  );
}

export interface OpenedYouTubeUpstream {
  upstreamReq: http.ClientRequest;
  upstreamRes: http.IncomingMessage;
  statusCode: number;
  headers: Record<string, string>;
}

export async function openValidatedMediaStream(
  targetUrl: string,
  fallbackMimeType: string,
  preferredUserAgent: string | undefined,
  rangeHeader: string | null | undefined,
  redirectsRemaining: number,
  deadlineAtMs: number,
  options: YouTubeAudioStreamOptions
): Promise<OpenedYouTubeUpstream> {
  let validated: ValidatedTarget;
  try {
    const dnsBudget = deadlineAtMs - Date.now();
    if (dnsBudget <= 0) throw new YouTubeAudioStreamError(502, 'Upstream audio headers timed out.');
    validated = await withAudioDeadline(validateSafeExternalUrl(targetUrl, options.lookupFn), dnsBudget);
  } catch (err) {
    if (err instanceof AudioProxyError || err instanceof YouTubeAudioStreamError) {
      throw new YouTubeAudioStreamError(err.statusCode, err.message);
    }
    throw new YouTubeAudioStreamError(502, 'Failed to validate upstream media URL.');
  }

  const remainingMs = deadlineAtMs - Date.now();
  if (remainingMs <= 0) throw new YouTubeAudioStreamError(502, 'Upstream audio headers timed out.');
  const outboundHeaders: http.OutgoingHttpHeaders = {
    'User-Agent': preferredUserAgent || 'NgheNhacChung-YouTubeAudio/1.0',
    Accept: 'audio/mp4, audio/*;q=0.9, */*;q=0.5',
    'Accept-Encoding': 'identity',
  };

  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    outboundHeaders.Range = rangeHeader;
  }

  return new Promise<OpenedYouTubeUpstream>((resolve, reject) => {
    let settled = false;
    const failOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      reject(err);
    };

    const handleResponse = (upstreamRes: http.IncomingMessage) => {
      clearTimeout(hardTimer);
      const statusCode = upstreamRes.statusCode ?? 502;

      if (
        (statusCode === 301 ||
          statusCode === 302 ||
          statusCode === 303 ||
          statusCode === 307 ||
          statusCode === 308) &&
        typeof upstreamRes.headers.location === 'string'
      ) {
        upstreamRes.resume();
        if (redirectsRemaining <= 0) {
          failOnce(new YouTubeAudioStreamError(502, 'Too many upstream redirects.'));
          return;
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(upstreamRes.headers.location, validated.url).toString();
        } catch {
          failOnce(new YouTubeAudioStreamError(502, 'Invalid upstream redirect URL.'));
          return;
        }
        settled = true;
        openValidatedMediaStream(
          nextUrl,
          fallbackMimeType,
          preferredUserAgent,
          rangeHeader,
          redirectsRemaining - 1,
          deadlineAtMs,
          options
        )
          .then(resolve)
          .catch(reject);
        return;
      }

      if (statusCode !== 200 && statusCode !== 206) {
        upstreamRes.resume();
        failOnce(
          new YouTubeAudioStreamError(
            statusCode === 416 ? 416 : 502,
            `Upstream media server responded with status ${statusCode}.`
          )
        );
        return;
      }

      const rawContentType = Array.isArray(upstreamRes.headers['content-type'])
        ? upstreamRes.headers['content-type'][0]
        : upstreamRes.headers['content-type'];
      const cleanedContentType = (rawContentType ?? '').trim();

      if (cleanedContentType && !/^(audio\/|application\/octet-stream(?:;|$)|binary\/)/i.test(cleanedContentType)) {
        upstreamRes.resume();
        failOnce(
          new YouTubeAudioStreamError(502, 'Upstream did not return audio bytes.')
        );
        return;
      }

      const effectiveContentType =
        cleanedContentType &&
        cleanedContentType.toLowerCase() !== 'application/octet-stream' &&
        !cleanedContentType.toLowerCase().startsWith('binary/')
          ? cleanedContentType
          : fallbackMimeType || 'audio/mp4';

      const headers: Record<string, string> = {
        'Content-Type': effectiveContentType,
        'Accept-Ranges':
          typeof upstreamRes.headers['accept-ranges'] === 'string' &&
          upstreamRes.headers['accept-ranges']
            ? upstreamRes.headers['accept-ranges']
            : 'bytes',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      };

      const contentRange = upstreamRes.headers['content-range'];
      const contentLength = upstreamRes.headers['content-length'];

      if (typeof contentRange === 'string' && contentRange) {
        headers['Content-Range'] = contentRange;
      }
      if (typeof contentLength === 'string' && contentLength) {
        headers['Content-Length'] = contentLength;
      }

      upstreamReq.setTimeout?.(0);
      upstreamReq.removeListener('timeout', onTimeout);
      settled = true;
      resolve({
        upstreamReq,
        upstreamRes,
        statusCode: statusCode === 206 ? 206 : 200,
        headers,
      });
    };

    const upstreamReq = options.requestFn
      ? options.requestFn(validated, outboundHeaders, handleResponse)
      : defaultPinnedStreamRequest(validated, outboundHeaders, remainingMs, handleResponse);

    const hardTimer = setTimeout(onTimeout, remainingMs);

    function onTimeout() {
      const error = new YouTubeAudioStreamError(502, 'Upstream audio stream timed out.');
      failOnce(error);
      upstreamReq.destroy(error);
    }
    upstreamReq.on('timeout', onTimeout);

    upstreamReq.on('error', (err) => {
      if (err instanceof YouTubeAudioStreamError) {
        failOnce(err);
      } else if (err instanceof AudioProxyError) {
        failOnce(new YouTubeAudioStreamError(err.statusCode, err.message));
      } else {
        failOnce(new YouTubeAudioStreamError(502, `Upstream connection error: ${err.message}`));
      }
    });

    upstreamReq.end();
  });
}

export async function openYouTubeAudioStream(
  videoId: string,
  rangeHeader: string | null | undefined,
  options: YouTubeAudioStreamOptions = {}
): Promise<OpenedYouTubeUpstream> {
  if (!isValidYouTubeVideoId(videoId)) {
    throw new YouTubeAudioStreamError(400, 'Invalid YouTube videoId.');
  }

  const totalBudgetMs = Math.min(
    MAX_YOUTUBE_AUDIO_TIMEOUT_MS,
    Math.max(400, options.timeoutMs ?? DEFAULT_YOUTUBE_AUDIO_TIMEOUT_MS)
  );
  const deadlineAtMs = Date.now() + totalBudgetMs;
  const maxRedirects = options.maxRedirects ?? 3;

  const resolved = await resolveYouTubeAudioFormat(videoId, options, deadlineAtMs);

  try {
    return await openValidatedMediaStream(
      resolved.url,
      resolved.mimeType,
      resolved.userAgent,
      rangeHeader,
      maxRedirects,
      deadlineAtMs,
      options
    );
  } catch (err) {
    if (!options.disableCache && !options.fetchFn) {
      resolvedStreamCache.delete(videoId);
    }
    throw err;
  }
}

export function createYouTubeAudioStreamHandler(
  options: YouTubeAudioStreamOptions = {}
): RequestHandler {
  return async (req: Request, res: Response): Promise<void> => {
    const videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : null;

    try {
      const opened = await openYouTubeAudioStream(videoId, rangeHeader, options);
      const { upstreamReq, upstreamRes, statusCode, headers } = opened;

      res.status(statusCode);
      for (const [k, v] of Object.entries(headers)) {
        res.setHeader(k, v);
      }

      res.on('close', () => {
        if (!upstreamRes.complete) {
          upstreamReq.destroy();
        }
      });

      upstreamRes.on('error', () => {
        if (!res.headersSent) {
          res.status(502).json({
            ok: false,
            fallback: 'iframe',
            error: 'Upstream YouTube audio stream interrupted.',
          });
        } else {
          res.destroy();
        }
      });

      upstreamRes.pipe(res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof YouTubeAudioStreamError) {
        res.status(err.statusCode).json({
          ok: false,
          fallback: err.fallback,
          error: err.message,
        });
        return;
      }
      res.status(502).json({
        ok: false,
        fallback: 'iframe',
        error: 'Internal YouTube audio stream fallback.',
      });
    }
  };
}
