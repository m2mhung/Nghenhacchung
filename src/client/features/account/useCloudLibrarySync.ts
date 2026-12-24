import { useEffect, useState, type MutableRefObject } from 'react';
import { mergeDuplicateTracks, unionMergedPlays } from '../library/duplicateTracks.js';
import { MAX_RECENT_HISTORY, mergeLibraryStates } from '../library/libraryStorage.js';
import type { MusicLibraryState } from '../library/types.js';
import { useAccount } from './accountStore.js';
import {
  getDeviceId,
  readCloudLibrary,
  watchCloudLibrary,
  writeCloudLibrary,
  type CloudLibrarySnapshot,
} from './cloudLibrary.js';

export type CloudSyncStatus = 'off' | 'syncing' | 'synced' | 'error';

const PUSH_DEBOUNCE_MS = 1200;

let lastErrorCode = '';
/** Firebase error code of the last failed sync (e.g. "permission-denied"), for the status line. */
export function getLastCloudSyncError(): string {
  return lastErrorCode;
}
function noteError(err: unknown) {
  const code = (err as { code?: unknown } | null)?.code;
  lastErrorCode = typeof code === 'string' ? code.replace(/^firestore\//, '') : 'unknown';
}
const RETRY_MS = 8000;
const mergedFlagKey = (uid: string) => `nnc_cloud_merged_${uid}`;

export interface InitialSyncDecision {
  /** State to adopt locally (null = keep local as is). */
  apply: MusicLibraryState | null;
  /** State to upload (null = cloud is already current). */
  push: MusicLibraryState | null;
}

/** Cheap fingerprint of what matters for sync, ignoring timestamps of the whole state. */
function signature(s: MusicLibraryState): string {
  return JSON.stringify([
    s.recentHistory.map((h) => `${h.trackKey}:${h.playedAt}`),
    Object.values(s.savedTracks)
      .map((t) => [t.trackKey, t.playCount, t.lastPlayedAt])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    s.playlists.map((p) => [p.id, p.updatedAt, p.trackKeys.length]),
  ]);
}

/**
 * The newer side decides which tracks/playlists exist (so deletions stick), but listening
 * history and play counts are never lost: they are unioned from both sides.
 */
export function reconcileLibraries(a: MusicLibraryState, b: MusicLibraryState): MusicLibraryState {
  const [older, newer] = a.updatedAt > b.updatedAt ? [b, a] : [a, b];
  const seen = new Map<string, MusicLibraryState['recentHistory'][number]>();
  for (const h of [...newer.recentHistory, ...older.recentHistory]) {
    const k = `${h.trackKey}:${h.playedAt}`;
    if (!seen.has(k)) seen.set(k, h);
  }
  const recentHistory = [...seen.values()]
    .sort((x, y) => y.playedAt - x.playedAt)
    .slice(0, MAX_RECENT_HISTORY);
  const savedTracks = { ...newer.savedTracks };
  for (const [key, t] of Object.entries(savedTracks)) {
    const o = older.savedTracks[key];
    if (!o) continue;
    savedTracks[key] = {
      ...t,
      playCount: Math.max(t.playCount, o.playCount),
      lastPlayedAt:
        t.lastPlayedAt === null
          ? o.lastPlayedAt
          : o.lastPlayedAt === null
            ? t.lastPlayedAt
            : Math.max(t.lastPlayedAt, o.lastPlayedAt),
      ...unionMergedPlays(t.mergedPlays, o.mergedPlays),
    };
  }
  return mergeDuplicateTracks({
    ...newer,
    savedTracks,
    recentHistory,
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
  });
}

/**
 * First sign-in on a device: union the local library into the cloud (nothing is lost).
 * Afterwards the newer side decides tracks/playlists, history and play counts are merged.
 */
export function decideInitialSync(
  local: MusicLibraryState,
  remote: CloudLibrarySnapshot | null,
  firstTimeOnDevice: boolean
): InitialSyncDecision {
  if (!remote) return { apply: null, push: local };
  if (firstTimeOnDevice) {
    const merged = mergeLibraryStates(remote.state, local, 'max');
    return { apply: merged, push: merged };
  }
  const merged = reconcileLibraries(local, remote.state);
  const sig = signature(merged);
  return {
    apply: sig !== signature(local) ? merged : null,
    push: sig !== signature(remote.state) ? merged : null,
  };
}

/**
 * Keeps the music library in Firestore while signed in with Google.
 * `pushRef` is filled with a debounced uploader that the library calls on every local change.
 */
export function useCloudLibrarySync(
  isHydrated: boolean,
  stateRef: MutableRefObject<MusicLibraryState>,
  applyExternalState: (next: MusicLibraryState) => void,
  pushRef: MutableRefObject<((state: MusicLibraryState) => void) | null>
): CloudSyncStatus {
  const { user } = useAccount();
  const uid = user?.uid ?? null;
  const [status, setStatus] = useState<CloudSyncStatus>('off');
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (!uid || !isHydrated) {
      pushRef.current = null;
      setStatus('off');
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    let pending: MusicLibraryState | null = null;
    let unsubscribe: () => void = () => {};
    let retryTimer: number | undefined;

    const flush = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      const toSend = pending;
      pending = null;
      if (!toSend) return;
      writeCloudLibrary(uid, toSend)
        .then(() => {
          if (!cancelled && !pending) setStatus('synced');
        })
        .catch((err) => {
          console.warn('[cloud-sync] push failed', err);
          noteError(err);
          if (!cancelled) setStatus('error');
        });
    };
    const push = (next: MusicLibraryState) => {
      pending = next;
      setStatus('syncing');
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(flush, PUSH_DEBOUNCE_MS);
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };

    setStatus('syncing');
    void (async () => {
      try {
        const remote = await readCloudLibrary(uid);
        if (cancelled) return;
        let firstTime = true;
        try {
          firstTime = window.localStorage.getItem(mergedFlagKey(uid)) !== '1';
        } catch {
          // ignore
        }
        const decision = decideInitialSync(stateRef.current, remote, firstTime);
        if (decision.apply) applyExternalState(decision.apply);
        if (decision.push) await writeCloudLibrary(uid, decision.push);
        if (cancelled) return;
        try {
          window.localStorage.setItem(mergedFlagKey(uid), '1');
        } catch {
          // ignore
        }
        pushRef.current = push;
        document.addEventListener('visibilitychange', onHidden);
        setStatus('synced');
        const unsub = await watchCloudLibrary(uid, (snap) => {
          if (snap.deviceId === getDeviceId()) return;
          const merged = reconcileLibraries(stateRef.current, snap.state);
          if (signature(merged) !== signature(stateRef.current)) {
            applyExternalState(merged);
            // Our side had history the other device lacked: send the union back (once).
            if (signature(merged) !== signature(snap.state)) push(merged);
            setStatus('synced');
          }
        });
        if (cancelled) unsub();
        else unsubscribe = unsub;
      } catch (err) {
        console.warn('[cloud-sync] initial sync failed', err);
        noteError(err);
        if (!cancelled) {
          setStatus('error');
          retryTimer = window.setTimeout(() => setRetryTick((n) => n + 1), RETRY_MS);
        }
      }
    })();
    const onOnline = () => setRetryTick((n) => n + 1);
    window.addEventListener('online', onOnline);

    return () => {
      cancelled = true;
      flush();
      pushRef.current = null;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('online', onOnline);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      unsubscribe();
    };
  }, [uid, isHydrated, retryTick, stateRef, applyExternalState, pushRef]);

  return status;
}
