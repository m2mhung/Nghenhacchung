/** The picture you chose for yourself. Kept on this device and shown in every room you join. */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { cleanAvatar } from '../../../shared/avatar.js';
import { useRoom } from '../../context/RoomContext.js';
import { useAccount } from '../account/accountStore.js';

export interface MyAvatar {
  source: 'icon' | 'google' | 'photo';
  value: string;
}
export const AVATAR_STORAGE_KEY = 'nnc_avatar';
const SOURCES: readonly unknown[] = ['icon', 'google', 'photo'];

function readStored(): MyAvatar | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(AVATAR_STORAGE_KEY) ?? 'null') as Partial<MyAvatar> | null;
    const value = cleanAvatar(raw?.value);
    return value && SOURCES.includes(raw?.source) ? { source: raw!.source!, value } : null;
  } catch {
    return null;
  }
}

let current: MyAvatar | null | undefined;
const listeners = new Set<() => void>();

export function getMyAvatar(): MyAvatar | null {
  if (current === undefined) current = readStored();
  return current;
}

export function setMyAvatar(next: MyAvatar | null): void {
  current = next;
  try {
    if (next) window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(AVATAR_STORAGE_KEY);
  } catch {
    // Private mode or a full disk: the picture holds for this visit.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMyAvatar(): MyAvatar | null {
  return useSyncExternalStore(subscribe, getMyAvatar, getMyAvatar);
}

/** Tells the room about your picture: when you join, when you change it, and after a lost connection. */
export function useShareMyAvatar(): void {
  const { socket, room, reconnecting, avatars, setAvatar } = useRoom();
  const mine = useMyAvatar()?.value ?? null;
  const socketId = socket?.id;
  const inRoom = Boolean(socketId && room?.participants.some((p) => p.socketId === socketId));
  const known = (socketId && avatars?.get(socketId)) ?? null;
  // What this connection was asked to show last, so an older host that ignores it is asked only once.
  const asked = useRef<string | null>(null);

  useEffect(() => {
    if (!inRoom || reconnecting) {
      asked.current = null;
      return;
    }
    const request = `${socketId}|${mine}`;
    if (known === mine || asked.current === request) return;
    asked.current = request;
    void setAvatar?.(mine);
  }, [inRoom, known, mine, reconnecting, setAvatar, socketId]);

  // Signing out of Google also takes the Google picture away.
  const { user } = useAccount();
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (wasSignedIn.current && !user && getMyAvatar()?.source === 'google') setMyAvatar(null);
    wasSignedIn.current = Boolean(user);
  }, [user]);
}

/** Test helper. */
export function resetMyAvatarForTests(): void {
  current = undefined;
}
