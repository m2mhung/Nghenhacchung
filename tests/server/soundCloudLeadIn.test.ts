import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomStore } from '../../src/server/roomStore.js';
import { SOUNDCLOUD_LEAD_MS, SOUNDCLOUD_NEXT_LEAD_MS, trackStartsAtMs } from '../../src/shared/playbackStart.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('SoundCloud lead-in', () => {
  it('delays only SoundCloud tracks', () => {
    expect(trackStartsAtMs({ sourceType: 'soundcloud' }, 1000)).toBe(1000 + SOUNDCLOUD_LEAD_MS);
    expect(trackStartsAtMs({ sourceType: 'soundcloud' }, 1000, { sourceType: 'soundcloud' }))
      .toBe(1000 + SOUNDCLOUD_NEXT_LEAD_MS);
    expect(trackStartsAtMs({ sourceType: 'youtube' }, 1000)).toBe(1000);
    expect(trackStartsAtMs({ sourceType: 'audio' }, 1000)).toBe(1000);
  });

  it('keeps the start time for people who join meanwhile, and plays the song to its end', () => {
    const onAutoAdvance = vi.fn();
    const store = new RoomStore({ autoAdvanceGraceMs: 0, onAutoAdvance });
    const { roomId } = store.createRoom({ name: 'Phòng test' });
    store.joinRoom({ socketId: 'host', roomId, userId: 'u-host', nickname: 'Minh' });
    const startsAt = Date.now() + SOUNDCLOUD_LEAD_MS;
    const added = store.addTrack('host', { title: 'Bài mới', url: 'https://soundcloud.com/a/b',
      sourceType: 'soundcloud', durationSec: 10 }, { playNow: true });
    expect(added?.playback).toMatchObject({ isPlaying: true, positionSec: 0, updatedAtServerMs: startsAt });
    vi.advanceTimersByTime(2000);
    expect(store.getRoomSnapshot(roomId)?.playback).toMatchObject({ positionSec: 0, updatedAtServerMs: startsAt });
    vi.advanceTimersByTime(SOUNDCLOUD_LEAD_MS - 2000 + 9500); // 9.5 s into a 10 s song
    expect(onAutoAdvance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(onAutoAdvance).toHaveBeenCalledTimes(1);
  });
});
