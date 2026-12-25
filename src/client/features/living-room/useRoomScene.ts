import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../shared/types.js';
import type { LivingPerson } from './feed.js';
import { EMPTY_SEATING, bringForward, seatPeople, type Seating } from './seating.js';

export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}

export interface Said {
  messageId: string;
  text: string;
}
const BUBBLE_MS = 14_000;
const READING_MS_PER_LETTER = 60;
const MAX_BUBBLE_MS = 40_000;

/** What each person just wrote, by user id. Messages from before you looked are not repeated. */
function useSaid(messages: readonly ChatMessage[] | undefined, onHeard: (userIds: string[]) => void) {
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef(new Set<number>());
  const heard = useRef(onHeard);
  heard.current = onHeard;
  const [said, setSaid] = useState<Record<string, Said>>({});
  const [latest, setLatest] = useState<{ userId: string; name: string } | null>(null);

  useEffect(() => {
    if (!messages) return;
    if (!seen.current) {
      seen.current = new Set(messages.map((m) => m.id));
      return;
    }
    const known = seen.current;
    const fresh = messages.filter((m) => m.kind === 'user' && !known.has(m.id));
    if (fresh.length === 0) return;
    for (const message of fresh) {
      known.add(message.id);
      const text = message.attachment && !message.text.trim() ? message.attachment.fileName : message.text;
      setSaid((prev) => ({ ...prev, [message.senderId]: { messageId: message.id, text } }));
      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        setSaid((prev) => {
          if (prev[message.senderId]?.messageId !== message.id) return prev;
          const { [message.senderId]: _gone, ...rest } = prev;
          return rest;
        });
      }, Math.min(MAX_BUBBLE_MS, BUBBLE_MS + text.length * READING_MS_PER_LETTER));
      timers.current.add(timer);
    }
    const last = fresh[fresh.length - 1];
    setLatest({ userId: last.senderId, name: last.senderName });
    heard.current(fresh.map((m) => m.senderId));
  }, [messages]);

  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running) window.clearTimeout(timer);
      running.clear();
    };
  }, []);

  return { said, latest: latest && said[latest.userId] ? latest : null };
}

/** Who sits where, and what they just said. */
export function useRoomScene(
  people: readonly LivingPerson[],
  messages: readonly ChatMessage[] | undefined,
  front: number
) {
  const [seating, setSeating] = useState<Seating>(EMPTY_SEATING);
  const me = people.find((p) => p.isSelf)?.id;
  // Worked out while drawing, so a person who left is never shown for one more frame.
  const seats = seatPeople(seating, people.map((p) => p.id), me, front);
  if (seats !== seating) setSeating(seats);

  const talkingNow = people.filter((p) => p.isSpeaking).map((p) => p.id);
  const talkingKey = talkingNow.join(' ');
  const latestPeople = useRef(people);
  latestPeople.current = people;

  const hear = (ids: readonly string[]) => {
    const busy = new Set(latestPeople.current.filter((p) => p.isSpeaking).map((p) => p.id));
    setSeating((prev) => ids.reduce((s, id) => bringForward(s, id, front, busy), prev));
  };

  const wasTalking = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const before = wasTalking.current;
    wasTalking.current = new Set(talkingNow);
    const started = talkingNow.filter((id) => !before.has(id));
    if (started.length > 0) hear(started);
    // `talkingKey` stands for `talkingNow`.
  }, [talkingKey, front]);

  const { said, latest } = useSaid(messages, (userIds) => {
    const ids = userIds.flatMap((userId) => {
      const person = latestPeople.current.find((p) => p.userId === userId || p.id === userId);
      return person ? [person.id] : [];
    });
    if (ids.length > 0) hear(ids);
  });

  const byId = new Map(people.map((p) => [p.id, p]));
  const placed = seats.order.flatMap((id) => byId.get(id) ?? []);
  return { sofa: placed.slice(0, front), behind: placed.slice(front), said, latest };
}
