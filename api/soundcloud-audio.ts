import { Readable } from 'node:stream';
import {
  openSoundCloudAudioStream,
  SoundCloudAudioStreamError,
  type SoundCloudAudioStreamOptions,
} from '../src/server/soundCloudAudioStream.js';

export async function GET(
  request: Request,
  maybeOptions?: SoundCloudAudioStreamOptions
): Promise<Response> {
  try {
    const url = new URL(request.url).searchParams.get('url') ?? '';
    const { upstreamReq, upstreamRes, statusCode, headers } =
      await openSoundCloudAudioStream(url, request.headers.get('range'), maybeOptions);
    const stream = Readable.toWeb(upstreamRes, {
      strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
    }) as ReadableStream<Uint8Array<ArrayBuffer>>;
    const abort = () => {
      if (!upstreamRes.complete) upstreamReq.destroy();
    };
    const cleanup = () => request.signal.removeEventListener('abort', abort);
    upstreamRes.once('close', cleanup);
    request.signal.addEventListener('abort', abort, { once: true });
    if (request.signal.aborted) abort();
    return new Response(stream, { status: statusCode, headers });
  } catch (error) {
    if (error instanceof SoundCloudAudioStreamError) {
      return Response.json({ ok: false, fallback: error.fallback, error: error.message },
        { status: error.statusCode });
    }
    return Response.json({ ok: false, fallback: 'iframe', error: 'Unable to stream SoundCloud audio.' },
      { status: 502 });
  }
}
