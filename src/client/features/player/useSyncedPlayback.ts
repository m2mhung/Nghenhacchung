import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TypedClientSocket } from '../../context/RoomContext.js';
import type { PlaybackState } from '../../../shared/types.js';
import {
  clearMediaSession,
  detectPlatformCapabilities,
  ensurePlaybackAudioSession,
  getForceBackgroundAudio,
  setForceBackgroundAudio,
  subscribeForceBackgroundAudio,
  isAudioUnlocked,
  registerVoiceExitAudioRecovery,
  syncMediaSession,
  updateMediaSessionPosition,
  unlockPlatformAudio,
} from '../../lib/platformAudio.js';
import {
  type AdapterFactory,
  defaultAdapterFactory,
  getAdapterKindForSource,
  type PlayerAdapter,
} from './adapters/index.js';
import type { PlaybackLayer } from './adapters/types.js';
import { useSleepTimer } from '../sleep-timer/index.js';
import {
  clamp01,
  computeEffectiveVolume,
  computeRoomClockSec,
  computeTargetPositionSec,
  DEFAULT_USER_VOLUME,
  DRIFT_CHECK_INTERVAL_MS,
  evaluateDriftCorrection,
  isAutoplayBlockedError,
  NO_RATE_IFRAME_DRIFT_THRESHOLD_SEC,
  PERIODIC_DRIFT_THRESHOLD_SEC,
  shouldSeekOnTransition,
  TRANSITION_SEEK_THRESHOLD_SEC,
} from './syncMath.js';

/** The SoundCloud widget has no speed control and goes silent while it seeks: correct it rarely. */
function isSeekOnlyWidget(adapter: PlayerAdapter): boolean {
  return adapter.kind === 'soundcloud' && adapter.getActiveLayer?.() === 'iframe';
}

const VOLUME_STORAGE_KEY = 'nnc_music_volume';
const MUTED_STORAGE_KEY = 'nnc_music_muted';

function readStoredVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw === null) return DEFAULT_USER_VOLUME;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clamp01(parsed, DEFAULT_USER_VOLUME) : DEFAULT_USER_VOLUME;
  } catch {
    return DEFAULT_USER_VOLUME;
  }
}

function readStoredMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStorageSafe(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage quota / private mode errors
  }
}

export interface UseSyncedPlaybackOptions {
  playback: PlaybackState | null;
  clockOffsetMs: number;
  audioDuckingFactor: number;
  sleepFadeFactor?: number;
  socket: TypedClientSocket | null;
  stageContainerRef: React.RefObject<HTMLElement | null>;
  adapterFactory?: AdapterFactory;
  canControl?: boolean;
}

export interface UseSyncedPlaybackResult {
  activePlaybackLayer: PlaybackLayer;
  forceBackgroundAudio: boolean;
  toggleForceBackgroundAudio: () => void;
  localPositionSec: number;
  durationSec: number;
  userVolume: number;
  isMuted: boolean;
  effectiveVolume: number;
  effectivePlaybackRate: number;
  autoplayBlocked: boolean;
  resyncFlash: boolean;
  adapterError: string | null;
  /** The room plays, but this listener's song is still loading. */
  isPreparing: boolean;
  retryPlayback: () => void;
  setUserVolume: (nextVolume: number) => void;
  toggleMute: () => void;
  unlockAudio: () => Promise<void>;
  seekToPosition: (positionSec: number) => void;
}

