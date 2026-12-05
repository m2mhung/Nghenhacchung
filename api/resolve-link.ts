import {
  LinkResolutionError,
  type LinkResolverOptions,
  resolveMusicLink,
} from '../src/server/linkResolver.js';

function extractResolverOptions(maybeOptions?: unknown): LinkResolverOptions | undefined {
  if (!maybeOptions || typeof maybeOptions !== 'object') {
    return undefined;
  }
  const candidate = maybeOptions as Record<string, unknown>;
  if ('fetchFn' in candidate || 'timeoutMs' in candidate) {
    return {
      fetchFn: typeof candidate.fetchFn === 'function' ? (candidate.fetchFn as typeof fetch) : undefined,
      timeoutMs: typeof candidate.timeoutMs === 'number' ? candidate.timeoutMs : undefined,
    };
  }
  return undefined;
}

export async function POST(
  request: Request,
  maybeOptions?: LinkResolverOptions
): Promise<Response> {
  try {
    let url = '';
    const rawText = await request.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText) as { url?: unknown };
        if (parsed && typeof parsed.url === 'string') {
          url = parsed.url;
        }
      } catch {
        return Response.json(
          { ok: false, error: 'Dữ liệu JSON yêu cầu phân tích link không hợp lệ.' },
          { status: 400 }
        );
      }
    }

    const resolverOptions = extractResolverOptions(maybeOptions);
    const track = await resolveMusicLink(url, resolverOptions);
    return Response.json({ ok: true, track }, { status: 200 });
  } catch (err) {
    if (err instanceof LinkResolutionError) {
      return Response.json({ ok: false, error: err.message }, { status: err.statusCode });
    }
    console.error('[api/resolve-link] Unexpected resolution error:', err);
    return Response.json(
      { ok: false, error: 'Không thể phân tích đường dẫn nhạc.' },
      { status: 400 }
    );
  }
}
