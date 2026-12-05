import {
  openYouTubeAudioStream,
  YouTubeAudioStreamError,
  type YouTubeAudioStreamOptions,
} from '../src/server/youtubeAudioStream.js';

function extractStreamOptions(maybeOptions?: unknown): YouTubeAudioStreamOptions {
  if (!maybeOptions || typeof maybeOptions !== 'object') {
    return {};
  }
  const candidate = maybeOptions as Record<string, unknown>;
  if (
    'fetchFn' in candidate ||
    'lookupFn' in candidate ||
    'requestFn' in candidate ||
    'timeoutMs' in candidate ||
    'maxRedirects' in candidate ||
    'pipedBaseUrls' in candidate ||
    'disableCache' in candidate
  ) {
    return candidate as YouTubeAudioStreamOptions;
  }
  return {};
}

export async function GET(
  request: Request,
  maybeOptions?: YouTubeAudioStreamOptions
): Promise<Response> {
  const options = extractStreamOptions(maybeOptions);

  try {
    const reqUrl = new URL(request.url, 'http://localhost');
    const videoId = (reqUrl.searchParams.get('videoId') ?? '').trim();
    const rangeHeader = request.headers.get('range');

    const { upstreamReq, upstreamRes, statusCode, headers } = await openYouTubeAudioStream(
      videoId,
      rangeHeader,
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

    const responseHeaders = new Headers();
    for (const [k, v] of Object.entries(headers)) {
      responseHeaders.set(k, v);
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
      cancel() {
        request.signal?.removeEventListener('abort', abortUpstream);
        abortUpstream();
      },
    });

    return new Response(stream, {
      status: statusCode,
      headers: responseHeaders,
    });
  } catch (err) {
    if (err instanceof YouTubeAudioStreamError) {
      return Response.json(
        {
          ok: false,
          fallback: err.fallback,
          error: err.message,
        },
        { status: err.statusCode }
      );
    }
    console.error('[api/youtube-audio] Unexpected YouTube audio stream error:', err);
    return Response.json(
      {
        ok: false,
        fallback: 'iframe',
        error: 'Unable to stream YouTube audio; falling back to iframe.',
      },
      { status: 502 }
    );
  }
}