export function useSyncedPlayback({
  playback,
  clockOffsetMs,
  audioDuckingFactor,
  sleepFadeFactor: sleepFadeFactorOverride,
  socket,
  stageContainerRef,
  adapterFactory = defaultAdapterFactory,
  canControl = true,
}: UseSyncedPlaybackOptions): UseSyncedPlaybackResult {
  const sleepTimer = useSleepTimer();
  const sleepTimerRef = useRef(sleepTimer);
  sleepTimerRef.current = sleepTimer;

  const [activePlaybackLayer, setActivePlaybackLayer] = useState<PlaybackLayer>('none');
  const [forceBackgroundAudio, setBackgroundAudioPreference] = useState(getForceBackgroundAudio);
  const loadedBackgroundAudioRef = useRef(forceBackgroundAudio);
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;

  useEffect(() => subscribeForceBackgroundAudio(setBackgroundAudioPreference), []);
  const toggleForceBackgroundAudio = useCallback(() => {
    void unlockPlatformAudio();
    setForceBackgroundAudio(!getForceBackgroundAudio());
  }, []);

  const [localPositionSec, setLocalPositionSec] = useState<number>(0);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [userVolume, setUserVolumeState] = useState<number>(() => readStoredVolume());
  const [isMuted, setIsMutedState] = useState<boolean>(() => readStoredMuted());
  const [effectivePlaybackRate, setEffectivePlaybackRate] = useState<number>(1);
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);
  const [resyncFlash, setResyncFlash] = useState<boolean>(false);
  const [adapterError, setAdapterError] = useState<string | null>(null);
  const [isPreparing, setIsPreparing] = useState<boolean>(false);
  const adapterErrorRef = useRef<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const updateAdapterError = useCallback((message: string | null) => {
    adapterErrorRef.current = message;
    setAdapterError(message);
  }, []);

  const activeSleepFadeFactor = clamp01(
    sleepFadeFactorOverride ?? sleepTimer.sleepFadeFactor,
    1
  );

  const effectiveVolume = useMemo(() => {
    const baseVolume = computeEffectiveVolume(userVolume, audioDuckingFactor, isMuted);
    return Math.round(baseVolume * activeSleepFadeFactor * 10000) / 10000;
  }, [userVolume, audioDuckingFactor, isMuted, activeSleepFadeFactor]);

  const playbackRef = useRef<PlaybackState | null>(playback);
  playbackRef.current = playback;

  const clockOffsetRef = useRef<number>(clockOffsetMs);
  clockOffsetRef.current = clockOffsetMs;

  const socketRef = useRef<TypedClientSocket | null>(socket);
  socketRef.current = socket;

  const userVolumeRef = useRef<number>(userVolume);
  userVolumeRef.current = userVolume;

  const isMutedRef = useRef<boolean>(isMuted);
  isMutedRef.current = isMuted;

  const activeSleepFadeFactorRef = useRef<number>(activeSleepFadeFactor);
  activeSleepFadeFactorRef.current = activeSleepFadeFactor;

  const effectiveVolumeRef = useRef<number>(effectiveVolume);
  effectiveVolumeRef.current = effectiveVolume;

  const autoplayBlockedRef = useRef<boolean>(autoplayBlocked);
  autoplayBlockedRef.current = autoplayBlocked;

  const adapterRef = useRef<PlayerAdapter | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const isLoadingTrackRef = useRef<boolean>(false);
  const loadOpSeqRef = useRef<number>(0);
  const endedEmittedTrackIdRef = useRef<string | null>(null);
  const resyncTimerRef = useRef<number | null>(null);
  const lastDriftEvalAtMsRef = useRef<number | null>(null);
  const lastUserSeekAtMsRef = useRef<number>(0);
  const appliedPlaybackRateRef = useRef<number>(1);

  const resetAppliedPlaybackRate = useCallback((adapter: PlayerAdapter | null, nextRate = 1) => {
    const safeRate = Number.isFinite(nextRate) && nextRate > 0 ? nextRate : 1;
    if (Math.abs(appliedPlaybackRateRef.current - safeRate) > 0.0005) {
      appliedPlaybackRateRef.current = safeRate;
      setEffectivePlaybackRate(safeRate);
      adapter?.setPlaybackRate?.(safeRate);
    }
  }, []);

  const triggerResyncFlash = useCallback(() => {
    setResyncFlash(true);
    if (resyncTimerRef.current !== null) {
      window.clearTimeout(resyncTimerRef.current);
    }
    resyncTimerRef.current = window.setTimeout(() => {
      setResyncFlash(false);
      resyncTimerRef.current = null;
    }, 1800);
  }, []);

  const resume = useRef({ count: 0, at: -Infinity });
  const widgetResync = useRef({ count: 0, at: -Infinity });
  const evaluateDrift = useCallback(() => {
    if (adapterErrorRef.current !== null) return;
    const pb = playbackRef.current;
    const adapter = adapterRef.current;
    if (!pb || !pb.currentTrack || !pb.isPlaying || !adapter || isLoadingTrackRef.current) {
      return;
    }
    if (autoplayBlockedRef.current) {
      return;
    }
    if (pb.currentTrack.sourceType === 'tab-stream' || adapter.getActiveLayer?.() === 'none') {
      return;
    }
    const now = Date.now();
    if (now - lastUserSeekAtMsRef.current < 400) {
      return;
    }

    if (adapter.isPaused?.()) {
      if (resume.current.count < 3 && now - resume.current.at >= 2500) {
        resume.current = { count: resume.current.count + 1, at: now };
        adapter.setVolume(effectiveVolumeRef.current);
        void adapter.play().catch(() => {}); // Adapter watchdog reports autoplay blocks.
      }
    } else {
      resume.current.count = 0;
    }
    if (adapter.isBuffering?.()) return; // Another seek would restart the loading and keep it silent.
    const seekOnly = isSeekOnlyWidget(adapter);
    const previousEvalAt = lastDriftEvalAtMsRef.current;
    if (previousEvalAt !== null && now - previousEvalAt < 900) return;
    lastDriftEvalAtMsRef.current = now;
    const targetSec = computeTargetPositionSec(pb, clockOffsetRef.current, now);
    const dur = adapter.getDuration();

    const baseRate =
      Number.isFinite(pb.playbackRate) && pb.playbackRate > 0 ? pb.playbackRate : 1;
    const localSec = adapter.getCurrentTime();
    if (!seekOnly && document.visibilityState === 'hidden' && previousEvalAt !== null && now - previousEvalAt > 2500) {
      resetAppliedPlaybackRate(adapter, baseRate);
      if (Math.abs(localSec - targetSec) > 1.2 && !(dur > 0 && targetSec >= dur)) {
        adapter.seekTo(targetSec);
        setLocalPositionSec(targetSec);
        triggerResyncFlash();
      }
      return;
    }
    if (dur > 0 && targetSec >= dur) return;
    const check = evaluateDriftCorrection(
      localSec,
      targetSec,
      seekOnly ? adapter.getResyncToleranceSec?.() ?? NO_RATE_IFRAME_DRIFT_THRESHOLD_SEC : PERIODIC_DRIFT_THRESHOLD_SEC,
      appliedPlaybackRateRef.current,
      baseRate
    );

    if (check.tier !== 'seek') widgetResync.current = { count: 0, at: -Infinity };
    if (check.tier === 'seek') {
      if (seekOnly) {
        // On a slow connection, hearing the song matters more than matching the room to the second.
        const { count, at } = widgetResync.current;
        if (now - at < Math.min(60_000, 5000 * 2 ** (count - 1))) return;
        widgetResync.current = { count: count + 1, at: now };
      }
      resetAppliedPlaybackRate(adapter, baseRate);
      if (seekOnly && adapter.resync) adapter.resync();
      else adapter.seekTo(check.seekTargetSec);
      setLocalPositionSec(check.seekTargetSec);
      triggerResyncFlash();
    } else if (check.tier === 'rate') {
      if (Math.abs(appliedPlaybackRateRef.current - check.playbackRate) > 0.0005) {
        appliedPlaybackRateRef.current = check.playbackRate;
        setEffectivePlaybackRate(check.playbackRate);
        adapter.setPlaybackRate?.(check.playbackRate);
      }
    } else {
      resetAppliedPlaybackRate(adapter, baseRate);
    }
  }, [resetAppliedPlaybackRate, triggerResyncFlash]);

  const destroyCurrentAdapter = useCallback(() => {
    if (adapterRef.current) {
      adapterRef.current.destroy();
      adapterRef.current = null;
    }
    loadedTrackIdRef.current = null;
    isLoadingTrackRef.current = false;
    lastDriftEvalAtMsRef.current = null;
  }, []);

  // Apply effectiveVolume (local volume * voice auto-ducking) immediately on change
  useEffect(() => {
    adapterRef.current?.setVolume(effectiveVolume);
  }, [effectiveVolume]);

  // Synchronously restore full non-ducked userVolume & refresh media output route on Voice Chat exit
  useEffect(() => {
    return registerVoiceExitAudioRecovery((phase) => {
      if (sleepTimerRef.current.isSleeping) {
        return;
      }
      const adapter = adapterRef.current;
      if (!adapter) {
        return;
      }

      const restoredBase = computeEffectiveVolume(
        userVolumeRef.current,
        1.0,
        isMutedRef.current
      );
      const restoredVolume =
        Math.round(restoredBase * activeSleepFadeFactorRef.current * 10000) / 10000;
      effectiveVolumeRef.current = restoredVolume;

      const pb = playbackRef.current;
      const liveTargetSec = pb?.isPlaying
        ? computeTargetPositionSec(pb, clockOffsetRef.current, Date.now())
        : adapter.getCurrentTime();

      if (typeof adapter.recoverAudioOutput === 'function') {
        adapter.recoverAudioOutput({
          phase,
          effectiveVolume: restoredVolume,
          targetPositionSec: liveTargetSec,
        });
      } else {
        adapter.setVolume(restoredVolume);
      }
    });
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      loadOpSeqRef.current += 1;
      if (resyncTimerRef.current !== null) {
        window.clearTimeout(resyncTimerRef.current);
      }
      destroyCurrentAdapter();
      clearMediaSession();
    };
  }, [destroyCurrentAdapter]);

  const currentTrackId = playback?.currentTrack?.id ?? null;
  const currentTrackUrl = playback?.currentTrack?.url ?? null;
  const currentTrackTitle = playback?.currentTrack?.title ?? null;
  const currentTrackArtist = playback?.currentTrack?.artist ?? null;
  const currentTrackThumbnail = playback?.currentTrack?.thumbnailUrl ?? null;
  const currentTrackSource = playback?.currentTrack?.sourceType ?? null;
  const isPlaying = playback?.isPlaying ?? false;
  const serverPositionSec = playback?.positionSec ?? 0;
  const updatedAtServerMs = playback?.updatedAtServerMs ?? 0;
  const playbackRate = playback?.playbackRate ?? 1;

  // Bind or trigger End-of-Track Sleep Timer cleanly without touching room playback
  useEffect(() => {
    if (sleepTimer.mode !== 'end-of-track') {
      return;
    }
    if (sleepTimer.endOfTrackId === null) {
      if (currentTrackId !== null) {
        sleepTimer.bindEndOfTrackId(currentTrackId);
      }
      return;
    }
    if (currentTrackId !== sleepTimer.endOfTrackId) {
      loadOpSeqRef.current += 1;
      destroyCurrentAdapter();
      sleepTimer.triggerSleepShutdown();
    }
  }, [
    currentTrackId,
    destroyCurrentAdapter,
    sleepTimer.bindEndOfTrackId,
    sleepTimer.endOfTrackId,
    sleepTimer.mode,
    sleepTimer.triggerSleepShutdown,
  ]);

  // Reconcile adapter with authoritative server playback state transitions
  useEffect(() => {
    const activePlayback = playbackRef.current;
    const track = activePlayback?.currentTrack ?? null;
    const sleepState = sleepTimerRef.current;

    if (sleepState.isSleeping) {
      loadOpSeqRef.current += 1;
      destroyCurrentAdapter();
      setActivePlaybackLayer('none');
      return;
    }

    if (
      sleepState.mode === 'end-of-track' &&
      sleepState.endOfTrackId !== null &&
      (track?.id ?? null) !== sleepState.endOfTrackId
    ) {
      loadOpSeqRef.current += 1;
      destroyCurrentAdapter();
      sleepState.triggerSleepShutdown();
      return;
    }

    if (!track || !activePlayback) {
      loadOpSeqRef.current += 1;
      destroyCurrentAdapter();
      setActivePlaybackLayer('none');
      appliedPlaybackRateRef.current = 1;
      setEffectivePlaybackRate(1);
      setLocalPositionSec(0);
      setDurationSec(0);
      setAutoplayBlocked(false);
      updateAdapterError(null);
      endedEmittedTrackIdRef.current = null;
      return;
    }

    const initialTargetSec = computeTargetPositionSec(
      activePlayback,
      clockOffsetRef.current,
      Date.now()
    );

    const desiredKind = getAdapterKindForSource(track.sourceType);
    const existingAdapter = adapterRef.current;
    const reloadEmbeddedSource =
      loadedBackgroundAudioRef.current !== forceBackgroundAudio &&
      (desiredKind === 'youtube' || desiredKind === 'soundcloud');
    loadedBackgroundAudioRef.current = forceBackgroundAudio;
    const isTrackChange =
      reloadEmbeddedSource ||
      loadedTrackIdRef.current !== track.id ||
      !existingAdapter ||
      existingAdapter.kind !== desiredKind;

    if (isTrackChange) {
      const opId = ++loadOpSeqRef.current;
      resume.current = { count: 0, at: -Infinity };
      widgetResync.current = { count: 0, at: -Infinity };
      isLoadingTrackRef.current = true;
      lastDriftEvalAtMsRef.current = null;
      endedEmittedTrackIdRef.current = null;
      updateAdapterError(null);
      setDurationSec(
        typeof track.durationSec === 'number' && track.durationSec > 0 ? track.durationSec : 0
      );
      setLocalPositionSec(initialTargetSec);

      let adapter = existingAdapter;
      if (!adapter || adapter.kind !== desiredKind || reloadEmbeddedSource) {
        if (adapter) {
          adapter.destroy();
        }
        adapter = adapterFactory(track.sourceType, stageContainerRef.current, {
          onEnded: () => {
            const latestTrack = playbackRef.current?.currentTrack;
            if (!latestTrack) return;
            const latestSleep = sleepTimerRef.current;
            if (latestSleep.mode === 'end-of-track') {
              if (!latestSleep.endOfTrackId || latestSleep.endOfTrackId === latestTrack.id) {
                loadOpSeqRef.current += 1;
                destroyCurrentAdapter();
                latestSleep.triggerSleepShutdown();
                return;
              }
            }
            if (endedEmittedTrackIdRef.current === latestTrack.id) return;
            endedEmittedTrackIdRef.current = latestTrack.id;
            socketRef.current?.emit('playback:ended', { trackId: latestTrack.id });
          },
          onDurationChange: (dur) => {
            if (Number.isFinite(dur) && dur > 0) {
              setDurationSec(dur);
            }
          },
          onLayerChange: setActivePlaybackLayer,
          getRoomClockSec: () => {
            const pb = playbackRef.current;
            return pb?.currentTrack && pb.isPlaying ? computeRoomClockSec(pb, clockOffsetRef.current) : null;
          },
          onTimeUpdate: (pos) => {
            if (adapterErrorRef.current !== null) {
              if (pos <= 0 || !playbackRef.current?.isPlaying) return;
              updateAdapterError(null);
            }
            if (Date.now() - lastUserSeekAtMsRef.current > 250) {
              setLocalPositionSec(pos);
            }
            evaluateDrift();
          },
          onAutoplayBlocked: () => {
            if (adapterErrorRef.current === null) setAutoplayBlocked(true);
          },
          onAutoplayResumed: () => {
            setAutoplayBlocked(false);
          },
          onError: (msg) => {
            updateAdapterError(msg);
            setLocalPositionSec(0);
            setAutoplayBlocked(false);
          },
        });
        adapterRef.current = adapter;
      }

      setActivePlaybackLayer(adapter.getActiveLayer?.() ?? 'none');
      loadedTrackIdRef.current = track.id;

      void (async () => {
        try {
          await adapter.load(track, initialTargetSec);
        } catch (error) {
          if (opId !== loadOpSeqRef.current) return;
          updateAdapterError(error instanceof Error ? error.message : 'Không thể tải bài nhạc.');
        }
        if (opId !== loadOpSeqRef.current) return;

        isLoadingTrackRef.current = false;
        setActivePlaybackLayer(adapter.getActiveLayer?.() ?? 'none');
        if (adapterErrorRef.current !== null) {
          setLocalPositionSec(0);
          setAutoplayBlocked(false);
          return;
        }
        const latestPb = playbackRef.current;
        if (!latestPb || !latestPb.currentTrack || latestPb.currentTrack.id !== track.id) {
          return;
        }

        adapter.setVolume(effectiveVolumeRef.current);
        const baseRate =
          Number.isFinite(latestPb.playbackRate) && latestPb.playbackRate > 0
            ? latestPb.playbackRate
            : 1;
        appliedPlaybackRateRef.current = baseRate;
        setEffectivePlaybackRate(baseRate);
        if (Math.abs(baseRate - 1) > 0.0005) {
          adapter.setPlaybackRate?.(baseRate);
        }
        const liveTargetSec = computeTargetPositionSec(
          latestPb,
          clockOffsetRef.current,
          Date.now()
        );

        if (
          track.sourceType !== 'tab-stream' &&
          shouldSeekOnTransition(adapter.getCurrentTime(), liveTargetSec, TRANSITION_SEEK_THRESHOLD_SEC)
        ) {
          adapter.seekTo(liveTargetSec);
        }
        setLocalPositionSec(liveTargetSec);

        const knownDur = adapter.getDuration();
        if (knownDur > 0) {
          setDurationSec(knownDur);
        }

        if (latestPb.isPlaying) {
          const requiresMobileGestureUnlock =
            detectPlatformCapabilities().isMobile && !isAudioUnlocked();
          if (requiresMobileGestureUnlock) {
            setAutoplayBlocked(true);
            return;
          }
          try {
            ensurePlaybackAudioSession();
            await adapter.play();
            if (opId === loadOpSeqRef.current) {
              setAutoplayBlocked(false);
            }
          } catch (err: unknown) {
            if (opId === loadOpSeqRef.current && isAutoplayBlockedError(err)) {
              setAutoplayBlocked(true);
            }
          }
        } else {
          adapter.pause();
        }
      })();

      return;
    }

    // Same track already loaded (or currently loading): reconcile play/pause & immediate transition seek
    if (adapterErrorRef.current !== null || isLoadingTrackRef.current || !existingAdapter) {
      return;
    }

    existingAdapter.setVolume(effectiveVolumeRef.current);
    const activeBaseRate =
      Number.isFinite(activePlayback.playbackRate) && activePlayback.playbackRate > 0
        ? activePlayback.playbackRate
        : 1;

    if (track.sourceType !== 'tab-stream') {
      const localSec = existingAdapter.getCurrentTime();
      // While it loads, the widget already aims ahead of the room and lines up by itself.
      const allowedSec = !isSeekOnlyWidget(existingAdapter) ? TRANSITION_SEEK_THRESHOLD_SEC
        : NO_RATE_IFRAME_DRIFT_THRESHOLD_SEC * (existingAdapter.isBuffering?.() ? 2.5 : 1);
      if (shouldSeekOnTransition(localSec, initialTargetSec, allowedSec)) {
        resetAppliedPlaybackRate(existingAdapter, activeBaseRate);
        existingAdapter.seekTo(initialTargetSec);
        setLocalPositionSec(initialTargetSec);
      }
    }

    if (activePlayback.isPlaying) {
      if (detectPlatformCapabilities().isMobile && !isAudioUnlocked()) {
        setAutoplayBlocked(true);
        return;
      }
      ensurePlaybackAudioSession();
      void existingAdapter
        .play()
        .then(() => {
          setAutoplayBlocked(false);
        })
        .catch((err: unknown) => {
          if (isAutoplayBlockedError(err)) {
            setAutoplayBlocked(true);
          }
        });
    } else {
      resetAppliedPlaybackRate(existingAdapter, activeBaseRate);
      existingAdapter.pause();
      setLocalPositionSec(initialTargetSec);
    }
  }, [
    currentTrackId,
    currentTrackUrl,
    currentTrackSource,
    isPlaying,
    serverPositionSec,
    updatedAtServerMs,
    playbackRate,
    adapterFactory,
    retryCount,
    forceBackgroundAudio,
    evaluateDrift,
    updateAdapterError,
    stageContainerRef,
    destroyCurrentAdapter,
    resetAppliedPlaybackRate,
  ]);

  useEffect(() => {
    const timer = window.setInterval(evaluateDrift, DRIFT_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [evaluateDrift]);

  // Recover interrupted media on wake while leaving in-sync playback alone.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const resumeIfNeeded = () => {
      if (adapterErrorRef.current !== null || document.visibilityState !== 'visible') return;
      const pb = playbackRef.current;
      const adapter = adapterRef.current;
      if (!pb || !pb.currentTrack || !pb.isPlaying || !adapter || isLoadingTrackRef.current) return;
      if (detectPlatformCapabilities().isMobile && !isAudioUnlocked()) return;
      const paused = adapter.isPaused?.() ?? false;
      if (pb.currentTrack.sourceType !== 'tab-stream') {
        const baseRate =
          Number.isFinite(pb.playbackRate) && pb.playbackRate > 0 ? pb.playbackRate : 1;
        const targetSec = computeTargetPositionSec(pb, clockOffsetRef.current, Date.now());
        const dur = adapter.getDuration();
        const driftSec = Math.abs(adapter.getCurrentTime() - targetSec);
        const allowedSec = isSeekOnlyWidget(adapter)
          ? NO_RATE_IFRAME_DRIFT_THRESHOLD_SEC : PERIODIC_DRIFT_THRESHOLD_SEC;
        if ((paused || (driftSec > allowedSec && !adapter.isBuffering?.())) && !(dur > 0 && targetSec >= dur)) {
          resetAppliedPlaybackRate(adapter, baseRate);
          adapter.seekTo(targetSec);
          setLocalPositionSec(targetSec);
        }
      }
      if (!paused) return;
      ensurePlaybackAudioSession();
      void adapter
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch((err: unknown) => {
          if (isAutoplayBlockedError(err)) setAutoplayBlocked(true);
        });
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) resumeIfNeeded();
    };
    document.addEventListener('visibilitychange', resumeIfNeeded);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', resumeIfNeeded);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [resetAppliedPlaybackRate]);

  // Smooth UI time display refresh (250ms)
  useEffect(() => {
    const uiTimer = window.setInterval(() => {
      if (adapterErrorRef.current !== null) return;
      const pb = playbackRef.current;
      const adapter = adapterRef.current;
      setIsPreparing(Boolean(pb?.isPlaying && pb.currentTrack?.sourceType === 'soundcloud' && !autoplayBlockedRef.current &&
        (isLoadingTrackRef.current || adapter?.isBuffering?.())));
      if (!pb || !pb.currentTrack) return;
      if (Date.now() - lastUserSeekAtMsRef.current < 250) return;

      if (autoplayBlockedRef.current || isLoadingTrackRef.current || !adapter) {
        const estimated = computeTargetPositionSec(pb, clockOffsetRef.current, Date.now());
        setLocalPositionSec(estimated);
        return;
      }

      const current = adapter.getCurrentTime();
      setLocalPositionSec(current);
      const dur = adapter.getDuration();
      if (dur > 0) {
        setDurationSec(dur);
      }
    }, 250);

    return () => {
      window.clearInterval(uiTimer);
    };
  }, []);

  const setUserVolume = useCallback((nextVolume: number) => {
    const clamped = clamp01(nextVolume, DEFAULT_USER_VOLUME);
    userVolumeRef.current = clamped;
    setUserVolumeState(clamped);
    writeStorageSafe(VOLUME_STORAGE_KEY, String(clamped));
    if (clamped > 0) {
      isMutedRef.current = false;
      setIsMutedState(false);
      writeStorageSafe(MUTED_STORAGE_KEY, '0');
    }
  }, []);

  const toggleMute = useCallback(() => {
    setIsMutedState((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      writeStorageSafe(MUTED_STORAGE_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  const retryPlayback = useCallback(() => {
    void unlockPlatformAudio();
    loadedTrackIdRef.current = null;
    updateAdapterError(null);
    setRetryCount((count) => count + 1);
  }, [updateAdapterError]);

  const unlockAudio = useCallback(async () => {
    const pb = playbackRef.current;
    const adapter = adapterRef.current;
    if (adapterErrorRef.current !== null || !pb || !pb.currentTrack || !adapter) {
      await unlockPlatformAudio();
      setAutoplayBlocked(false);
      return;
    }

    // iOS Safari / Android Chrome only allow sound when play() runs inside the tap's own
    // call stack, so seek + play are kicked off here, BEFORE any await.
    const liveTargetSec = computeTargetPositionSec(pb, clockOffsetRef.current, Date.now());
    adapter.setVolume(effectiveVolumeRef.current);

    if (pb.currentTrack.sourceType !== 'tab-stream') {
      const baseRate =
        Number.isFinite(pb.playbackRate) && pb.playbackRate > 0 ? pb.playbackRate : 1;
      resetAppliedPlaybackRate(adapter, baseRate);
      adapter.seekTo(liveTargetSec);
      setLocalPositionSec(liveTargetSec);
    }

    ensurePlaybackAudioSession();
    const playKick = adapter.play();
    const unlockDone = unlockPlatformAudio();

    try {
      await unlockDone;
      await playKick;
      setAutoplayBlocked(false);
      triggerResyncFlash();
    } catch (err: unknown) {
      if (isAutoplayBlockedError(err)) {
        setAutoplayBlocked(true);
      }
    }
  }, [resetAppliedPlaybackRate, triggerResyncFlash]);

  const seekToPosition = useCallback(
    (positionSec: number) => {
      const pb = playbackRef.current;
      if (!canControlRef.current || adapterErrorRef.current !== null || !pb || !pb.currentTrack || pb.currentTrack.sourceType === 'tab-stream') {
        return;
      }
      const safeSec = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
      lastUserSeekAtMsRef.current = Date.now();
      const baseRate =
        Number.isFinite(pb.playbackRate) && pb.playbackRate > 0 ? pb.playbackRate : 1;
      resetAppliedPlaybackRate(adapterRef.current, baseRate);
      setLocalPositionSec(safeSec);
      adapterRef.current?.seekTo(safeSec);
      socketRef.current?.emit('playback:seek', { positionSec: safeSec });
    },
    [resetAppliedPlaybackRate]
  );

  // Synchronize OS / Lock-Screen / AirPods / Media Keys via navigator.mediaSession
  useEffect(() => {
    const activePb = playbackRef.current;
    const track = activePb?.currentTrack ?? null;
    const estimatedPos = track
      ? computeTargetPositionSec(activePb, clockOffsetRef.current, Date.now())
      : 0;
    const effectiveDur =
      durationSec > 0
        ? durationSec
        : typeof track?.durationSec === 'number' && track.durationSec > 0
          ? track.durationSec
          : 0;

    syncMediaSession({
      track,
      isPlaying: Boolean(!adapterError && activePb?.isPlaying && track),
      positionSec: adapterError ? 0 : estimatedPos,
      durationSec: effectiveDur,
      playbackRate: activePb?.playbackRate ?? 1,
      socket,
      onPlay: () => {
        const latestPb = playbackRef.current;
        const adapter = adapterRef.current;
        if (!latestPb?.currentTrack || latestPb.currentTrack.sourceType === 'tab-stream') return;
        if (!latestPb.isPlaying && !canControlRef.current) return;
        if (adapter && (latestPb.isPlaying || isAudioUnlocked())) {
          if (latestPb.isPlaying) {
            adapter.seekTo(computeTargetPositionSec(latestPb, clockOffsetRef.current, Date.now()));
          }
          ensurePlaybackAudioSession();
          void adapter.play().then(() => {
            if (adapterRef.current === adapter) setAutoplayBlocked(false);
          }).catch((err: unknown) => {
            if (adapterRef.current === adapter && isAutoplayBlockedError(err)) setAutoplayBlocked(true);
          });
        }
        if (!latestPb.isPlaying) socketRef.current?.emit('playback:play');
      },
      onPause: () => {
        if (canControlRef.current) socketRef.current?.emit('playback:pause');
      },
      onNext: () => {
        if (canControlRef.current) socketRef.current?.emit('playback:next');
      },
      onPrevious: () => seekToPosition(0),
      onSeekBackward: (offset) => {
        const target = computeTargetPositionSec(playbackRef.current, clockOffsetRef.current, Date.now());
        seekToPosition(Math.max(0, target - offset));
      },
      onSeekForward: (offset) => {
        const target = computeTargetPositionSec(playbackRef.current, clockOffsetRef.current, Date.now());
        seekToPosition(effectiveDur > 0 ? Math.min(effectiveDur, target + offset) : target + offset);
      },
      onSeek: (targetSec: number) => {
        seekToPosition(targetSec);
      },
    });
    if (!isPlaying || adapterError || !track || track.sourceType === 'tab-stream') return;
    const refreshMediaSession = () => {
      const latestPb = playbackRef.current;
      updateMediaSessionPosition({
        durationSec: effectiveDur,
        playbackRate: latestPb?.playbackRate,
        positionSec: computeTargetPositionSec(latestPb, clockOffsetRef.current, Date.now()),
      });
    };
    const timer = window.setInterval(refreshMediaSession, 5000);
    return () => window.clearInterval(timer);
  }, [
    currentTrackId,
    currentTrackUrl,
    currentTrackTitle,
    currentTrackArtist,
    currentTrackThumbnail,
    currentTrackSource,
    isPlaying,
    serverPositionSec,
    updatedAtServerMs,
    durationSec,
    playbackRate,
    socket,
    adapterError,
    seekToPosition,
  ]);

  return {
    activePlaybackLayer,
    forceBackgroundAudio,
    toggleForceBackgroundAudio,
    localPositionSec,
    durationSec,
    userVolume,
    isMuted,
    effectiveVolume,
    effectivePlaybackRate,
    autoplayBlocked,
    resyncFlash,
    adapterError,
    isPreparing,
    retryPlayback,
    setUserVolume,
    toggleMute,
    unlockAudio,
    seekToPosition,
  };
}
