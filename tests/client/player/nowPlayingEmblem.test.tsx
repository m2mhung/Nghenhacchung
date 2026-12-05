import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NowPlayingEmblem } from '../../../src/client/features/player/NowPlayingEmblem';
import type { TrackItem } from '../../../src/shared/types';

const track = (over: Partial<TrackItem> = {}): TrackItem => ({
  id: 't1',
  url: 'https://www.youtube.com/watch?v=abc',
  title: 'Một Nhành Hoa',
  artist: 'Ca sĩ',
  thumbnailUrl: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
  sourceType: 'youtube',
  addedBy: 'Minh',
  addedAt: 0,
  ...over,
});

describe('header emblem follows the song (NowPlayingEmblem)', () => {
  it('shows the headphones logo when nothing is loaded', () => {
    render(<NowPlayingEmblem track={null} isPlaying={false} />);
    expect(screen.getByTestId('now-playing-emblem')).toHaveAttribute('data-state', 'idle');
    expect(screen.queryByTestId('now-playing-emblem-art')).toBeNull();
  });

  it('shows the track artwork and spins only while playing', () => {
    const { rerender, container } = render(<NowPlayingEmblem track={track()} isPlaying />);
    const emblem = screen.getByTestId('now-playing-emblem');
    expect(emblem).toHaveAttribute('data-state', 'playing');
    expect(emblem).toHaveAttribute('title', 'Đang phát: Một Nhành Hoa — Ca sĩ');
    expect(screen.getByTestId('now-playing-emblem-art')).toHaveAttribute(
      'src',
      'https://i.ytimg.com/vi/abc/hqdefault.jpg'
    );
    expect(container.querySelector('.nnc-emblem-spin')).toHaveAttribute('data-playing', 'true');

    rerender(<NowPlayingEmblem track={track()} isPlaying={false} />);
    expect(emblem).toHaveAttribute('data-state', 'paused');
    expect(container.querySelector('.nnc-emblem-spin')).toHaveAttribute('data-playing', 'false');

    rerender(<NowPlayingEmblem track={track({ id: 't2', thumbnailUrl: 'https://x/2.jpg' })} isPlaying />);
    expect(screen.getByTestId('now-playing-emblem-art')).toHaveAttribute('src', 'https://x/2.jpg');
  });

  it('falls back to a note when the artwork is missing or fails to load', () => {
    const { rerender } = render(<NowPlayingEmblem track={track()} isPlaying />);
    fireEvent.error(screen.getByTestId('now-playing-emblem-art'));
    expect(screen.queryByTestId('now-playing-emblem-art')).toBeNull();
    rerender(<NowPlayingEmblem track={track({ id: 't3', thumbnailUrl: undefined })} isPlaying />);
    expect(screen.queryByTestId('now-playing-emblem-art')).toBeNull();
    expect(screen.getByTestId('now-playing-emblem')).toHaveAttribute('data-state', 'playing');
  });
});
