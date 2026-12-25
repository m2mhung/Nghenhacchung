/**
 * A person's picture in the living room.
 *
 * It travels as text: either `icon:<id>` for one of the pictures the app draws itself, or a small
 * JPEG/PNG/WebP as a data URL. Never a web address: opening somebody's address would tell a
 * stranger's server who is in the room.
 */
export const AVATAR_ICON_IDS = [
  'cat',
  'dog',
  'bear',
  'rabbit',
  'fox',
  'panda',
  'frog',
  'penguin',
  'pig',
  'chick',
  'koala',
  'lion',
] as const;

export type AvatarIconId = (typeof AVATAR_ICON_IDS)[number];

/** Socket id → picture; null takes the picture away. */
export type RoomAvatars = Record<string, string | null>;

/** About 18 KB of picture. Everybody in the room receives it, over their phone's connection too. */
export const MAX_AVATAR_CHARS = 24_000;

const PICTURE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function avatarIconId(avatar: string | null | undefined): AvatarIconId | null {
  if (!avatar?.startsWith('icon:')) return null;
  const id = avatar.slice(5);
  return AVATAR_ICON_IDS.find((known) => known === id) ?? null;
}

/** The value when it is a picture we show, or null for anything else. */
export function cleanAvatar(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_AVATAR_CHARS) return null;
  return avatarIconId(value) || PICTURE.test(value) ? value : null;
}

/** Applies the pictures that changed to a copy kept by the room or by one of its people. */
export function applyAvatars(kept: Map<string, string>, changes: unknown): void {
  if (!changes || typeof changes !== 'object') return;
  for (const [socketId, value] of Object.entries(changes)) {
    const avatar = cleanAvatar(value);
    if (avatar) kept.set(socketId, avatar);
    else kept.delete(socketId);
  }
}
