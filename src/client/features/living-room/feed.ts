/**
 * What the living room shows comes from the two panels of the classic layout. They stay mounted
 * (the music and the voices live in them) and hand over their state here on every render.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { ChatMessage, ParticipantRole, TrackItem } from '../../../shared/types.js';
import type { FloatingReactionBubble } from '../comms/ReactionOverlay.js';
import { useRoomLayout } from './layoutStore.js';

export interface PlayerFeed {
  track: TrackItem | null;
  queueLength: number;
  isPlaying: boolean;
  /** The song has a picture to show on the TV. */
  hasVideo: boolean;
  isPreparing: boolean;
  positionSec: number;
  durationSec: number;
  maxSec: number;
  volumePercent: number;
  repeatOne: boolean;
  canControl: boolean;
  /** The browser waits for a tap before it lets the music out. */
  needsTap: boolean;
  error: string | null;
  notice: { kind: 'info' | 'error'; text: string } | null;
  /** Only the sound of a video, which goes on with the screen off. Null when there is no choice. */
  soundOnly: { on: boolean; toggle: () => void } | null;
  playPause: () => void;
  next: () => void;
  toggleRepeat: () => void;
  seek: (positionSec: number) => void;
  setVolume: (percent: number) => void;
  unlock: () => void;
  retry: () => void;
}

export interface LivingPerson {
  /** Socket id: one per device in the room. */
  id: string;
  userId: string;
  name: string;
  isSelf: boolean;
  role: ParticipantRole;
  inVoice: boolean;
  isMuted: boolean;
  isSpeaking: boolean;
}

export interface CommsFeed {
  people: LivingPerson[];
  messages: ChatMessage[];
  reactions: FloatingReactionBubble[];
  inVoice: boolean;
  isJoining: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  voiceError: string | null;
  peerVolumes: Readonly<Record<string, number>>;
  joinVoice: () => void;
  leaveVoice: () => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  clearVoiceError: () => void;
  setPeerVolume: (socketId: string, volume: number) => void;
  send: (text: string) => void;
}

interface Feed {
  player: PlayerFeed | null;
  comms: CommsFeed | null;
}

let feed: Feed = { player: null, comms: null };
const listeners = new Set<() => void>();

export function publish<K extends keyof Feed>(key: K, value: Feed[K]): void {
  feed = { ...feed, [key]: value };
  for (const listener of listeners) listener();
}

/** `build` runs only while the living room is the chosen layout. */
export function usePublishToLivingRoom<K extends keyof Feed>(key: K, build: () => Feed[K]): void {
  const living = useRoomLayout() === 'living';
  useEffect(() => {
    if (living) publish(key, build());
  });
  useEffect(() => {
    if (!living) return;
    return () => publish(key, null);
  }, [key, living]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useLivingRoomFeed(): Feed {
  return useSyncExternalStore(subscribe, () => feed, () => feed);
}
