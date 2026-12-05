import type { DemoTrack, DemoTracksResponse } from '../src/shared/types.js';

export const DEMO_TRACK_LIST: DemoTrack[] = [
  {
    url: '/demo-tracks/dem-mua-sai-gon.wav',
    title: 'Đêm Mưa Sài Gòn',
    artist: 'NgheNhacChung Acoustic',
    durationSec: 15,
  },
  {
    url: '/demo-tracks/lofi-chieu-cuoi-tuan.wav',
    title: 'Lofi Chiều Cuối Tuần',
    artist: 'Sài Gòn Chill Beats',
    durationSec: 14,
  },
  {
    url: '/demo-tracks/song-bien-hoang-hon.wav',
    title: 'Sóng Biển Hoàng Hôn',
    artist: 'Acoustic Du Mục',
    durationSec: 16,
  },
];

export async function GET(request: Request): Promise<Response> {
  try {
    void request.url;
    const body: DemoTracksResponse = {
      ok: true,
      tracks: DEMO_TRACK_LIST,
    };
    return Response.json(body, {
      status: 200,
      headers: {
        'Cache-Control': 'public, max-age=3600',
      },
    });
  } catch (err) {
    console.error('[api/demo-tracks] Failed to return demo tracks:', err);
    return Response.json(
      { ok: false, error: 'Không thể tải danh sách nhạc mẫu.' },
      { status: 500 }
    );
  }
}
