import { sanitizeRoomId } from '../src/server/roomStore.js';
import type {
  CreateRoomRequest,
  CreateRoomResponse,
  RoomSnapshot,
} from '../src/shared/types.js';

export async function POST(request: Request): Promise<Response> {
  try {
    let body: CreateRoomRequest = {};
    const rawText = await request.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (parsed && typeof parsed === 'object') {
          body = parsed as CreateRoomRequest;
        }
      } catch {
        return Response.json(
          { ok: false, error: 'Dữ liệu JSON khởi tạo phòng không hợp lệ.' },
          { status: 400 }
        );
      }
    }

    const roomId = body.roomId ? sanitizeRoomId(body.roomId) : sanitizeRoomId();
    const roomName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 80)
        : typeof body.nickname === 'string' && body.nickname.trim()
          ? `Phòng của ${body.nickname.trim().slice(0, 32)}`
          : `Phòng nghe chung #${roomId}`;

    const now = Date.now();
    const emptySnapshot: RoomSnapshot = {
      roomId,
      name: roomName,
      createdAt: now,
      participants: [],
      queue: [],
      playback: {
        currentTrack: null,
        isPlaying: false,
        positionSec: 0,
        updatedAtServerMs: now,
        playbackRate: 1,
      },
      messages: [],
      activeTabStreamerSocketId: null,
    };

    const payload: CreateRoomResponse = {
      ok: true,
      roomId,
      room: emptySnapshot,
    };

    return Response.json(payload, { status: 201 });
  } catch (err) {
    console.error('[api/rooms] Failed to create stateless room:', err);
    return Response.json(
      { ok: false, error: 'Không thể khởi tạo phòng nghe nhạc mới.' },
      { status: 500 }
    );
  }
}
