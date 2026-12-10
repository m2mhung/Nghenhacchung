import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeRmsEnergy,
  decodeMediaFileToPcm16kChunks,
  decodeWavArrayBufferTo16kMono,
  encodeMono16kToWavBlob,
  filterWhisperHallucination,
  mixToMonoAndResampleTo16k,
  splitPcm16kIntoChunks,
  StreamingSpeechChunker,
} from '../../../src/client/features/meeting-notes/audioPcmChunker.js';
import {
  clearOfflineMeetingNotes,
  getStoredOfflineModelReadyMeta,
  loadOfflineMeetingNotes,
  saveOfflineMeetingNotes,
  setStoredOfflineModelReadyMeta,
} from '../../../src/client/features/meeting-notes/offlineNotesStore.js';
import {
  DEFAULT_OFFLINE_WHISPER_MODEL,
  OfflineWhisperEngine,
  type OfflineSttMockAdapter,
  type OfflineWhisperReply,
  type OfflineWhisperRequest,
} from '../../../src/client/features/meeting-notes/offlineWhisperEngine.js';
import { applyMeetingEntryAdd, createDefaultRoomMeetingNotes } from '../../../src/shared/meetingMinutesEngine.js';

const speech = (length: number, amplitude = 0.13) => new Float32Array(length).fill(amplitude);

afterEach(() => {
  localStorage.clear();
  delete window.__nncOfflineSttMock;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Offline audio', () => {
  it('mixes arbitrary channels and anti-aliases downsampling', () => {
    const input = Float32Array.from({ length: 48000 }, (_, index) => index % 3 === 0 ? 0.75 : 0);
    const result = mixToMonoAndResampleTo16k([input, new Float32Array(48000)], 48000);
    expect(result.length).toBe(16000);
    expect(result.every((value) => value === 0.125)).toBe(true);
    expect(mixToMonoAndResampleTo16k([speech(44100)], 44100)).toHaveLength(16000);
    expect(mixToMonoAndResampleTo16k([], 44100)).toHaveLength(0);
    expect(computeRmsEnergy(result)).toBe(0.125);
  });

  it('decodes a 48 kHz stereo PCM WAV and round-trips mono 16 kHz', async () => {
    const buffer = new ArrayBuffer(44 + 48000 * 4);
    const view = new DataView(buffer);
    new Uint8Array(buffer).set(new TextEncoder().encode('RIFF'), 0);
    new Uint8Array(buffer).set(new TextEncoder().encode('WAVEfmt '), 8);
    new Uint8Array(buffer).set(new TextEncoder().encode('data'), 36);
    for (const [offset, value] of [[4, buffer.byteLength - 8], [16, 16], [24, 48000], [28, 192000], [40, 192000]]) {
      view.setUint32(offset, value, true);
    }
    for (const [offset, value] of [[20, 1], [22, 2], [32, 4], [34, 16]]) view.setUint16(offset, value, true);
    for (let offset = 44; offset < buffer.byteLength; offset += 4) {
      view.setInt16(offset, 16384, true);
      view.setInt16(offset + 2, -8192, true);
    }
    const { pcm16k, durationSec } = decodeWavArrayBufferTo16kMono(buffer);
    expect(durationSec).toBe(1);
    expect(pcm16k).toHaveLength(16000);
    expect(computeRmsEnergy(pcm16k)).toBe(0.125);
    const progress = vi.fn();
    const decoded = await decodeMediaFileToPcm16kChunks(encodeMono16kToWavBlob(pcm16k), { onProgress: progress });
    expect(decoded.chunks[0]).toMatchObject({ startSec: 0, endSec: 1 });
    expect(decoded.chunks[0].rms).toBeCloseTo(0.125, 4);
    expect(progress).toHaveBeenCalledExactlyOnceWith({ chunkIndex: 1, totalChunks: 1 });
    expect(() => decodeWavArrayBufferTo16kMono(new ArrayBuffer(16))).toThrow('RIFF/WAVE');
  });

  it('retains file offsets when silence is skipped', () => {
    const pcm = new Float32Array(20 * 16000);
    pcm.set(speech(16000), 17 * 16000);
    const progress = vi.fn();
    const chunks = splitPcm16kIntoChunks(pcm, { onProgress: progress });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ startSec: 9.75, endSec: 19.75 });
    expect(progress).toHaveBeenLastCalledWith({ chunkIndex: 3, totalChunks: 3 });
  });

  it('skips silence, emits paused speech and flushes a short final utterance', () => {
    const chunker = new StreamingSpeechChunker();
    expect(chunker.pushSamples16k(new Float32Array(16000 * 10))).toEqual([]);
    expect(chunker.pushSamples16k(speech(16000))).toEqual([]);
    const [utterance] = chunker.pushSamples16k(new Float32Array(9600));
    expect(utterance).toHaveLength(16000);
    expect(chunker.pushSamples16k(speech(5200))).toEqual([]);
    expect(chunker.flush()).toHaveLength(5200);
    expect(chunker.flush()).toBeNull();
  });

  it('trims rolling windows with the configured overlap and emits no overlap-only chunk', () => {
    const chunker = new StreamingSpeechChunker();
    const first = speech(136000);
    first.fill(0.25, first.length - 4480);
    const [full] = chunker.pushSamples16k(first);
    expect(full).toHaveLength(136000);
    expect(chunker.pushSamples16k(speech(6400))).toEqual([]);
    const final = chunker.flush();
    expect(final).toHaveLength(10880);
    expect(final?.slice(0, 4480)).toEqual(full.slice(-4480));
    chunker.pushSamples16k(first);
    expect(chunker.pushSamples16k(new Float32Array(9600))).toEqual([]);
    expect(chunker.flush()).toBeNull();
  });

  it('filters Whisper artifacts before transcript storage', () => {
    expect(filterWhisperHallucination(' [BLANK_AUDIO] Chốt lịch (nhạc) [INAUDIBLE] ')).toBe('Chốt lịch');
    expect(filterWhisperHallucination('Subtitles by Amara.org.')).toBe('');
    expect(filterWhisperHallucination('Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn')).toBe('');
    expect(filterWhisperHallucination('yeah yeah yeah yeah YEAH!')).toBe('');
    expect(filterWhisperHallucination('Hello', 0.0001)).toBe('');
  });
});

