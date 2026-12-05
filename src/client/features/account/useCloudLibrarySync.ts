import { useEffect, useState, type MutableRefObject } from 'react';
import { mergeLibraryStates } from '../library/libraryStorage.js';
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
const mergedFlagKey = (uid: string) => `nnc_cloud_merged_${uid}`;

export interface InitialSyncDecision {
  /** State to adopt locally (null = keep local as is). */
  apply: MusicLibraryState | null;
  /** State to upload (null = cloud is already current). */
  push: MusicLibraryState | null;
}

/**
 * First sign-in on a device: union the local library into the cloud (nothing is lost).
 * Afterwards the newer side wins as a whole, so deletions made on another device stick.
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
  if (remote.updatedAt > local.updatedAt) return { apply: remote.state, push: null };
  if (local.updatedAt > remote.updatedAt) return { apply: null, push: local };
  return { apply: null, push: null };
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
        .catch(() => {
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
          if (snap.updatedAt > stateRef.current.updatedAt) {
            applyExternalState(snap.state);
            setStatus('synced');
          }
        });
        if (cancelled) unsub();
        else unsubscribe = unsub;
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      flush();
      pushRef.current = null;
      document.removeEventListener('visibilitychange', onHidden);
      unsubscribe();
    };
  }, [uid, isHydrated, stateRef, applyExternalState, pushRef]);

  return status;
}
