# T-46: Web Audio `AudioWorklet` Rust WASM Voice Pipeline in `useVoiceChat`, Live Mid-Call Toggle (`✨ Khử ồn & Cân bằng giọng`), Telemetry & Graceful Fallback

## Goal
Integrate T-45's `public/assets/voice-dsp.wasm` Rust DSP kernel into `NgheNhacChung`'s live WebRTC Voice Chat pipeline via a zero-GC **Web Audio `AudioWorkletProcessor`** (`public/assets/voice-dsp-worklet.js` + `src/client/features/comms/voiceDspPipeline.ts`), with live mid-call 1-click toggling (`✨ Khử ồn & Cân bằng giọng`) and telemetry feedback in both **`VoiceChatBar`** and the **Whiteboard Split-View Voice controls** — while preserving 100% of T-18 auto-recovery and T-26 iOS `AVAudioSession` 100% speaker volume recovery!

## Dependencies
- Requires **T-43** (M10 complete) and **T-45** (`public/assets/voice-dsp.wasm`) merged into `main`.

## Non-Goals (Handled in T-47)
- Playwright multi-browser E2E (`e2e/rust-wasm-voice-dsp.spec.ts`), Milestone M11 semver bump (`1.11.0`), Service Worker `nnc-shell-v16`, and `README.md` updates belong to **T-47**. Do NOT bump `package.json` `"version"` or `public/sw.js` `CACHE_NAME` in T-46 (adding `"build:wasm": "node scripts/build-voice-dsp-wasm.mjs"` to `package.json` `"scripts"` is allowed!).

## Constraints
- **Zero `COOP/COEP` Headers & Fail-Open Mic Safety**:
  - Never add `Cross-Origin-Embedder-Policy` or `Cross-Origin-Opener-Policy` headers anywhere.
  - **Fail-Open**: If `AudioWorklet` is unsupported (e.g. JSDOM unit tests or older WebViews) or `/assets/voice-dsp.wasm` fails to load, `createVoiceDspMicPipeline` MUST fall back cleanly to the raw `MediaStream` (`mode: 'passthrough-fallback'`) so Voice Chat ALWAYS connects and never breaks existing unit/E2E tests!
- **Preserve T-26 iOS Speaker Volume Recovery & T-13/T-16 Sleep Timer Shutdown**:
  - Per `.agentgrid/LESSONS.md` §5, when leaving Voice Chat (`leaveVoice`), the DSP `AudioContext` and `AudioWorkletNode` MUST be disconnected, its destination tracks stopped, and `dspAudioCtx.close()` awaited alongside `vadAudioCtx.close()` BEFORE `recoverPlatformAudioAfterVoiceExit('post-settle')` runs so iOS WebKit releases `VPIO` / `PlayAndRecord` cleanly and restores 100% music speaker volume!
- **Zero Mid-Call WebRTC Renegotiation on Toggle**:
  - When `AudioWorklet` pipeline is active, toggling `✨ Khử ồn & Cân bằng giọng` ON/OFF mid-call sends `{ type: 'set-enabled', enabled }` over `workletNode.port.postMessage(...)` (`dsp_set_enabled(1 | 0)` inside Rust WASM!) so toggling happens in `< 3 ms` with **zero track replacement, zero SDP renegotiation, and zero audio dropout**!
  - Also forward `rawMicTrack.enabled = !isMuted` on BOTH the raw microphone `MediaStreamTrack` and the processed destination `MediaStreamTrack` so hardware/OS mute indicators and WebRTC mute work identically!

---

## Detailed Technical Specification

### 1. Zero-GC `AudioWorkletProcessor` (`public/assets/voice-dsp-worklet.js`)
Create `public/assets/voice-dsp-worklet.js`:
- Registers `registerProcessor('nnc-voice-dsp', NncVoiceDspProcessor)`.
- In `constructor(options)`:
  - Reads `wasmBytes` (`ArrayBuffer` or `Uint8Array`), `enabled` (`boolean`, default `true`), `suppressionStrength` (`number`, default `0.85`), `targetRms` (`number`, default `0.125`) from `options?.processorOptions`.
  - Synchronously compiles & instantiates `const mod = new WebAssembly.Module(wasmBytes); const inst = new WebAssembly.Instance(mod, {});` (with `try/catch` fail-open guard so even corrupted bytes degrade safely to pass-through and post `{ type: 'status', mode: 'fallback' }`).
  - Calls `exports.dsp_init(sampleRate)`, `exports.dsp_set_params(suppressionStrength, targetRms)`, `exports.dsp_set_enabled(enabled ? 1 : 0)`.
  - Listens on `this.port.onmessage` for:
    - `{ type: 'set-enabled', enabled: boolean }` -> `exports.dsp_set_enabled(enabled ? 1 : 0)`
    - `{ type: 'set-params', suppressionStrength, targetRms }` -> `exports.dsp_set_params(...)`
    - `{ type: 'reset' }` -> `exports.dsp_reset()`
    - `{ type: 'dispose' }` -> marks `this.disposed = true` so `process()` returns `false` to release the AudioWorklet processor!
