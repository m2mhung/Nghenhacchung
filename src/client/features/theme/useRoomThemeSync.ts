import { useCallback, useEffect, useRef } from 'react';
import type { RoomSnapshot, RoomSetThemeAck, RoomSetThemePayload } from '../../../shared/types';
import {
  getThemeState,
  registerRoomThemePublisher,
  setRoomThemeState,
  toRoomThemeState,
} from './themeStore';
import { resolveThemeMode } from './themes';

export interface UseRoomThemeSyncOptions {
  room: RoomSnapshot | null;
  isHost: boolean;
  setRoomTheme?: (payload: RoomSetThemePayload) => Promise<RoomSetThemeAck>;
}

function personalTheme() {
  const s = getThemeState();
  return {
    themeId: s.personalThemeId,
    mode: resolveThemeMode(s.personalMode, s.systemPrefersDark),
  };
}

/**
 * Keeps the room-wide theme in step:
 *  - while it is on, everyone in the room sees the room's theme (default);
 *  - the host seeds the room with their own theme when the room has none yet;
 *  - the host — and everyone, when the host allows it — changes it from the picker.
 * Returns the host's two switches.
 */
export function useRoomThemeSync({ room, isHost, setRoomTheme }: UseRoomThemeSyncOptions) {
  const roomTheme = room?.roomTheme;
  const inRoom = Boolean(room);
  const lastSeedRef = useRef<string>('');

  useEffect(() => {
    setRoomThemeState(inRoom ? toRoomThemeState(roomTheme, isHost) : null);
  }, [inRoom, isHost, roomTheme]);

  useEffect(() => {
    if (!inRoom) setRoomThemeState(null);
    return () => setRoomThemeState(null);
  }, [inRoom]);

  // Picker → room. Members only send the look; the switches stay the host's.
  useEffect(() => {
    if (!inRoom || !setRoomTheme) {
      registerRoomThemePublisher(null);
      return;
    }
    registerRoomThemePublisher((themeId, mode) => setRoomTheme({ enabled: true, themeId, mode }));
    return () => registerRoomThemePublisher(null);
  }, [inRoom, setRoomTheme]);

  // Host: seed an empty room theme with their own look.
  useEffect(() => {
    if (!inRoom || !isHost || !setRoomTheme) return;
    if (!(roomTheme?.enabled ?? true) || roomTheme?.themeId) return;
    const own = personalTheme();
    const key = `${room?.roomId}|${own.themeId}|${own.mode}`;
    if (lastSeedRef.current === key) return;
    lastSeedRef.current = key;
    void setRoomTheme({ enabled: true, themeId: own.themeId, mode: own.mode }).then((ack) => {
      if (!ack.ok) lastSeedRef.current = '';
    });
  }, [inRoom, isHost, roomTheme, room?.roomId, setRoomTheme]);

  const setRoomThemeEnabled = useCallback(
    async (enabled: boolean): Promise<RoomSetThemeAck> => {
      if (!setRoomTheme) return { ok: false, error: 'Chưa kết nối tới phòng.' };
      // Turning it on shares the host's current look; turning it off keeps the
      // last shared theme so switching back on restores it.
      const r = getThemeState().room;
      const look = enabled ? personalTheme() : { themeId: r?.themeId ?? null, mode: r?.mode ?? null };
      return setRoomTheme({ enabled, ...look });
    },
    [setRoomTheme]
  );

  const setRoomThemeAllowMembers = useCallback(
    async (allowMembers: boolean): Promise<RoomSetThemeAck> => {
      if (!setRoomTheme) return { ok: false, error: 'Chưa kết nối tới phòng.' };
      const r = getThemeState().room;
      return setRoomTheme({
        enabled: r?.enabled ?? true,
        allowMembers,
        themeId: r?.themeId ?? null,
        mode: r?.mode ?? null,
      });
    },
    [setRoomTheme]
  );

  return { setRoomThemeEnabled, setRoomThemeAllowMembers };
}
