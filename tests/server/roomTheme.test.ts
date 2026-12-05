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
      allowMembers: false,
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
      allowMembers: false,
      themeId: 'couple',
      mode: 'light',
      updatedBy: 'Minh',
    });

    const off = store.setRoomTheme('host-sock', { enabled: false, themeId: 'couple', mode: 'light' });
    expect(off.ok && off.roomTheme.enabled).toBe(false);
  });

  it('when the host allows it, members can change the look but not the switches', () => {
    const { store, roomId } = setupRoom();
    store.setRoomTheme('host-sock', { enabled: true, themeId: 'vinyl', mode: 'dark' });
    expect(store.setRoomTheme('guest-sock', { enabled: true, themeId: 'ocean', mode: 'light' }).ok).toBe(false);

    expect(
      store.setRoomTheme('host-sock', { enabled: true, allowMembers: true, themeId: 'vinyl', mode: 'dark' }).ok
    ).toBe(true);
    // A member tries to also flip the switches: only the look is taken.
    const res = store.setRoomTheme('guest-sock', {
      enabled: false,
      allowMembers: false,
      themeId: 'ocean',
      mode: 'light',
    });
    expect(res.ok).toBe(true);
    expect(store.getRoomSnapshot(roomId)?.roomTheme).toEqual({
      enabled: true,
      allowMembers: true,
      themeId: 'ocean',
      mode: 'light',
      updatedBy: 'Lan',
    });
    // Members cannot clear the theme either.
    expect(store.setRoomTheme('guest-sock', { enabled: true, themeId: null, mode: null }).ok).toBe(false);

    // Host keeps allowMembers when it is omitted, and can withdraw it.
    store.setRoomTheme('host-sock', { enabled: true, themeId: 'ocean', mode: 'light' });
    expect(store.getRoomSnapshot(roomId)?.roomTheme?.allowMembers).toBe(true);
    store.setRoomTheme('host-sock', { enabled: true, allowMembers: false, themeId: 'ocean', mode: 'light' });
    expect(store.setRoomTheme('guest-sock', { enabled: true, themeId: 'neon', mode: 'dark' }).ok).toBe(false);
  });

  it('rejects malformed input', () => {
    const { store } = setupRoom();
    expect(store.setRoomTheme('host-sock', { enabled: 'yes' }).ok).toBe(false);
    expect(store.setRoomTheme('host-sock', { enabled: true, themeId: '<script>' }).ok).toBe(false);
    expect(store.setRoomTheme('host-sock', { enabled: true, mode: 'sepia' }).ok).toBe(false);
    expect(store.setRoomTheme('host-sock', { enabled: true, allowMembers: 'yes' }).ok).toBe(false);
    expect(normalizeRoomThemeInput(null)).toBeNull();
    expect(normalizeRoomThemeInput({ enabled: false })).toEqual({
      enabled: false,
      themeId: null,
      mode: null,
    });
  });
});
