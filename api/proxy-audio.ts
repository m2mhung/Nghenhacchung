import type http from 'node:http';
import {
  AudioProxyError,
  type AudioProxyOptions,
  playableContentType,
  PROXY_SECURITY_HEADERS,
  requestPinned,
  validateSafeExternalUrl,
} from '../src/server/audioProxy.js';

function extractProxyOptions(maybeOptions?: unknown): AudioProxyOptions {
  if (!maybeOptions || typeof maybeOptions !== 'object') {
    return {};
  }
  const candidate = maybeOptions as Record<string, unknown>;
  if (
    'lookupFn' in candidate ||
    'requestFn' in candidate ||
    'timeoutMs' in candidate ||
    'maxRedirects' in candidate
  ) {
    return candidate as AudioProxyOptions;
  }
  return {};
}

interface OpenedUpstreamAudio {
  upstreamReq: http.ClientRequest;
  upstreamRes: http.IncomingMessage;
  statusCode: number;
  headers: Headers;
}

async function openValidatedUpstreamAudio(
  targetUrl: string,
  rangeHeader: string | null,
  redirectsRemaining: number,
  options: AudioProxyOptions
): Promise<OpenedUpstreamAudio> {
  const validated = await validateSafeExternalUrl(targetUrl, options.lookupFn);
  const timeoutMs = options.timeoutMs ?? 12000;

  const outboundHeaders: http.OutgoingHttpHeaders = {
    'User-Agent': 'NgheNhacChung-AudioProxy/1.0',
    Accept: 'audio/*, application/ogg, application/octet-stream;q=0.9, */*;q=0.5',
    'Accept-Encoding': 'identity',
  };

  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    outboundHeaders.Range = rangeHeader;
  }

  return new Promise<OpenedUpstreamAudio>((resolve, reject) => {
    let settled = false;
    const failOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const handleUpstreamResponse = (upstreamRes: http.IncomingMessage) => {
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
          failOnce(new AudioProxyError(502, 'Too many upstream redirects.'));
          return;
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(upstreamRes.headers.location, validated.url).toString();
        } catch {
          failOnce(new AudioProxyError(502, 'Invalid redirect URL from upstream.'));
          return;
        }
        settled = true;
        openValidatedUpstreamAudio(nextUrl, rangeHeader, redirectsRemaining - 1, options)
          .then(resolve)
          .catch(reject);
        return;
      }

      if (statusCode >= 400) {
        upstreamRes.resume();
        failOnce(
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
        failOnce(new AudioProxyError(415, 'Upstream URL did not return an audio stream.'));
        return;
      }

      const responseHeaders = new Headers(PROXY_SECURITY_HEADERS);
      responseHeaders.set('Content-Type', contentType);
      responseHeaders.set('Access-Control-Allow-Origin', '*');

      const acceptRanges = upstreamRes.headers['accept-ranges'];
      const contentRange = upstreamRes.headers['content-range'];
      const contentLength = upstreamRes.headers['content-length'];

      if (typeof acceptRanges === 'string' && acceptRanges) {
        responseHeaders.set('Accept-Ranges', acceptRanges);
      } else if (contentRange || statusCode === 206) {
        responseHeaders.set('Accept-Ranges', 'bytes');
      }

      if (typeof contentRange === 'string' && contentRange) {
        responseHeaders.set('Content-Range', contentRange);
      }
      if (typeof contentLength === 'string' && contentLength) {
        responseHeaders.set('Content-Length', contentLength);
      }

      settled = true;
      // A listener with a full buffer stops reading for a while: that is no timeout.
      upstreamReq.setTimeout(0);
      resolve({
        upstreamReq,
        upstreamRes,
        statusCode: statusCode === 206 ? 206 : 200,
        headers: responseHeaders,
      });
    };

    const upstreamReq = (options.requestFn ?? requestPinned)(validated, outboundHeaders, handleUpstreamResponse);

    upstreamReq.setTimeout(timeoutMs, () => {
      upstreamReq.destroy(new AudioProxyError(504, 'Upstream audio stream timed out.'));
    });

    upstreamReq.on('error', (err) => {
      if (err instanceof AudioProxyError) {
        failOnce(err);
      } else {
        failOnce(new AudioProxyError(502, `Upstream connection error: ${err.message}`));
      }
    });

    upstreamReq.end();
  });
}

export async function GET(
  request: Request,
  maybeOptions?: AudioProxyOptions
): Promise<Response> {
  const options = extractProxyOptions(maybeOptions);
  const maxRedirects = options.maxRedirects ?? 3;

  try {
    const reqUrl = new URL(request.url, 'http://localhost');
    const rawUrl = reqUrl.searchParams.get('url') ?? '';
    const rangeHeader = request.headers.get('range');

    const { upstreamReq, upstreamRes, statusCode, headers } = await openValidatedUpstreamAudio(
      rawUrl,
      rangeHeader,
      maxRedirects,
      options
    );

    const abortUpstream = () => {
      if (!upstreamRes.complete) {
        upstreamReq.destroy();
      }
    };

    if (request.signal) {
      if (request.signal.aborted) {
        abortUpstream();
      } else {
        request.signal.addEventListener('abort', abortUpstream, { once: true });
      }
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;

        upstreamRes.on('data', (chunk: Buffer | Uint8Array) => {
          if (closed) return;
          controller.enqueue(
            chunk instanceof Uint8Array
              ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
              : new Uint8Array(chunk)
          );
          // Hold a long file back instead of collecting all of it in memory.
          if ((controller.desiredSize ?? 1) <= 0) upstreamRes.pause();
        });

        upstreamRes.on('end', () => {
          if (closed) return;
          closed = true;
          request.signal?.removeEventListener('abort', abortUpstream);
          controller.close();
        });

        upstreamRes.on('error', (err) => {
          if (closed) return;
          closed = true;
          request.signal?.removeEventListener('abort', abortUpstream);
          controller.error(err);
        });
      },
      pull() {
        upstreamRes.resume();
      },
      cancel() {
        request.signal?.removeEventListener('abort', abortUpstream);
        abortUpstream();
      },
    });

    return new Response(stream, {
      status: statusCode,
      headers,
    });
  } catch (err) {
    if (err instanceof AudioProxyError) {
      return Response.json({ ok: false, error: err.message }, { status: err.statusCode });
    }
    console.error('[api/proxy-audio] Internal audio proxy error:', err);
    return Response.json(
      { ok: false, error: 'Internal audio proxy error.' },
      { status: 500 }
    );
  }
}