describe('Offline notes persistence', () => {
  const sourceNotes = () => {
    const notes = createDefaultRoomMeetingNotes('Sprint');
    const result = applyMeetingEntryAdd(notes, { userId: 'minh', nickname: 'Minh' },
      { source: 'file', text: 'Prepare the handover' }, 1000);
    if (!result.ok) throw new Error(result.error);
    return result.meetingNotes;
  };

  it('writes IndexedDB, keeps room drafts separate, and recovers across reopened connections', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    await saveOfflineMeetingNotes(sourceNotes(), 'room-a');
    localStorage.clear();
    expect((await loadOfflineMeetingNotes('room-a')).entries[0]).toMatchObject({ source: 'file' });
    expect((await loadOfflineMeetingNotes()).entries).toEqual([]);
    await clearOfflineMeetingNotes('room-a', 'Sprint');
    localStorage.clear();
    expect((await loadOfflineMeetingNotes('room-a')).entries).toEqual([]);
  });

  it('uses localStorage when IndexedDB is blocked and prefers the newer fallback after recovery', async () => {
    const healthyDb = new IDBFactory();
    vi.stubGlobal('indexedDB', healthyDb);
    await saveOfflineMeetingNotes(sourceNotes());
    vi.stubGlobal('indexedDB', {
      open() {
        const request = { onblocked: () => {} };
        queueMicrotask(() => request.onblocked());
        return request;
      },
    });
    expect((await loadOfflineMeetingNotes()).entries).toHaveLength(1);
    await clearOfflineMeetingNotes();
    vi.stubGlobal('indexedDB', healthyDb);
    expect((await loadOfflineMeetingNotes()).entries).toEqual([]);
    setStoredOfflineModelReadyMeta({ modelId: DEFAULT_OFFLINE_WHISPER_MODEL, cachedAt: 42 });
    expect(getStoredOfflineModelReadyMeta()).toEqual({ modelId: DEFAULT_OFFLINE_WHISPER_MODEL, cachedAt: 42 });
    setStoredOfflineModelReadyMeta(null);
    expect(getStoredOfflineModelReadyMeta()).toBeNull();
  });
});

