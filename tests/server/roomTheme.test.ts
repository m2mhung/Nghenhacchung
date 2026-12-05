import { describe, expect, it } from 'vitest';
import { RoomStore } from '../../src/server/roomStore';
import { normalizeRoomThemeInput } from '../../src/shared/types';

function setupRoom() {
  const store = new RoomStore();
  const { roomId } = store.createRoom({ name: 'Phòng test' });
  store.joinRoom({ socketId: 'host-sock', roomId, userId: 'u-host', nickname: 'Minh' });
  store.joinRoom({ socketId: 'guest-sock', roomId, userId: 'u-guest', nickname: 'Lan' });
  return { store, roomId };
}

describe('room-wide theme (Giao diện chung của phòng)', () => {
  it('is on by default and empty until the host publishes', () => {
    const { store, roomId } = setupRoom();
    expect(store.getRoomSnapshot(roomId)?.roomTheme).toEqual({
      enabled: true,
      themeId: null,
      mode: null,
    });
  });

  it('only the host can set it; it shows up in the snapshot', () => {
    const { store, roomId } = setupRoom();
    const denied = store.setRoomTheme('guest-sock', { enabled: true, themeId: 'neon', mode: 'dark' });
    expect(denied.ok).toBe(false);

    const res = store.setRoomTheme('host-sock', { enabled: true, themeId: 'couple', mode: 'light' });
    expect(res.ok).toBe(true);
    expect(store.getRoomSnapshot(roomId)?.roomTheme).toEqual({
      enabled: true,
      themeId: 'couple',
      mode: 'light',
      updatedBy: 'Minh',
    });

    const off = store.setRoomTheme('host-sock', { enabled: false, themeId: 'couple', mode: 'light' });
    expect(off.ok && off.roomTheme.enabled).toBe(false);
  });

  it('rejects malformed input', () => {
    const { store } = setupRoom();
    expect(store.setRoomTheme('host-sock', { enabled: 'yes' }).ok).toBe(false);
    expect(store.setRoomTheme('host-sock', { enabled: true, themeId: '<script>' }).ok).toBe(false);
    expect(store.setRoomTheme('host-sock', { enabled: true, mode: 'sepia' }).ok).toBe(false);
    expect(normalizeRoomThemeInput(null)).toBeNull();
    expect(normalizeRoomThemeInput({ enabled: false })).toEqual({
      enabled: false,
      themeId: null,
      mode: null,
    });
  });
});
