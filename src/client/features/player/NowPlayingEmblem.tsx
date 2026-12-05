import React, { useState } from 'react';
import { Headphones, Music2 } from 'lucide-react';
import type { TrackItem } from '../../../shared/types';

import { t } from '../../i18n/index.js';
export interface NowPlayingEmblemProps {
  track: TrackItem | null | undefined;
  isPlaying: boolean;
  className?: string;
}

/**
 * Header logo that follows the music: the current track's artwork as a small
 * spinning record (paused in place when playback pauses). Falls back to a
 * record with a note when the track has no artwork, and to the headphones
 * logo when nothing is loaded.
 */
export function NowPlayingEmblem({ track, isPlaying, className = '' }: NowPlayingEmblemProps) {
  const [failedId, setFailedId] = useState<string | null>(null);
  const artwork = track?.thumbnailUrl && failedId !== track.id ? track.thumbnailUrl : null;
  const label = track
    ? `${isPlaying ? t('Đang phát') : t('Tạm dừng')}: ${track.title}${track.artist ? ` — ${track.artist}` : ''}`
    : t('Nghe Nhạc Chung');

  return (
    <div
      data-testid="now-playing-emblem"
      data-state={track ? (isPlaying ? 'playing' : 'paused') : 'idle'}
      title={label}
      aria-label={label}
      role="img"
      className={`studio-vinyl-emblem relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`.trim()}
    >
      {track ? (
        <div
          key={track.id}
          data-playing={isPlaying ? 'true' : 'false'}
          className="nnc-emblem-spin relative h-full w-full animate-studio-toast"
        >
          {artwork ? (
            <img
              data-testid="now-playing-emblem-art"
              src={artwork}
              alt=""
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => setFailedId(track.id)}
              className="h-full w-full rounded-full object-cover"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center">
              <Music2 className="h-4 w-4 text-white" />
            </span>
          )}
          {/* record grooves + spindle hole */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              background:
                'radial-gradient(circle, rgba(15,23,42,0.95) 0 9%, rgba(255,255,255,0.55) 10% 12%, transparent 13% 62%, rgba(0,0,0,0.18) 63% 64%, transparent 65%)',
            }}
          />
        </div>
      ) : (
        <Headphones className="h-5 w-5 text-white" />
      )}
    </div>
  );
}
