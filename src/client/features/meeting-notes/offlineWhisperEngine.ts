import type { MeetingSpeechLang } from '../../../shared/types.js';
import { computeRmsEnergy, filterWhisperHallucination } from './audioPcmChunker.js';
import { setStoredOfflineModelReadyMeta } from './offlineNotesStore.js';

export const DEFAULT_OFFLINE_WHISPER_MODEL = 'onnx-community/whisper-tiny';
const QUEUE_LIMIT = 12;
const ORT_DIR = '/assets/ort/';

type PrepareOptions = { lang: MeetingSpeechLang; onProgress?: (pct: number) => void };
type TranscribeOptions = { pcm16k: Float32Array; lang: MeetingSpeechLang; rms?: number };
type Status = 'idle' | 'downloading' | 'ready' | 'error';

export interface OfflineSttMockAdapter {
  prepareModel?: (opts: PrepareOptions) => Promise<void>;
  transcribePcm16k: (opts: TranscribeOptions) => Promise<string> | string;
}

declare global {
  interface Window {
    __nncOfflineSttMock?: OfflineSttMockAdapter;
  }
}

type WorkerCommand =
  | { type: 'init'; modelId?: string }
  | { type: 'transcribe'; pcm16k: Float32Array; lang: MeetingSpeechLang };

export type OfflineWhisperRequest = WorkerCommand & { requestId: number };

export type OfflineWhisperReply =
  | { type: 'progress'; requestId: number; progress: number; statusText: string }
  | { type: 'ready'; requestId: number; modelId: string }
  | { type: 'result'; requestId: number; text: string }
  | { type: 'error'; requestId: number; message: string };

type WorkerResult = Extract<OfflineWhisperReply, { type: 'ready' | 'result' }>;

function createWorker(): Worker {
  return new Worker(new URL('./offlineWhisper.worker.ts', import.meta.url), { type: 'module' });
}

async function warmOrtAssets(): Promise<void> {
  // These same-origin requests also populate the app shell service worker cache.
  const modules = ['ort-wasm-simd-threaded', 'ort-wasm-simd-threaded.jsep'];
  const urls = modules.flatMap((name) => ['wasm', 'mjs'].map((extension) => `${ORT_DIR}${name}.${extension}`));
  if (import.meta.env.PROD) urls.push(import.meta.url);
  await Promise.allSettled(urls.map(async (url) => {
    const response = await fetch(url);
    await response.body?.pipeTo(new WritableStream());
  }));
}

export class OfflineWhisperEngine {
  private worker?: Worker;
  private requestId = 0;
  private jobs = new Map<number, {
    resolve: (result: WorkerResult) => void;
    reject: (error: Error) => void;
    onProgress?: (pct: number) => void;
  }>();
  private status: Status = 'idle';
  private preparing?: Promise<void>;
  private progress = 0;
  private progressListeners = new Set<(pct: number) => void>();
  private tail = Promise.resolve();
  private queued = 0;

  constructor(private readonly options: { mock?: OfflineSttMockAdapter; workerFactory?: () => Worker } = {}) {}

  getStatus(): Status {
    return this.status;
  }

  private get mock(): OfflineSttMockAdapter | undefined {
    return this.options.mock ?? (typeof window === 'undefined' ? undefined : window.__nncOfflineSttMock);
  }

  private reportProgress = (value: number) => {
    if (!Number.isFinite(value) || this.status !== 'downloading') return;
    this.progress = Math.max(this.progress, Math.min(100, value));
    for (const listener of this.progressListeners) listener(this.progress);
  };

  prepareModel(options: PrepareOptions): Promise<void> {
    const { onProgress } = options;
    if (this.status === 'ready') {
      onProgress?.(100);
      return Promise.resolve();
    }
    if (!this.preparing) {
      this.status = 'downloading';
      this.progress = 0;
      this.preparing = Promise.resolve().then(async () => {
        const mock = this.mock;
        if (mock) {
          await mock.prepareModel?.({ lang: options.lang, onProgress: this.reportProgress });
        } else {
          const warmup = warmOrtAssets();
          const result = await this.request({ type: 'init', modelId: DEFAULT_OFFLINE_WHISPER_MODEL }, this.reportProgress);
          if (result.type !== 'ready') throw new Error('Unexpected Whisper initialization response.');
          await warmup;
        }
        setStoredOfflineModelReadyMeta({ modelId: DEFAULT_OFFLINE_WHISPER_MODEL, cachedAt: Date.now() });
        this.reportProgress(100);
        this.status = 'ready';
      }).catch((error) => {
        this.status = 'error';
        throw error;
      }).finally(() => {
        this.preparing = undefined;
        this.progressListeners.clear();
      });
    }
    if (onProgress) {
      this.progressListeners.add(onProgress);
      onProgress(this.progress);
    }
    return this.preparing;
  }

  transcribePcm16k(options: TranscribeOptions): Promise<string> {
    if (this.queued >= QUEUE_LIMIT) return Promise.reject(new Error('Offline Whisper transcription queue is full.'));
    const rms = options.rms ?? computeRmsEnergy(options.pcm16k);
    if (rms < 0.0015 || !options.pcm16k.length) return Promise.resolve('');
    const pcm16k = new Float32Array(options.pcm16k);
    this.queued++;
    const task = this.tail.then(async () => {
      await this.prepareModel({ lang: options.lang });
      const mock = this.mock;
      if (mock) {
        return filterWhisperHallucination(await mock.transcribePcm16k({ pcm16k, lang: options.lang, rms }), rms);
      }
      const result = await this.request({ type: 'transcribe', pcm16k, lang: options.lang });
      if (result.type !== 'result') throw new Error('Unexpected Whisper transcription response.');
      return filterWhisperHallucination(result.text, rms);
    }).finally(() => {
      this.queued--;
    });
    this.tail = task.then(() => {}, () => {});
    return task;
  }

  private request(command: WorkerCommand, onProgress?: (pct: number) => void): Promise<WorkerResult> {
    return new Promise((resolve, reject) => {
      const worker = this.worker ??= this.openWorker();
      const requestId = ++this.requestId;
      this.jobs.set(requestId, { resolve, reject, onProgress });
      try {
        const transfer = command.type === 'transcribe' ? [command.pcm16k.buffer as ArrayBuffer] : [];
        worker.postMessage({ ...command, requestId } satisfies OfflineWhisperRequest, transfer);
      } catch (error) {
        this.jobs.delete(requestId);
        reject(error);
      }
    });
  }

  private openWorker(): Worker {
    const worker = (this.options.workerFactory ?? createWorker)();
    worker.onmessage = ({ data }: MessageEvent<OfflineWhisperReply>) => {
      const job = this.jobs.get(data.requestId);
      if (!job) return;
      if (data.type === 'progress') {
        job.onProgress?.(data.progress);
        return;
      }
      this.jobs.delete(data.requestId);
      if (data.type === 'error') job.reject(new Error(data.message));
      else job.resolve(data);
    };
    const fail = (message: string) => {
      worker.terminate();
      this.worker = undefined;
      this.status = 'error';
      for (const job of this.jobs.values()) job.reject(new Error(message));
      this.jobs.clear();
    };
    worker.onerror = (event) => fail(event.message || 'Offline Whisper worker failed.');
    worker.onmessageerror = () => fail('Offline Whisper worker sent an unreadable message.');
    return worker;
  }
}

export const offlineWhisperEngine = new OfflineWhisperEngine();
