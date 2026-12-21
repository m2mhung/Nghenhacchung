# T-45: Rust `#[no_std]` Real-Time Voice DSP Kernel (`rust/voice-dsp`) Compiled to Single-Threaded WebAssembly (`public/assets/voice-dsp.wasm`) & Acoustic Verification Suite

## Goal
Build a genuine, zero-dependency, single-threaded **Rust → WebAssembly (`wasm32-unknown-unknown`)** real-time vocal DSP engine (`rust/voice-dsp`) for **WebRTC Microphone Noise Suppression & Automatic Voice Leveling (`AGC`)**:
1. Pure `#[no_std]` Rust crate at `rust/voice-dsp/` (`Cargo.toml`, `src/lib.rs`, `.gitignore`) with **zero dynamic heap/GC allocations per audio block**, **zero `wasm-bindgen` / `TextDecoder` glue** (so it instantiates directly inside `AudioWorkletGlobalScope`), and **zero `SharedArrayBuffer` / `COOP-COEP` headers** (preserving 100% YouTube & SoundCloud `<iframe>` compatibility!).
2. Reproducible build script `scripts/build-voice-dsp-wasm.mjs` that locates `cargo` automatically (system `PATH` or project-local portable toolchain `<mainRepoRoot>/.agentgrid/runtime/rust/cargo/bin/cargo`, resolved across git worktrees via `git rev-parse --git-common-dir`), compiles `wasm32-unknown-unknown --release`, writes `public/assets/voice-dsp.wasm`, and verifies all exported C-ABI symbols.
3. Comprehensive Vitest acoustic & numerical verification suite `tests/shared/voiceDspWasm.test.ts` testing the real compiled `public/assets/voice-dsp.wasm` binary via Node `WebAssembly.instantiate`!

## Non-Goals (Handled in T-46 & T-47)
- Do NOT touch `package.json`, `public/sw.js`, `src/client/*`, `src/server/*`, or `e2e/*` in T-45 (`T-43` is running concurrently on those files; keeping T-45 strictly to brand-new files guarantees zero merge conflicts!).

