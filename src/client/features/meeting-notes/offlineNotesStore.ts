import { cloneRoomMeetingNotes, createDefaultRoomMeetingNotes } from '../../../shared/meetingMinutesEngine.js';
import type { RoomMeetingNotesState } from '../../../shared/types.js';

export const STANDALONE_OFFLINE_SESSION_KEY = 'standalone-offline';
const DB_NAME = 'nnc_offline_notes_v1';
const STORE = 'sessions';
const PREFIX = 'nnc_offline_notes:';
const MODEL_KEY = 'nnc_offline_model_ready_v1';

interface StoredSession {
  savedAt: number;
  notes: RoomMeetingNotesState;
}

interface ModelReadyMeta {
  modelId: string;
  cachedAt: number;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Offline notes database is blocked.'));
    };
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) db.close();
      else {
        db.onversionchange = () => db.close();
        resolve(db);
      }
    };
  });
}

async function accessSession(sessionKey: string, value?: StoredSession): Promise<StoredSession | undefined> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, value ? 'readwrite' : 'readonly');
      const store = transaction.objectStore(STORE);
      const request = value ? store.put(value, sessionKey) : store.get(sessionKey);
      transaction.oncomplete = () => resolve(value ? undefined : request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error('Offline notes transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

function readBackup(sessionKey: string): StoredSession | undefined {
  try {
    const raw = localStorage.getItem(PREFIX + sessionKey);
    const saved = raw ? JSON.parse(raw) as Partial<StoredSession> | null : null;
    if (typeof saved?.savedAt === 'number' && saved.notes) return saved as StoredSession;
  } catch {
    // Storage can be disabled or contain an invalid entry.
  }
}

export async function loadOfflineMeetingNotes(
  sessionKey = STANDALONE_OFFLINE_SESSION_KEY,
  roomName?: string,
): Promise<RoomMeetingNotesState> {
  const primary = await accessSession(sessionKey).catch(() => undefined);
  const backup = readBackup(sessionKey);
  const latest = backup && (!primary || backup.savedAt > primary.savedAt) ? backup : primary;
  return latest ? cloneRoomMeetingNotes(latest.notes, roomName) : createDefaultRoomMeetingNotes(roomName);
}

let lastWrite = 0;

export async function saveOfflineMeetingNotes(
  notes: RoomMeetingNotesState,
  sessionKey = STANDALONE_OFFLINE_SESSION_KEY,
): Promise<void> {
  lastWrite = Math.max(Date.now(), lastWrite + 1, (readBackup(sessionKey)?.savedAt ?? 0) + 1);
  const saved = { savedAt: lastWrite, notes: cloneRoomMeetingNotes(notes) };
  let backupWritten = false;
  try {
    localStorage.setItem(PREFIX + sessionKey, JSON.stringify(saved));
    backupWritten = true;
  } catch {
    // IndexedDB can still succeed when the backup is unavailable.
  }
  try {
    await accessSession(sessionKey, saved);
  } catch (error) {
    if (!backupWritten) throw new Error('Offline notes could not be saved.', { cause: error });
  }
}

export async function clearOfflineMeetingNotes(
  sessionKey = STANDALONE_OFFLINE_SESSION_KEY,
  roomName?: string,
): Promise<RoomMeetingNotesState> {
  // Persist a fresh session so a stale copy cannot reappear after backend recovery.
  const notes = createDefaultRoomMeetingNotes(roomName);
  await saveOfflineMeetingNotes(notes, sessionKey);
  return notes;
}

export function getStoredOfflineModelReadyMeta(): ModelReadyMeta | null {
  try {
    const value = JSON.parse(localStorage.getItem(MODEL_KEY) ?? 'null') as Partial<ModelReadyMeta> | null;
    if (typeof value?.modelId === 'string' && value.modelId &&
        typeof value.cachedAt === 'number' && Number.isFinite(value.cachedAt)) {
      return { modelId: value.modelId, cachedAt: value.cachedAt };
    }
  } catch {
    // Readiness metadata is advisory.
  }
  return null;
}

export function setStoredOfflineModelReadyMeta(meta: ModelReadyMeta | null): void {
  try {
    if (meta) localStorage.setItem(MODEL_KEY, JSON.stringify(meta));
    else localStorage.removeItem(MODEL_KEY);
  } catch {
    // Readiness metadata is advisory.
  }
}
