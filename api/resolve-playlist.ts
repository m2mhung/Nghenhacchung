import {
  LinkResolutionError,
  resolvePlaylistOrLinks,
} from '../src/server/playlistResolver.js';

interface ResolvePlaylistRequestBody {
  input?: unknown;
  url?: unknown;
  urls?: unknown;
  text?: unknown;
}

function extractRawInputFromBody(body: ResolvePlaylistRequestBody): string {
  if (Array.isArray(body.urls)) {
    return body.urls
      .filter((item): item is string => typeof item === 'string')
      .join('\n');
  }
  if (typeof body.input === 'string') return body.input;
  if (typeof body.url === 'string') return body.url;
  if (typeof body.text === 'string') return body.text;
  return '';
}

export async function POST(request: Request): Promise<Response> {
  let body: ResolvePlaylistRequestBody;
  try {
    body = (await request.json()) as ResolvePlaylistRequestBody;
  } catch (err) {
    console.error('[api/resolve-playlist] Invalid JSON request body:', err);
    return Response.json(
      { ok: false, error: 'Dữ liệu yêu cầu JSON không hợp lệ.' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    console.error('[api/resolve-playlist] Request body is not an object');
    return Response.json(
      { ok: false, error: 'Dữ liệu yêu cầu không hợp lệ.' },
      { status: 400 }
    );
  }

  const rawInput = extractRawInputFromBody(body);

  try {
    const result = await resolvePlaylistOrLinks(rawInput);
    return Response.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof LinkResolutionError) {
      console.error('[api/resolve-playlist] LinkResolutionError:', err.message);
      return Response.json(
        { ok: false, error: err.message },
        { status: err.statusCode || 400 }
      );
    }

    console.error('[api/resolve-playlist] Unexpected error:', err);
    return Response.json(
      { ok: false, error: 'Lỗi máy chủ khi giải mã danh sách nhạc.' },
      { status: 500 }
    );
  }
}