describe('Offline Whisper controller', () => {
  it('routes through the global mock and reports preparation progress', async () => {
    const progress = vi.fn();
    window.__nncOfflineSttMock = {
      prepareModel: async ({ onProgress }) => onProgress?.(42),
      transcribePcm16k: () => '[BLANK_AUDIO] Chốt lịch',
    };
    const engine = new OfflineWhisperEngine();
    expect(engine.getStatus()).toBe('idle');
    const preparation = engine.prepareModel({ lang: 'vi-VN', onProgress: progress });
    expect(engine.getStatus()).toBe('downloading');
    await preparation;
    expect(engine.getStatus()).toBe('ready');
    expect(progress.mock.calls.flat()).toEqual([0, 42, 100]);
    await expect(engine.transcribePcm16k({ pcm16k: speech(16000), lang: 'vi-VN' })).resolves.toBe('Chốt lịch');
  });

  it('bounds the FIFO and keeps draining after a failed transcription', async () => {
    const releases: Array<() => void> = [];
    const transcribe = vi.fn<OfflineSttMockAdapter['transcribePcm16k']>(({ pcm16k }) => new Promise((resolve, reject) => {
      releases.push(() => pcm16k[0] < 0.5 ? reject(new Error('first failed')) : resolve('next'));
    }));
    const engine = new OfflineWhisperEngine({ mock: { transcribePcm16k: transcribe } });
    const queue = Array.from({ length: 12 }, (_, index) => engine.transcribePcm16k({
      pcm16k: speech(100, index === 0 ? 0.3 : 0.7),
      lang: 'en-US',
    }));
    const failed = expect(queue[0]).rejects.toThrow('first failed');
    await expect(engine.transcribePcm16k({ pcm16k: speech(100), lang: 'en-US' })).rejects.toThrow('queue is full');
    for (let index = 0; index < queue.length; index++) {
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(index + 1));
      releases[index]();
      await (index === 0 ? failed : expect(queue[index]).resolves.toBe('next'));
    }
  });

  it('correlates worker replies and transfers a copy of the caller PCM', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ body: null }));
    const worker = {
      onmessage: (_event: MessageEvent<OfflineWhisperReply>) => {},
      terminate: vi.fn(),
      postMessage: vi.fn((message: OfflineWhisperRequest, transfer: Transferable[]) => {
        const reply: OfflineWhisperReply = message.type === 'init'
          ? { type: 'ready', requestId: message.requestId, modelId: message.modelId! }
          : { type: 'result', requestId: message.requestId, text: '(music) ready' };
        if (message.type === 'transcribe') structuredClone(message, { transfer });
        queueMicrotask(() => worker.onmessage(new MessageEvent('message', { data: reply })));
      }),
    };
    const engine = new OfflineWhisperEngine({ workerFactory: () => worker as unknown as Worker });
    const pcm16k = speech(16000);
    await expect(engine.transcribePcm16k({ pcm16k, lang: 'en-US' })).resolves.toBe('ready');
    expect(pcm16k).toHaveLength(16000);
    expect(worker.postMessage.mock.calls[0][0]).toMatchObject({ type: 'init', modelId: DEFAULT_OFFLINE_WHISPER_MODEL });
    expect(worker.postMessage.mock.calls[1][0]).toMatchObject({ type: 'transcribe', lang: 'en-US' });
    expect(getStoredOfflineModelReadyMeta()?.modelId).toBe(DEFAULT_OFFLINE_WHISPER_MODEL);
    expect(fetch).toHaveBeenCalledWith('/assets/ort/ort-wasm-simd-threaded.jsep.wasm');
  });
});