## Constraints
- **Single-Threaded `wasm32-unknown-unknown` Only**: Never enable WASM threads/`atomics`/`shared-memory`. The compiled `public/assets/voice-dsp.wasm` must use standard non-shared `WebAssembly.Memory` and weigh `< 64 KB`.
- **Zero Per-Block Allocation**: Pre-allocate fixed static buffers (`1024` `f32` samples for input and output) in Rust static memory so 128-frame `AudioWorklet` render quanta execute in microseconds with zero allocations.
- **Clean Worktree**: Do NOT commit `rust/voice-dsp/target/` (ignore `/target` in `rust/voice-dsp/.gitignore` and/or clean target artifacts if needed, while keeping `public/assets/voice-dsp.wasm` tracked in git so Vercel builds without needing `rustc` on Vercel's cloud container!).

---

## Detailed Technical Specification

### 1. Rust DSP Crate (`rust/voice-dsp/Cargo.toml` & `rust/voice-dsp/src/lib.rs`)
Configure `rust/voice-dsp/Cargo.toml`:
```toml
[package]
name = "nnc-voice-dsp"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[profile.release]
opt-level = 3
lto = true
codegen-units = 1
panic = "abort"
strip = "symbols"
```
*(Note: If `strip = "symbols"` strips exported `#[no_mangle] pub extern "C"` functions on a particular `rust-lld` version, use `strip = "debuginfo"` and verify via `WebAssembly.Module.exports` in `scripts/build-voice-dsp-wasm.mjs` that all C-ABI exports remain intact!)*

Implement `rust/voice-dsp/src/lib.rs` (`#![no_std]` with `#[panic_handler]`):
1. **DSP Processing Chain (sample-rate adaptive for `16000.0 ..= 96000.0 Hz`, default `48000.0 Hz`)**:
   - **Stage 1 — 2nd-Order Butterworth High-Pass Filter (`fc = 85 Hz`)**:
     - Computes exact biquad coefficients for the given `sample_rate` on `dsp_init(sample_rate)`.
     - Removes DC offset, `50/60 Hz` mains hum, fan rumble, and desk bumps (`>= 18 dB` attenuation at `50 Hz`, `< 0.6 dB` attenuation at `300 Hz – 3400 Hz`).
   - **Stage 2 — Speech-Aware Adaptive Noise Floor Estimator & Smooth Wiener-Gate Noise Suppressor**:
     - Uses a band-split / speech-band energy detector (`~250 Hz – 3800 Hz` biquad/one-pole bandpass energy vs broadband energy) + continuous minimum-statistics / asymmetric noise floor tracker:
       - Tracks stationary background noise RMS (`noise_floor`) smoothly during non-speech and tracks downward quickly if the room gets quieter, while freezing/creeping very slowly during active speech bursts so sustained vowels never raise the noise floor!
       - Computes SNR (`speech_env / (noise_floor + 1e-6)`) and smooth Wiener-style suppression gain `g_nr` in `[floor_gain, 1.0]` (default `floor_gain ≈ 0.14` i.e. `~ -17 dB` max noise reduction, scaled by `suppression_strength` in `0.0..=1.0`).
       - Uses fast attack (`~3 ms`) so initial consonants are crisp, **`~140 ms` hangover hold** after speech drops, and smooth release (`~85 ms`) to eliminate "musical noise" or choppy gating!
   - **Stage 3 — Gentle Vocal Presence Enhancer (`~2.4 kHz` high-mid clarity boost `~ +1.8 dB` weighted by speech activity)**:
     - Improves speech intelligibility in online meetings without boosting high-frequency hiss during silence.
   - **Stage 4 — Voice-Activity-Gated Automatic Gain Control (`AGC` — Cân bằng tiếng nói)**:
     - Target active speech RMS: `target_rms` (default `0.125` ≈ `-18.0 dBFS`, configurable via `dsp_set_params`).
     - **Strict Speech Gate**: Only updates/increases makeup gain when post-NR speech envelope is clearly above the adaptive noise threshold (`SNR >= ~2.5x` and `env > 0.004`), smoothly returning/holding gain during pauses so background room silence is **NEVER amplified**!
     - Gain range clamped to `[-10.0 dB, +14.0 dB]` (`0.316x .. 5.01x`) with smooth asymmetric envelope smoothing (faster compression `~25 ms` when someone shouts, gentle makeup boost `~180 ms` when someone speaks softly).
   - **Stage 5 — Soft-Knee Brickwall Limiter (`-1.0 dBFS` ceiling, `0.891` linear)**:
     - Smooth saturating soft-knee above `0.72` clamping strictly to `[-0.891, +0.891]` and sanitizing any non-finite value to `0.0` (`0` `NaN`/`Infinity`, `0` digital clipping).

2. **Required Exported C-ABI Functions (`#[no_mangle] pub extern "C"`)**:
   - `dsp_init(sample_rate: f32)`
   - `dsp_reset()`
   - `dsp_set_enabled(enabled: u32)` — when `0`, bypasses DSP (`output[i] = sanitized input[i]`) while still computing `input_rms` and `output_rms` (`gain_db = 0.0`, `reduction_db = 0.0`) so toggling off mid-call is click-free and instant!
   - `dsp_set_params(suppression_strength: f32, target_rms: f32)`
   - `dsp_get_input_ptr() -> *mut f32` (pointer to static `[f32; 1024]` input buffer)
   - `dsp_get_output_ptr() -> *const f32` (pointer to static `[f32; 1024]` output buffer)
   - `dsp_process_block(frame_count: usize) -> usize` (clamps `frame_count` to `0..=1024`, processes `frame_count` samples from input buffer into output buffer, updates telemetry, returns processed `frame_count`)
   - `dsp_get_input_rms() -> f32`
   - `dsp_get_output_rms() -> f32`
   - `dsp_get_noise_floor_db() -> f32`
   - `dsp_get_gain_db() -> f32`
   - `dsp_get_reduction_db() -> f32` (returns positive dB of attenuation applied by noise suppression, e.g. `12.4` when suppressing noise by 12.4 dB, `0.0` when none)

### 2. Build Script (`scripts/build-voice-dsp-wasm.mjs`)
Create `scripts/build-voice-dsp-wasm.mjs`:
- Resolves `cargo` executable:
  1. Checks `process.env.CARGO` if set.
  2. Resolves main repository root via `git rev-parse --git-common-dir` (falling back to project root) and checks `<mainRepoRoot>/.agentgrid/runtime/rust/cargo/bin/cargo(.exe)` (setting `CARGO_HOME` and `RUSTUP_HOME` to `<mainRepoRoot>/.agentgrid/runtime/rust/{cargo,rustup}` when using the portable toolchain!).
  3. Falls back to `cargo` on system `PATH`.
- Runs `cargo build --manifest-path rust/voice-dsp/Cargo.toml --target wasm32-unknown-unknown --release`.
- Copies `rust/voice-dsp/target/wasm32-unknown-unknown/release/nnc_voice_dsp.wasm` to `public/assets/voice-dsp.wasm`.
- Validates the generated `public/assets/voice-dsp.wasm` in Node:
  - Asserts valid WASM magic header `\0asm`, size `< 65536` bytes, **non-shared** `WebAssembly.Memory` (no `SharedArrayBuffer` requirement!), and instantiates it with `{}` imports (`0` host imports needed!) verifying all 12 required C-ABI exports exist and execute a 128-frame smoke block cleanly!

### 3. Vitest Acoustic & Numerical Verification (`tests/shared/voiceDspWasm.test.ts`)
Create `tests/shared/voiceDspWasm.test.ts` testing `public/assets/voice-dsp.wasm` directly in Vitest (`48000 Hz`, feeding realistic `128`-sample `AudioWorklet` blocks):
1. **Binary & Memory Contract**:
   - `public/assets/voice-dsp.wasm` exists, `< 64 KB`, instantiates with `{}` empty imports (zero JS glue needed!), and uses non-shared linear memory.
2. **Low-Frequency Rumble & Mains Hum Rejection (`50 Hz`) vs Speech Passband (`440 Hz` / `1000 Hz`)**:
   - `50 Hz` hum is attenuated by `>= 15 dB` after filter settle, while `1000 Hz` speech-band tone passes cleanly without distortion.
3. **Adaptive Stationary Fan/Hiss Noise Suppression (`>= 10 dB` SNR Floor Attenuation)**:
   - Feed 1.5 seconds of deterministic pseudo-random broadband stationary noise (`RMS ≈ 0.025`, `-32 dBFS`): verify output RMS settles at least `10 dB` lower (`outputRms <= inputRms * 0.316`) and `dsp_get_reduction_db() >= 8.0`.
4. **Voice-Activity-Gated AGC Leveling & Brickwall Limiter Safety**:
   - Feed quiet speech-like harmonic signal (`220 Hz + 660 Hz + 1200 Hz` modulated syllables at `RMS ≈ 0.025` over a `0.002` noise floor): verify AGC boosts active speech RMS significantly toward `-18 dBFS` (`dsp_get_gain_db() > 4.0`) while keeping subsequent pure silence/noise floor unboosted!
   - Feed hot `+6 dBFS` (`amplitude = 2.0`) signal plus `NaN` / `Infinity` edge samples: verify every single output sample satisfies `Number.isFinite(y) && Math.abs(y) <= 0.90`!
5. **Bit-Exact Instant Bypass (`dsp_set_enabled(0)`)**:
   - When disabled (`0`), output samples match finite clamped/pass-through input samples with `dsp_get_gain_db() === 0` and `dsp_get_reduction_db() === 0`, and re-enabling (`1`) resumes suppression smoothly without spikes.

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `rust/voice-dsp/.gitignore` (new, ignoring `/target`)
  - `rust/voice-dsp/Cargo.toml` (new)
  - `rust/voice-dsp/Cargo.lock` (new)
  - `rust/voice-dsp/src/lib.rs` (new)
  - `scripts/build-voice-dsp-wasm.mjs` (new)
  - `public/assets/voice-dsp.wasm` (new, compiled from `rust/voice-dsp/src/lib.rs`)
  - `tests/shared/voiceDspWasm.test.ts` (new)
- **Forbidden**:
  - Do NOT touch `package.json`, `public/sw.js`, `README.md`, `src/client/*`, `src/server/*`, or `e2e/*` in T-45.

## Acceptance Criteria & Verification Commands
1. **Reproducible Rust → WASM Compilation (`build-voice-dsp-wasm.mjs`)**:
   - `node scripts/build-voice-dsp-wasm.mjs` exits `0`, compiling `rust/voice-dsp/src/lib.rs` to `public/assets/voice-dsp.wasm` (`< 64 KB`, `0` host imports, non-shared `WebAssembly.Memory`), and re-running produces an identical/valid binary with clean `git status` (`rust/voice-dsp/target/` ignored).
2. **WASM Acoustic & Numerical Verification (`voiceDspWasm.test.ts`)**:
   - `npx vitest run tests/shared/voiceDspWasm.test.ts` exits `0`, verifying `50 Hz` rumble rejection (`>= 15 dB`), stationary noise suppression (`>= 10 dB`), speech-gated AGC leveling without silence pumping, `-1.0 dBFS` brickwall limiting + `NaN`/`Inf` immunity, and instant bypass mode across `128`-sample blocks.
3. **Full Project Typecheck & Test Regression Gate**:
   - `npm run typecheck && npm test` exits `0` across all test files.
