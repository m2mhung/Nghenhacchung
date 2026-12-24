import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedLibraryTrack } from '../../../src/client/features/library/index.js';
import { QueueSuggestions, pickQueueSuggestions } from '../../../src/client/features/player/QueueSuggestions.js';
import { resetLangForTests } from '../../../src/client/i18n/index.js';
import type { TrackItem } from '../../../src/shared/types.js';

const saved = (id: string, playCount: number, more: Partial<SavedLibraryTrack> = {}): SavedLibraryTrack => ({
  trackKey: `url:https://x.test/${id}.mp3`, title: `Song ${id}`, url: `https://x.test/${id}.mp3`, sourceType: 'audio',
  addedBy: 'Lan', savedAt: 1, playCount, lastPlayedAt: 1, ...more,
});
const track = (id: string, more: Partial<TrackItem> = {}): TrackItem => ({
  id, title: `Song ${id}`, url: `https://x.test/${id}.mp3`, sourceType: 'audio', addedBy: 'Lan', addedAt: 1, ...more,
});
const titles = (tracks: SavedLibraryTrack[]) => tracks.map((song) => song.title);

afterEach(() => {
  cleanup();
  resetLangForTests();
});

describe('pickQueueSuggestions', () => {
  it('puts the most played songs first, then the most recent ones', () => {
    const library = [saved('a', 2, { lastPlayedAt: null }), saved('b', 9), saved('c', 2, { lastPlayedAt: 50 })];
    expect(titles(pickQueueSuggestions(library, []))).toEqual(['Song b', 'Song c', 'Song a']);
    expect(titles(library)).toEqual(['Song a', 'Song b', 'Song c']);
  });

  it('leaves out songs that play or wait already, by link or by title', () => {
    const library = [saved('a', 5), saved('b', 4), saved('c', 3)];
    const waiting = [track('a', { title: 'Another name' }), track('z', { title: ' song B ' })];
    expect(titles(pickQueueSuggestions(library, waiting))).toEqual(['Song c']);
  });

  it('shows a song saved from two links once, and ten songs at most', () => {
    const twice = [saved('a', 29, { title: 'Same' }), saved('b', 4, { title: 'Same' })];
    expect(pickQueueSuggestions(twice, []).map((song) => song.playCount)).toEqual([29]);
    expect(pickQueueSuggestions(Array.from({ length: 30 }, (_, i) => saved(`s${i}`, i)), [])).toHaveLength(10);
  });
});

describe('QueueSuggestions', () => {
  it('adds the chosen song', () => {
    const onAdd = vi.fn();
    const library = [saved('a', 5), saved('b', 4)];
    render(<QueueSuggestions savedTracks={library} currentTrack={track('a')} queue={[]} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole('button', { name: /Song b/ }));
    expect(screen.getAllByTestId('queue-suggestion-add')).toHaveLength(1);
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(library[1]);
  });

  it('speaks the chosen language', () => {
    resetLangForTests('en');
    render(<QueueSuggestions savedTracks={[saved('a', 5)]} currentTrack={null} queue={[]} onAdd={vi.fn()} />);
    expect(within(screen.getByTestId('queue-suggestions')).getByText('Played 5×')).toBeInTheDocument();
  });

  it('shows nothing when there is no song to offer', () => {
    const { container } = render(<QueueSuggestions savedTracks={[saved('a', 5)]} currentTrack={track('a')} queue={[]} onAdd={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
