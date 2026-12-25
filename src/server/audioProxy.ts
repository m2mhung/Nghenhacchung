import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Request, RequestHandler, Response } from 'express';

export class AudioProxyError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AudioProxyError';
    this.statusCode = statusCode;
  }
}

export interface DnsRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsRecord[]>;

export interface ValidatedTarget {
  url: URL;
  resolvedAddress: string;
  resolvedFamily: 4 | 6;
}

export interface AudioProxyOptions {
  lookupFn?: DnsLookupFn;
  timeoutMs?: number;
  maxRedirects?: number;
  /**
   * Optional low-level request factory used in unit tests to verify HTTP Range
   * streaming AFTER full SSRF validation has passed.
   */
  requestFn?: (
    target: ValidatedTarget,
    headers: http.OutgoingHttpHeaders,
    onResponse: (res: http.IncomingMessage) => void
  ) => http.ClientRequest;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (val < 0 || val > 255) return null;
    nums.push(val);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function expandIpv6Words(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }

  // Handle dotted IPv4 tail in IPv6 (e.g. ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const ipv4Tail = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!ipv4Tail) return null;
    const high = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16);
    const low = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const chunks = side.split(':');
    const out: number[] = [];
    for (const chunk of chunks) {
      if (!/^[0-9a-f]{1,4}$/.test(chunk)) return null;
      out.push(parseInt(chunk, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]);
    const right = parseSide(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const full = parseSide(normalized);
  if (!full || full.length !== 8) return null;
  return full;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(cleaned);

  if (version === 4) {
    const octets = parseIpv4Octets(cleaned);
    if (!octets) return true;
    const [a, b, c] = octets;

    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 Loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local / Cloud Metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
    if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
    if (a >= 224) return true; // Multicast (224/4) & Reserved/Broadcast (240/4)

    return false;
  }

  if (version === 6) {
    const words = expandIpv6Words(cleaned);
    if (!words) return true;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words;

    // Unspecified ::
    if (words.every((w) => w === 0)) return true;

    // Loopback ::1
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) {
      return true;
    }

    // IPv4-mapped (::ffff:x.x.x.x) or IPv4-compatible (::x.x.x.x)
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
      const mappedIpv4 = `${w6 >> 8}.${w6 & 0xff}.${w7 >> 8}.${w7 & 0xff}`;
      return isPrivateOrReservedIp(mappedIpv4);
    }

    // NAT64 well-known prefix 64:ff9b::/96
    if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
      const natIpv4 = `${w6 >> 8}.${w6 & 0xff}.${w7 >> 8}.${w7 & 0xff}`;
      return isPrivateOrReservedIp(natIpv4);
    }

    // Unique local fc00::/7
    if ((w0 & 0xfe00) === 0xfc00) return true;

    // Link-local fe80::/10
    if ((w0 & 0xffc0) === 0xfe80) return true;

    // Multicast ff00::/8
    if ((w0 & 0xff00) === 0xff00) return true;

    // Documentation 2001:db8::/32
    if (w0 === 0x2001 && w1 === 0x0db8) return true;

    return false;
  }

  // Fail closed for unrecognized IP strings
  return true;
}

const defaultDnsLookup: DnsLookupFn = async (hostname: string): Promise<DnsRecord[]> => {
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
};

function isBlockedHostname(host: string): boolean {
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'local' ||
    host.endsWith('.local') ||
    host === 'internal' ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  return false;
}

