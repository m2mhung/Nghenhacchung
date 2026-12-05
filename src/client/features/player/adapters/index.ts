import type { TrackSourceType } from '../../../../shared/types.js';
import { Html5AudioAdapter } from './Html5AudioAdapter.js';
import { SoundCloudAdapter } from './SoundCloudAdapter.js';
import { TabStreamAudioAdapter } from './TabStreamAudioAdapter.js';
import type { PlayerAdapter, PlayerAdapterCallbacks } from './types.js';
import { YouTubeAdapter } from './YouTubeAdapter.js';

export type AdapterFactory = (
  sourceType: TrackSourceType,
  container: HTMLElement | null,
  callbacks: PlayerAdapterCallbacks
) => PlayerAdapter;

export function getAdapterKindForSource(
  sourceType: TrackSourceType
): PlayerAdapter['kind'] {
  if (sourceType === 'audio' || sourceType === 'upload') {
    return 'html5';
  }
  return sourceType;
}

export const defaultAdapterFactory: AdapterFactory = (
  sourceType,
  container,
  callbacks
): PlayerAdapter => {
  switch (sourceType) {
    case 'youtube':
      return new YouTubeAdapter(container, callbacks);
    case 'soundcloud':
      return new SoundCloudAdapter(container, callbacks);
    case 'tab-stream':
      return new TabStreamAudioAdapter(container, callbacks);
    case 'upload':
    case 'audio':
    default:
      return new Html5AudioAdapter(container, callbacks);
  }
};

export {
  Html5AudioAdapter,
  SoundCloudAdapter,
  TabStreamAudioAdapter,
  YouTubeAdapter,
};
export type { PlayerAdapter, PlayerAdapterCallbacks } from './types.js';
