import { sanitizeLibraryState } from '../library/libraryStorage.js';
import type { MusicLibraryState } from '../library/types.js';
import { loadFirebase } from './firebaseClient.js';

/** Firestore: users/{uid}/library/main = { schema, json, updatedAt, deviceId }. */
const DEVICE_ID_KEY = 'nnc_device_id';

export interface CloudLibrarySnapshot {
  state: MusicLibraryState;
  updatedAt: number;
  deviceId: string;
}

let cachedDeviceId: string | null = null;
export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  let id: string | null = null;
  try {
    id = window.localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem(DEVICE_ID_KEY, id);
    }
  } catch {
    id = `dev-${Math.random().toString(36).slice(2, 10)}`;
  }
  cachedDeviceId = id;
  return id;
}

function parseDoc(data: Record<string, unknown> | undefined): CloudLibrarySnapshot | null {
  if (!data || typeof data.json !== 'string') return null;
  try {
    const state = sanitizeLibraryState(JSON.parse(data.json));
    if (!state) return null;
    return {
      state,
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : state.updatedAt,
      deviceId: typeof data.deviceId === 'string' ? data.deviceId : '',
    };
  } catch {
    return null;
  }
}

async function libraryDoc(uid: string) {
  const sdk = await loadFirebase();
  return { sdk, ref: sdk.fsMod.doc(sdk.db, 'users', uid, 'library', 'main') };
}

export async function readCloudLibrary(uid: string): Promise<CloudLibrarySnapshot | null> {
  const { sdk, ref } = await libraryDoc(uid);
  const snap = await sdk.fsMod.getDoc(ref);
  return snap.exists() ? parseDoc(snap.data()) : null;
}

export async function writeCloudLibrary(uid: string, state: MusicLibraryState): Promise<void> {
  const { sdk, ref } = await libraryDoc(uid);
  await sdk.fsMod.setDoc(ref, {
    schema: 1,
    json: JSON.stringify(state),
    updatedAt: state.updatedAt,
    deviceId: getDeviceId(),
    savedAt: sdk.fsMod.serverTimestamp(),
  });
}

/** Live updates from other devices. Resolves to an unsubscribe function. */
export async function watchCloudLibrary(
  uid: string,
  onRemote: (snap: CloudLibrarySnapshot) => void
): Promise<() => void> {
  const { sdk, ref } = await libraryDoc(uid);
  return sdk.fsMod.onSnapshot(ref, (snap) => {
    if (!snap.exists() || snap.metadata.hasPendingWrites) return;
    const parsed = parseDoc(snap.data());
    if (parsed) onRemote(parsed);
  });
}
