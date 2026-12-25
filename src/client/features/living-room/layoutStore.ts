import { useSyncExternalStore } from 'react';

/** How a room looks on this device. `classic` is the one with two columns. */
export type RoomLayout = 'classic' | 'living';
export const ROOM_LAYOUT_STORAGE_KEY = 'nnc_room_layout';

function readStored(): RoomLayout {
  try {
    return window.localStorage.getItem(ROOM_LAYOUT_STORAGE_KEY) === 'living' ? 'living' : 'classic';
  } catch {
    return 'classic';
  }
}

let current: RoomLayout | null = null;
const listeners = new Set<() => void>();

export function getRoomLayout(): RoomLayout {
  return (current ??= readStored());
}

export function setRoomLayout(layout: RoomLayout): void {
  if (layout === getRoomLayout()) return;
  current = layout;
  try {
    window.localStorage.setItem(ROOM_LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Private mode: the choice holds for this visit.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRoomLayout(): RoomLayout {
  return useSyncExternalStore(subscribe, getRoomLayout, getRoomLayout);
}

/** Test helper. */
export function resetRoomLayoutForTests(): void {
  current = null;
}