- In `process(inputs, outputs)`:
  - If `this.disposed`, return `false`.
  - Reads `input = inputs[0]` and `output = outputs[0]`. If no input channels or empty quantum, outputs silence and returns `true`.
  - Reuses cached `Float32Array` views over `exports.memory.buffer` (re-creating the view ONLY when `exports.memory.buffer !== this.cachedBuffer`, **zero allocation per 128-frame block!**).
  - Mixes/copies `input[0]` (or average of stereo mic channels if `input.length > 1`) into WASM `inView`, calls `exports.dsp_process_block(frameCount)`, and copies `outView` to every channel of `output`.
  - Every `38` blocks (~100ms at 48kHz), posts `{ type: 'telemetry', enabled, inputRms: exports.dsp_get_input_rms(), outputRms: exports.dsp_get_output_rms(), noiseFloorDb: exports.dsp_get_noise_floor_db(), gainDb: exports.dsp_get_gain_db(), reductionDb: exports.dsp_get_reduction_db() }`.

### 2. Main-Thread DSP Pipeline Controller (`src/client/features/comms/voiceDspPipeline.ts`)
Create `src/client/features/comms/voiceDspPipeline.ts`:
```ts
export interface VoiceDspTelemetry {
  mode: 'wasm-worklet' | 'passthrough-fallback';
  enabled: boolean;
  inputRms: number;
  outputRms: number;
  noiseFloorDb: number;
  gainDb: number;
  reductionDb: number;
}

export interface VoiceDspMicPipeline {
  readonly rawStream: MediaStream;
  readonly outboundStream: MediaStream;
  readonly mode: 'wasm-worklet' | 'passthrough-fallback';
  setEnabled: (enabled: boolean) => void;
  setMuted: (muted: boolean) => void;
  dispose: () => Promise<void>;
}
```
- `createVoiceDspMicPipeline(rawStream: MediaStream, options: { enabled: boolean; onTelemetry?: (t: VoiceDspTelemetry) => void; fetchFn?: typeof fetch; AudioContextCtor?: typeof AudioContext }): Promise<VoiceDspMicPipeline>`:
  - Checks if `AudioContext` + `audioWorklet?.addModule` are available (and not synthetic JSDOM unless an explicit test mock `AudioContextCtor` with `audioWorklet` is supplied!).
  - Fetches & caches `/assets/voice-dsp.wasm` (`ArrayBuffer`), loads `await ctx.audioWorklet.addModule('/assets/voice-dsp-worklet.js')`, resumes `ctx` if suspended, wires `MediaStreamAudioSourceNode(rawStream)` -> `AudioWorkletNode(ctx, 'nnc-voice-dsp', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { wasmBytes, enabled: options.enabled } })` -> `MediaStreamAudioDestinationNode(ctx)`.
  - If `rawStream`'s audio track fires `'ended'`, forwards `'ended'` / allows `useVoiceChat`'s existing mic-ended auto-recovery (`T-18`) to rebuild cleanly!
  - `setMuted(muted)` sets `track.enabled = !muted` on **both** `rawStream.getAudioTracks()` and `outboundStream.getAudioTracks()`.
  - `dispose()` posts `{ type: 'dispose' }` to `workletNode.port`, disconnects nodes, stops `destination.stream` tracks (note: let caller or `dispose({ stopRawTracks })` control raw tracks cleanly so `useVoiceChat` doesn't double-stop unexpectedly or stops cleanly on `leaveVoice`), and awaits `ctx.close()`.

### 3. Wire into `useVoiceChat.ts`, `VoiceChatBar.tsx`, `CommsPanel.tsx` & Whiteboard Voice Controls
1. **`useVoiceChat.ts`**:
   - Persist `voiceDspEnabled` in `localStorage` (`'nnc_voice_dsp_enabled'`, default `true`!).
   - Expose on `useVoiceChat()` return object:
     - `voiceDspEnabled: boolean`
     - `voiceDspMode: 'idle' | 'wasm-worklet' | 'passthrough-fallback'`
     - `voiceDspTelemetry: VoiceDspTelemetry | null`
     - `toggleVoiceDsp: () => void`
   - When acquiring microphone in `acquireMicrophoneStream` / `joinVoice` (and during `T-18` mid-call mic re-acquisition): wrap raw mic stream through `createVoiceDspMicPipeline`, send `pipeline.outboundStream` tracks to WebRTC `RTCPeerConnection` senders (and run local VAD analyser on `outboundStream` so noise-suppressed signal also makes local speaking ring / auto-ducking cleaner with fewer false fan triggers!).
   - On `leaveVoice` / unmount / Sleep Timer cleanup: await `dspPipeline.dispose()` alongside `vadAudioCtx.close()` before `recoverPlatformAudioAfterVoiceExit('post-settle')`!
2. **`VoiceChatBar.tsx`**:
   - Add **`✨ Khử ồn & Cân bằng giọng`** toggle switch/button (`data-testid="voice-dsp-toggle-btn"`, `aria-pressed={voiceDspEnabled}`, visible both before and during Voice Chat so users see the feature right in the Voice Chat card!).
   - When `inVoice === true`, show a compact status badge `data-testid="voice-dsp-status"`:
     - When `voiceDspEnabled && voiceDspMode === 'wasm-worklet'`: shows `Rust WASM` + live reduction/gain summary (e.g. `Rust WASM · Khử ồn & AGC đang bật` or live dB when active).
     - When `!voiceDspEnabled`: shows `Đã tắt khử ồn`.
3. **`CommsPanel.tsx` & `WhiteboardModal.tsx` (`collaboration.tsx`)**:
   - Extend optional `WhiteboardCommsBridge.voice` with `voiceDspEnabled?: boolean; onToggleVoiceDsp?: () => void;`.
   - When `voice.inVoice` inside the Whiteboard top bar, render a compact **`✨ Khử ồn`** toggle button (`data-testid="whiteboard-voice-dsp-toggle-btn"`, `aria-pressed={voice.voiceDspEnabled}`) right beside `whiteboard-voice-mute-btn`!
4. **`package.json` (`scripts` only) & `src/client/i18n/en.ts`**:
   - Add `"build:wasm": "node scripts/build-voice-dsp-wasm.mjs"` to `package.json` `"scripts"` (do NOT change `"version"` yet!).
   - Add complete English translations in `src/client/i18n/en.ts` for all new Vietnamese labels.

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `public/assets/voice-dsp-worklet.js` (new)
  - `src/client/features/comms/voiceDspPipeline.ts` (new)
  - `src/client/features/comms/useVoiceChat.ts`
  - `src/client/features/comms/VoiceChatBar.tsx`
  - `src/client/features/comms/CommsPanel.tsx`
  - `src/client/features/whiteboard/WhiteboardModal.tsx`
  - `src/client/features/whiteboard/collaboration.tsx`
  - `src/client/i18n/en.ts`
  - `package.json` (`"scripts"` `"build:wasm"` entry ONLY — keep `"version"` unchanged!)
  - `tests/client/comms/voiceDspAudioWorklet.test.tsx` (new)
- **Forbidden**:
  - Do NOT touch `rust/*`, `public/assets/voice-dsp.wasm`, `public/sw.js`, `src/server/*`, or `e2e/*`.

## Acceptance Criteria & Verification Commands
1. **`AudioWorklet` + Real WASM Processing, Mid-Call Toggle, Mute Sync & Fail-Open Fallback (`voiceDspAudioWorklet.test.tsx`)**:
   - `NncVoiceDspProcessor` (`public/assets/voice-dsp-worklet.js`) executes real `public/assets/voice-dsp.wasm` across `128`-sample blocks, emits `telemetry` messages, switches seamlessly to pass-through on `{ type: 'set-enabled', enabled: false }`, and fails open if WASM bytes are unavailable.
   - `VoiceChatBar` & Whiteboard Voice controls render `voice-dsp-toggle-btn` and `whiteboard-voice-dsp-toggle-btn`, persist `'nnc_voice_dsp_enabled'` in `localStorage`, toggle DSP mid-call without renegotiating `RTCPeerConnection`, and dispose `AudioContext` cleanly on `leaveVoice` preserving T-26 audio recovery.
   - Verify: `npx vitest run tests/client/comms/voiceDspAudioWorklet.test.tsx tests/client/comms/voiceLeaveVolumeRecovery.test.tsx tests/client/comms/` exits `0`.
2. **Bilingual `en.ts`, Typecheck, Full Test Suite & Build Gate**:
   - All new `t(...)` keys exist in `src/client/i18n/en.ts`, `npm run typecheck && npm test && npm run build` exits `0` across all test files, UTF-8 Vietnamese diacritics are intact, and temporary `dist/` & `test-results/` are removed before `agrid ticket submit T-46`.
