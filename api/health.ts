export interface ServerlessHealthResponse {
  ok: true;
  mode: 'serverless';
  transport: 'p2p';
  rooms: 0;
  uptimeSec: number;
}

export async function GET(request: Request): Promise<Response> {
  try {
    void request.url;
    const payload: ServerlessHealthResponse = {
      ok: true,
      mode: 'serverless',
      transport: 'p2p',
      rooms: 0,
      uptimeSec: Math.floor(process.uptime()),
    };
    return Response.json(payload, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[api/health] Failed to build health response:', err);
    return Response.json(
      { ok: false, error: 'Không thể kiểm tra trạng thái máy chủ.' },
      { status: 500 }
    );
  }
}
