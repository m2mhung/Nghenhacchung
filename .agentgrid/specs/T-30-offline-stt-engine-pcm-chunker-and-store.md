# T-30: Offline On-Device Whisper STT Engine (Web Worker + Same-Origin WASM), 16kHz PCM + VAD Chunker, Persistent Offline Notes Store & Transcript Source Contracts

## Goal
Build the complete, 100% free (zero paid APIs), browser-local technical foundation for **Offline Take-Note & Live Stream / Audio-Video Transcription** (`Milestone M7`):
1. Extend `MeetingTranscriptSource` (`'speech' | 'manual' | 'livestream' | 'file' | 'offline-mic'`) backward-compatibly in `src/shared/types.ts` and `src/shared/meetingMinutesEngine.ts` so Socket.IO, Vercel WebRTC P2P, and Markdown/Text exporters preserve and label live-stream, file, and offline-mic entries accurately.
2. Build **`src/client/features/meeting-notes/audioPcmChunker.ts`**:
   - Resample any arbitrary sample rate (`44.1kHz`, `48kHz`, stereo/mono) down to `16,000 Hz` mono `Float32Array` PCM required by Whisper.
   - Live streaming **RMS Energy VAD + Smart Utterance Chunker** for `MediaStream` inputs (Tab / Live Stream audio from `getDisplayMedia`, remote stream, or offline mic): skips pure silence so Whisper never hallucinates on silent frames, flushes clean utterances on `~550ms` speech pause (after `>= 1.0s` speech) or max `8.5s` rolling window with `0.3s` overlap.
   - Local file / buffer decoder (`AudioContext.decodeAudioData` + pure-JS RIFF PCM WAV fallback decoder) splitting `.wav`/`.mp3`/`.m4a`/`.webm`/`.ogg`/`.mp4` files into `10s` `16kHz` mono chunks with progress reporting (`chunkIndex`, `totalChunks`) and relative offset timestamps (`startSec`, `endSec`).
   - Whisper silence/boilerplate hallucination filter (`filterWhisperHallucination`).
3. Build **`src/client/features/meeting-notes/offlineNotesStore.ts`**:
   - Resilient `IndexedDB` primary + `localStorage` fallback store (following the proven dual-storage resilience pattern in `src/client/features/library/`) persisting:
     - Standalone offline/live-stream note sessions (`RoomMeetingNotesState`) so users can take notes, reload the browser while **100% offline**, and never lose transcripts or tasks.
     - Per-room local draft backup (`roomId -> RoomMeetingNotesState`) + offline STT model readiness metadata.
4. Build **`src/client/features/meeting-notes/offlineWhisperEngine.ts` + `offlineWhisper.worker.ts`** + same-origin ONNX Runtime Web WASM bundling:
   - Install `@huggingface/transformers` in `devDependencies` (bundled into Vite client worker ONLY; **never** imported by `api/*.ts` or `src/server/**`).
   - Copy required `onnxruntime-web` `.wasm` / `.mjs` runtime files into `dist/client/assets/ort/` during `npm run build` (and serve `/assets/ort/` in Vite dev) so ONNX Runtime loads WASM **same-origin** (`env.backends.onnx.wasm.wasmPaths = '/assets/ort/'`), never failing when the user reloads completely offline (`navigator.onLine === false`) and keeping `vercel.json` untouched!
   - Ensure `e2e/vercelStatelessServer.ts` includes `'.wasm': 'application/wasm'` and `'.mjs': 'application/javascript'` in `MIME_BY_EXT`.
   - Support `prepareModel({ lang, onProgress })`, `transcribePcm16k({ pcm16k, lang })`, status inspection, and an injectable/global test mock adapter (`window.__nncOfflineSttMock`) declared in ONE canonical place (`.agentgrid/LESSONS.md` §3) for fast deterministic unit & Playwright E2E tests.

## Non-Goals (Handled in T-31)
- Do NOT modify `App.tsx`, `CommsPanel.tsx`, `MeetingNotesStrip.tsx`, or `MeetingMinutesModal.tsx` UI in `T-30` (`T-31` wires all UI controls, `getDisplayMedia` live-stream picker, file picker, Service Worker `v11`, and Playwright E2E).

