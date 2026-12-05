import { useCallback, useEffect, useRef } from 'react';
import type { RoomSnapshot, RoomSetThemeAck, RoomSetThemePayload } from '../../../shared/types';
import {
  computeEffectiveTheme,
  getThemeState,
  setRoomThemeState,
  subscribeTheme,
  toRoomThemeState,
} from './themeStore';

export interface UseRoomThemeSyncOptions {
  room: RoomSnapshot | null;
  isHost: boolean;
  setRoomTheme?: (payload: RoomSetThemePayload) => Promise<RoomSetThemeAck>;
}

/**
 * Keeps the room-wide theme in step:
 *  - members follow the host's theme while the room theme is on (default);
 *  - the host publishes their own theme to the room whenever it changes.
 * Returns a toggle for the host.
 */
export function useRoomThemeSync({ room, isHost, setRoomTheme }: UseRoomThemeSyncOptions) {
  const roomTheme = room?.roomTheme;
  const inRoom = Boolean(room);
  const lastSentRef = useRef<string>('');

  useEffect(() => {
    setRoomThemeState(inRoom ? toRoomThemeState(roomTheme, isHost) : null);
  }, [inRoom, isHost, roomTheme]);

  useEffect(() => {
    if (!inRoom) setRoomThemeState(null);
    return () => setRoomThemeState(null);
  }, [inRoom]);

  // Host: publish own theme to the room when it differs from what the room has.
  useEffect(() => {
    if (!inRoom || !isHost || !setRoomTheme) return;
    const publishIfNeeded = () => {
      const enabled = roomTheme?.enabled ?? true;
      if (!enabled) return;
      const eff = computeEffectiveTheme(getThemeState());
      if (roomTheme?.themeId === eff.themeId && roomTheme?.mode === eff.mode) return;
      const key = `${room?.roomId}|${eff.themeId}|${eff.mode}`;
      if (lastSentRef.current === key) return;
      lastSentRef.current = key;
      void setRoomTheme({ enabled: true, themeId: eff.themeId, mode: eff.mode }).then((ack) => {
        if (!ack.ok) lastSentRef.current = '';
      });
    };
    publishIfNeeded();
    return subscribeTheme(publishIfNeeded);
  }, [inRoom, isHost, roomTheme, room?.roomId, setRoomTheme]);

  const setRoomThemeEnabled = useCallback(
    async (enabled: boolean): Promise<RoomSetThemeAck> => {
      if (!setRoomTheme) return { ok: false, error: 'Chưa kết nối tới phòng.' };
      const eff = computeEffectiveTheme(getThemeState());
      lastSentRef.current = '';
      return setRoomTheme({ enabled, themeId: eff.themeId, mode: eff.mode });
    },
    [setRoomTheme]
  );

  return { setRoomThemeEnabled };
}