export async function validateSafeExternalUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<ValidatedTarget> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new AudioProxyError(400, 'Missing or empty audio URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AudioProxyError(400, 'Malformed URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AudioProxyError(400, `Unsupported URL scheme "${parsed.protocol}". Only http and https are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new AudioProxyError(400, 'Credentials in URL are not allowed.');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (isBlockedHostname(host)) {
    throw new AudioProxyError(403, `Blocked restricted hostname "${host}".`);
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4 || ipVersion === 6) {
    if (isPrivateOrReservedIp(host)) {
      throw new AudioProxyError(403, `Blocked private or reserved IP address "${host}".`);
    }
    return {
      url: parsed,
      resolvedAddress: host,
      resolvedFamily: ipVersion,
    };
  }

  let records: DnsRecord[];
  try {
    records = await lookupFn(host);
  } catch {
    throw new AudioProxyError(502, `Unable to resolve hostname "${host}".`);
  }

  if (!records || records.length === 0) {
    throw new AudioProxyError(502, `Hostname "${host}" resolved to no addresses.`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new AudioProxyError(
        403,
        `Hostname "${host}" resolved to blocked private/reserved address "${record.address}".`
      );
    }
  }

  const primary = records[0];
  return {
    url: parsed,
    resolvedAddress: primary.address,
    resolvedFamily: primary.family === 6 ? 6 : 4,
  };
}

/**
 * Proxied bytes come from our own origin, so anything a browser could run as a page (HTML, SVG,
 * XML…) must never pass. Returns the type to answer with, or null to refuse.
 */
export function playableContentType(raw: string | undefined): string | null {
  const type = raw?.split(';')[0].trim().toLowerCase() || 'audio/mpeg';
  return /^(audio|video)\/[\w.+-]+$/.test(type) || /^(application|binary)\/(ogg|mp4|octet-stream)$/.test(type)
    ? type
    : null;
}

export const PROXY_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
} as const;

export function requestPinned(
  target: ValidatedTarget,
  headers: http.OutgoingHttpHeaders,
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
      headers: {
        ...headers,
        Host: target.url.host,
      },
      // Pin connection to the already-validated DNS address to prevent DNS rebinding TOCTOU.
      // Without a family, Node asks the lookup for a list of addresses and rejects this single one.
      family: target.resolvedFamily,
      lookup: (_hostname, _opts, cb) => {
        cb(null, target.resolvedAddress, target.resolvedFamily);
      },
    },
    onResponse
  );
}

export function createAudioProxyHandler(options: AudioProxyOptions = {}): RequestHandler {
  const lookupFn = options.lookupFn ?? defaultDnsLookup;
  const timeoutMs = options.timeoutMs ?? 12000;
  const maxRedirects = options.maxRedirects ?? 3;
  const requestFn = options.requestFn ?? requestPinned;

  return async (req: Request, res: Response): Promise<void> => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';

    const streamFromUrl = async (targetUrl: string, redirectsRemaining: number): Promise<void> => {
      const validated = await validateSafeExternalUrl(targetUrl, lookupFn);

      const outboundHeaders: http.OutgoingHttpHeaders = {
        'User-Agent': 'NgheNhacChung-AudioProxy/1.0',
        Accept: 'audio/*, application/ogg, application/octet-stream;q=0.9, */*;q=0.5',
        'Accept-Encoding': 'identity',
      };

      if (typeof req.headers.range === 'string' && req.headers.range.startsWith('bytes=')) {
        outboundHeaders.Range = req.headers.range;
      }

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finishError = (err: unknown) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        const upstreamReq = requestFn(validated, outboundHeaders, (upstreamRes) => {
          const statusCode = upstreamRes.statusCode ?? 502;

          // Handle redirects safely by re-validating every hop against SSRF rules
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
              finishError(new AudioProxyError(502, 'Too many upstream redirects.'));
              return;
            }
            let nextUrl: string;
            try {
              nextUrl = new URL(upstreamRes.headers.location, validated.url).toString();
            } catch {
              finishError(new AudioProxyError(502, 'Invalid redirect URL from upstream.'));
              return;
            }
            settled = true;
            streamFromUrl(nextUrl, redirectsRemaining - 1).then(resolve).catch(reject);
            return;
          }

          if (statusCode >= 400) {
            upstreamRes.resume();
            finishError(
              new AudioProxyError(
                statusCode === 416 ? 416 : 502,
                `Upstream audio server responded with status ${statusCode}.`
              )
            );
            return;
          }

          const contentType = playableContentType(upstreamRes.headers['content-type']);
          if (!contentType) {
            upstreamReq.destroy();
            finishError(new AudioProxyError(415, 'Upstream URL did not return an audio stream.'));
            return;
          }

          settled = true;
          // A listener with a full buffer stops reading for a while: that is no timeout.
          upstreamReq.setTimeout(0);
          res.status(statusCode === 206 ? 206 : 200);
          res.setHeader('Content-Type', contentType);
          res.set(PROXY_SECURITY_HEADERS);
          res.setHeader('Access-Control-Allow-Origin', '*');

          const acceptRanges = upstreamRes.headers['accept-ranges'];
          const contentRange = upstreamRes.headers['content-range'];
          const contentLength = upstreamRes.headers['content-length'];

          if (acceptRanges) {
            res.setHeader('Accept-Ranges', acceptRanges);
          } else if (contentRange || statusCode === 206) {
            res.setHeader('Accept-Ranges', 'bytes');
          }

          if (contentRange) {
            res.setHeader('Content-Range', contentRange);
          }
          if (contentLength) {
            res.setHeader('Content-Length', contentLength);
          }

          req.on('close', () => {
            if (!upstreamRes.complete) {
              upstreamReq.destroy();
            }
          });

          upstreamRes.on('error', () => {
            if (!res.headersSent) {
              res.status(502).end();
            } else {
              res.destroy();
            }
          });

          upstreamRes.pipe(res);
          res.on('finish', () => resolve());
          res.on('close', () => resolve());
        });

        upstreamReq.setTimeout(timeoutMs, () => {
          upstreamReq.destroy(new AudioProxyError(504, 'Upstream audio stream timed out.'));
        });

        upstreamReq.on('error', (err) => {
          if (err instanceof AudioProxyError) {
            finishError(err);
          } else {
            finishError(new AudioProxyError(502, `Upstream connection error: ${err.message}`));
          }
        });

        upstreamReq.end();
      });
    };

    try {
      await streamFromUrl(rawUrl, maxRedirects);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof AudioProxyError) {
        res.status(err.statusCode).json({ ok: false, error: err.message });
        return;
      }
      res.status(500).json({ ok: false, error: 'Internal audio proxy error.' });
    }
  };
}