## Constraints
- **Zero Paid APIs**: 100% free open-source in-browser execution (`@huggingface/transformers` + Web Audio API + IndexedDB).
- **Vercel Serverless Safety**: NEVER import `@huggingface/transformers` or `onnxruntime-*` from `api/*.ts`, `src/server/**`, or `src/shared/**`. Do NOT alter `vercel.json` (`e2e/vercelStatelessServer.ts` strictly asserts `vercel.json`'s `buildCommand` and `rewrites`!).
- **Single Global `Window` Type Declaration (`.agentgrid/LESSONS.md` §3)**: Declare `window.__nncOfflineSttMock` in ONE canonical module (`offlineWhisperEngine.ts`) and nowhere else.
- **Clean Worktree Before Submit (`.agentgrid/LESSONS.md` §1)**: Delete `dist/` and `test-results/` before running `agrid ticket submit T-30`. Never run `git push` or `vercel --prod`.

---

## Detailed Technical Specification

### 1. Transcript Source Contract Extension (`src/shared/types.ts` & `src/shared/meetingMinutesEngine.ts`)
1. In `src/shared/types.ts`:
   ```ts
   export type MeetingTranscriptSource =
     | 'speech'
     | 'manual'
     | 'livestream'
     | 'file'
     | 'offline-mic';
   ```
2. In `src/shared/meetingMinutesEngine.ts`:
   - Add helper `normalizeMeetingTranscriptSource(raw: unknown): MeetingTranscriptSource`:
     - Returns `'manual'`, `'livestream'`, `'file'`, or `'offline-mic'` when `raw` matches one of those exact strings; otherwise defaults to `'speech'`.
   - Use `normalizeMeetingTranscriptSource` in `cloneRoomMeetingNotes` (replacing `e.source === 'manual' ? 'manual' : 'speech'`).
   - In `applyMeetingEntryAdd`:
     - Use `const source = normalizeMeetingTranscriptSource(raw.source);`.
     - Live-session recording gate: require `base.isRecording === true` ONLY for live stream/mic sources (`source === 'speech' || source === 'livestream' || source === 'offline-mic'`). Allow `source === 'manual'` and `source === 'file'` even when `!base.isRecording` (so importing/transcribing a local audio/video file works anytime without starting a live voice recording!).
     - Apply the `SPEECH_DEDUPE_WINDOW_MS` (`2500ms`) duplicate-utterance filter for `'speech'`, `'livestream'`, and `'offline-mic'`.
   - Export helper `getMeetingSourceBadgeLabelVi(source: MeetingTranscriptSource): string`:
     - `'speech'` -> `'🎙 Giọng nói'`
     - `'offline-mic'` -> `'🎙 Mic Offline'`
     - `'livestream'` -> `'📺 Live Stream'`
     - `'file'` -> `'📁 File ghi âm'`
     - `'manual'` -> `'✍️ Ghi chú'`
   - In `formatMeetingMinutesMarkdown` & `formatMeetingMinutesText` section 5 (`Nhật ký trao đổi`), keep existing `[HH:MM:SS] **Speaker**: Text` format compatible with existing `T-27`/`T-28` unit & E2E tests (do not break existing test assertions!).

### 2. Audio Resampler, RMS VAD Live Chunker & Local File Decoder (`src/client/features/meeting-notes/audioPcmChunker.ts`)
1. **`TARGET_WHISPER_SAMPLE_RATE = 16000`**.
2. **Pure DSP Functions (100% unit-testable in Node/Vitest without Web Audio hardware)**:
   - `mixToMonoAndResampleTo16k(channels: Float32Array[], sourceSampleRate: number): Float32Array`:
     - Averages `1..N` channels into mono, then resamples cleanly to `16000 Hz` via linear/box-averaging anti-aliased interpolation. Handles `sourceSampleRate === 16000` fast-path copy and empty inputs safely.
   - `computeRmsEnergy(samples: Float32Array): number`:
     - Computes root-mean-square amplitude (`0..1`).
   - `decodeWavArrayBufferTo16kMono(buffer: ArrayBuffer): { pcm16k: Float32Array; durationSec: number }`:
     - Pure-JS RIFF/WAVE parser supporting `16-bit PCM` (`audioFormat === 1`, `bitsPerSample === 16`), `8-bit PCM`, and `32-bit IEEE Float` (`audioFormat === 3`), mono or multi-channel, any sample rate -> resampled to `16000 Hz` mono `Float32Array`. Throws a clear descriptive error on non-WAV or unsupported headers.
   - `encodeMono16kToWavBlob(pcm16k: Float32Array): Blob` (helpful utility for tests & audio fixtures).
   - `splitPcm16kIntoChunks(pcm16k: Float32Array, options?: { chunkSec?: number; overlapSec?: number; minRms?: number }): Array<{ pcm16k: Float32Array; startSec: number; endSec: number; rms: number }>`:
     - Splits decoded file PCM into windows (default `chunkSec = 10`, `overlapSec = 0.25`, skipping completely silent chunks below `minRms = 0.0015`).
   - `class StreamingSpeechChunker`:
     - Stateful `16kHz` streaming VAD accumulator configured with `{ minSpeechRms?: number; silenceHoldMs?: number; minChunkDurationMs?: number; maxChunkDurationMs?: number; overlapMs?: number }` (defaults: `minSpeechRms = 0.006`, `silenceHoldMs = 550`, `minChunkDurationMs = 900`, `maxChunkDurationMs = 8500`, `overlapMs = 280`).
     - `pushSamples16k(frame16k: Float32Array): Float32Array[]`: returns `0` or more ready speech chunks whenever an utterance finishes (silence pause `>= silenceHoldMs` after speech `>= minChunkDurationMs`) or hits `maxChunkDurationMs`. Pure silence frames never trigger chunks.
     - `flush(): Float32Array | null`: flushes any remaining buffered speech (`>= 320ms` of non-silent audio) when capture stops.
   - `filterWhisperHallucination(rawText: string, chunkRms?: number): string`:
     - Trims whitespace, strips known Whisper silence/subtitle artifacts (`[BLANK_AUDIO]`, `[INAUDIBLE]`, `(nhạc)`, `(music)`, `[âm nhạc]`, `Subtitles by Amara.org`, `Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn`, repeated single-token loops >= 5x), and returns `''` if nothing meaningful remains.
3. **Browser Live `MediaStream` & `File` Helpers**:
   - `startMediaStreamPcm16kCapture(stream: MediaStream, options: { onChunk: (chunk: { pcm16k: Float32Array; rms: number }) => void; onAudioLevel?: (rms: number) => void; chunkerOptions?: ... }): { stop: () => Promise<void> }`:
     - Validates `stream.getAudioTracks().length > 0`.
     - Creates a dedicated `AudioContext` (do NOT mutate `sharedAudioContext`, `navigator.audioSession.type`, or `audioDuckingFactor`!), connects `createMediaStreamSource(stream)` into an `AudioWorkletNode` or `ScriptProcessorNode(4096, 1, 1)` connected to a zero-gain `GainNode` (`gain.value = 0`) -> `ctx.destination` so the audio graph ticks reliably in Chromium/WebKit without echoing duplicate sound to speakers!
     - Downsamples frames to `16kHz`, feeds `StreamingSpeechChunker`, invokes `onChunk`, and on `stop()` flushes final buffered speech, disconnects nodes, and closes the dedicated `AudioContext` cleanly (never stopping `stream`'s tracks unless caller requests it, so tapping an active `window.__ngheNhacTabAudioStream` never kills the room's Tab Share!).
   - `decodeMediaFileToPcm16kChunks(fileOrBlob: Blob, options?: { chunkSec?: number; minRms?: number }): Promise<{ durationSec: number; chunks: Array<{ pcm16k: Float32Array; startSec: number; endSec: number; rms: number }> }>`:
     - Tries `decodeWavArrayBufferTo16kMono` first if RIFF/WAVE header matches (`RIFF....WAVE`), otherwise decodes via an isolated `AudioContext.decodeAudioData` -> `mixToMonoAndResampleTo16k` -> `splitPcm16kIntoChunks` and closes the `AudioContext`.

### 3. Persistent Offline Notes Store (`src/client/features/meeting-notes/offlineNotesStore.ts`)
- Dual-backend persistence (`IndexedDB` database `'nnc_offline_notes_v1'` object store `'sessions'` + automatic `localStorage` fallback key prefix `'nnc_offline_notes:'` when `indexedDB` is unavailable or blocked):
  - `STANDALONE_OFFLINE_SESSION_KEY = 'standalone-offline'`
  - `loadOfflineMeetingNotes(sessionKey?: string, roomName?: string): Promise<RoomMeetingNotesState>`
  - `saveOfflineMeetingNotes(notes: RoomMeetingNotesState, sessionKey?: string): Promise<void>`
  - `clearOfflineMeetingNotes(sessionKey?: string, roomName?: string): Promise<RoomMeetingNotesState>`
  - `getStoredOfflineModelReadyMeta(): { modelId: string; cachedAt: number } | null`
  - `setStoredOfflineModelReadyMeta(meta: { modelId: string; cachedAt: number } | null): void`

### 4. On-Device Whisper Web Worker & Same-Origin ONNX WASM (`src/client/features/meeting-notes/offlineWhisperEngine.ts`, `offlineWhisper.worker.ts`, `scripts/copy-ort-wasm.mjs`)
1. **Dependency & Build Asset Pipeline**:
   - Add `@huggingface/transformers` to `devDependencies` in `package.json`.
   - Create `scripts/copy-ort-wasm.mjs`: copies `ort-wasm*.wasm` and `ort-wasm*.mjs` from `node_modules/onnxruntime-web/dist/` into `public/assets/ort/` (gitignored like `public/demo-tracks/`!) AND `dist/client/assets/ort/` if `dist/client` exists.
   - Add `public/assets/ort/` to `.gitignore`.
   - Update `package.json` scripts cleanly:
     - Keep `"build": "tsc --noEmit && node scripts/copy-ort-wasm.mjs && vite build && node scripts/generate-static-demo-tracks.mjs"` — WAIT: remember `e2e/vercelStatelessServer.ts` checks `vercel.json`'s `buildCommand === "npm run build"`, NOT `package.json`'s internal script string! Having `npm run build` run `copy-ort-wasm.mjs` before `vite build` copies `public/assets/ort/*` straight into `dist/client/assets/ort/*` automatically during `vite build`! Also run `node scripts/copy-ort-wasm.mjs` in `"predev": "node scripts/copy-ort-wasm.mjs"` (or inside `vite.config.ts` plugin `buildStart`) so `npm run dev` also serves `/assets/ort/*` automatically!
   - Update `e2e/vercelStatelessServer.ts` `MIME_BY_EXT` to include `'.wasm': 'application/wasm'` and `'.mjs': 'application/javascript'`.
2. **Web Worker (`src/client/features/meeting-notes/offlineWhisper.worker.ts`)**:
   - Dynamically imports `@huggingface/transformers`, configures:
     - `env.allowLocalModels = false;`
     - `env.useBrowserCache = true;`
     - `if (env.backends?.onnx?.wasm) { env.backends.onnx.wasm.wasmPaths = '/assets/ort/'; env.backends.onnx.wasm.numThreads = 1; }` (`numThreads = 1` guarantees WASM works WITHOUT requiring `Cross-Origin-Embedder-Policy: require-corp` headers that would break YouTube/SoundCloud cross-origin iframes!! **CRITICAL**: NEVER add COOP/COEP headers because YouTube & SoundCloud iframes require standard cross-origin embedding!).
   - Default compact multilingual model: `DEFAULT_OFFLINE_WHISPER_MODEL = 'onnx-community/whisper-tiny'` (with `dtype: 'q8'`, fallback `'fp32'` if needed).
   - Message protocol:
     - `{ type: 'init', requestId, modelId? }` -> emits `{ type: 'progress', progress: 0..100, statusText }` events and resolves `{ type: 'ready', requestId, modelId }`.
     - `{ type: 'transcribe', requestId, pcm16k: Float32Array, lang: 'vi-VN' | 'en-US' }` -> runs `transcriber(pcm16k, { language: lang === 'en-US' ? 'english' : 'vietnamese', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 })`, passes result through `filterWhisperHallucination`, resolves `{ type: 'result', requestId, text }`.
3. **Main-Thread Controller (`src/client/features/meeting-notes/offlineWhisperEngine.ts`)**:
   - Single canonical `Window` augmentation:
     ```ts
     export interface OfflineSttMockAdapter {
       prepareModel?: (opts: { lang: MeetingSpeechLang; onProgress?: (pct: number) => void }) => Promise<void>;
       transcribePcm16k: (opts: { pcm16k: Float32Array; lang: MeetingSpeechLang; rms?: number }) => Promise<string> | string;
     }
     declare global {
       interface Window {
         __nncOfflineSttMock?: OfflineSttMockAdapter;
       }
     }
     ```
   - Serializes `transcribePcm16k` calls through an internal async queue (max queue depth 12 so live stream chunks process sequentially in FIFO order without concurrent WASM OOM).
   - If `window.__nncOfflineSttMock` is present, routes `prepareModel` and `transcribePcm16k` through the mock adapter (still running real `filterWhisperHallucination` and state transitions `idle -> downloading -> ready`) so unit & Playwright E2E tests exercise the exact real audio capture -> 16kHz resampler -> VAD chunker -> engine queue -> transcript pipeline deterministically!
   - Pre-fetches `/assets/ort/*` files when `prepareModel()` runs so browser Cache Storage / Service Worker has the WASM binary warm before going offline.

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `package.json`, `package-lock.json`, `.gitignore`
  - `scripts/copy-ort-wasm.mjs` (new)
  - `vite.config.ts` (optional `buildStart` hook to ensure `public/assets/ort` exists in dev/build)
  - `src/shared/types.ts`
  - `src/shared/meetingMinutesEngine.ts`
  - `src/client/features/meeting-notes/audioPcmChunker.ts` (new)
  - `src/client/features/meeting-notes/offlineNotesStore.ts` (new)
  - `src/client/features/meeting-notes/offlineWhisper.worker.ts` (new)
  - `src/client/features/meeting-notes/offlineWhisperEngine.ts` (new)
  - `src/client/features/meeting-notes/index.ts` (re-export new modules/types)
  - `e2e/vercelStatelessServer.ts` (ONLY adding `.wasm` and `.mjs` to `MIME_BY_EXT`)
  - `tests/shared/meetingMinutesEngine.test.ts`
  - `tests/client/meeting-notes/offlineAudioAndEngine.test.ts` (new)
- **Forbidden**:
  - Do NOT touch `vercel.json`, `api/*.ts`, `src/server/**`, `PlayerWorkspace.tsx`, `useVoiceChat.ts`, or `platformAudio.ts`.
  - NEVER add `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers (would break YouTube/SoundCloud iframes; use `wasm.numThreads = 1` instead!).
  - Clean `dist/`, `public/assets/ort/` (if generated), or ensure git status has zero untracked build artifacts and delete `dist/` + `test-results/` before `agrid ticket submit T-30`.

## Acceptance Criteria & Verification Commands
1. **Extended Transcript Sources & Backward Compatibility**:
   - `MeetingTranscriptSource` supports `'speech' | 'manual' | 'livestream' | 'file' | 'offline-mic'`; `applyMeetingEntryAdd` allows `'manual'` and `'file'` entries when `!isRecording`, gates `'speech' | 'livestream' | 'offline-mic'` on `isRecording === true` with `2500ms` dedupe, and preserves 100% of existing `T-27`/`T-28` minutes extraction & Markdown formatting tests.
   - Verify: `npx vitest run tests/shared/meetingMinutesEngine.test.ts tests/server/meetingNotesSync.test.ts` exits `0`.
2. **16kHz Audio Resampler, Streaming Speech VAD Chunker, WAV Decoder & Persistent Offline Store**:
   - `mixToMonoAndResampleTo16k`, `decodeWavArrayBufferTo16kMono`, `StreamingSpeechChunker`, `filterWhisperHallucination`, `offlineNotesStore` (IndexedDB + localStorage fallback), and `offlineWhisperEngine` FIFO queue + mock/worker protocol pass comprehensive unit tests (including verifying pure silence produces `0` chunks, synthetic speech bursts followed by `600ms` silence emit `16kHz` chunks, stereo `48kHz` WAV decodes accurately to `16kHz` mono, and offline notes persist across simulated reloads).
   - Verify: `npx vitest run tests/client/meeting-notes/` exits `0`.
3. **Production Build, Same-Origin ONNX WASM Asset Emission & Zero Regression Gate**:
   - `npm run typecheck && npm test` and `npm run build` succeed with `0` errors; `dist/client/assets/ort/` contains the ONNX Runtime `.wasm` binary while `api/*.ts` and `vercel.json` remain untouched and pass `verifyVercelDeployReadiness`; `dist/` and `test-results/` are deleted before `agrid ticket submit T-30`.
   - Verify: `npm run typecheck && npm test && npm run build` exits `0`.
