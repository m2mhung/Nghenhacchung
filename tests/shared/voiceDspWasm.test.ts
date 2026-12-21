import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const bytes = new Uint8Array(readFileSync('public/assets/voice-dsp.wasm'));
const frames = 128;
const sine = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t);

function noise() {
  let seed = 453;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.sqrt(12) * (seed / 2 ** 32 - 0.5);
  };
}

async function microphone(rate = 48000) {
  const { module, instance } = await WebAssembly.instantiate(bytes, {});
  const dsp = instance.exports as { memory: WebAssembly.Memory } &
    Record<`dsp_${string}`, (...args: number[]) => number>;
  dsp.dsp_init(rate);
  const buffer = dsp.memory.buffer;
  const input = new Float32Array(buffer, dsp.dsp_get_input_ptr(), frames);
  const output = new Float32Array(buffer, dsp.dsp_get_output_ptr(), frames);

  // Measure the final third independently of the module's own meters.
  function play(seconds: number, signal: (t: number, i: number) => number) {
    const blocks = Math.ceil(rate * seconds / frames);
    let a = 0, b = 0, count = 0, peak = 0, sin = 0, cos = 0;
    for (let block = 0; block < blocks; block++) {
      for (let j = 0; j < frames; j++) {
        const i = block * frames + j;
        input[j] = signal(i / rate, i);
      }
      if (dsp.dsp_process_block(frames) !== frames) throw Error('short block');
      for (let j = 0; j < frames; j++) {
        const y = output[j];
        peak = Math.max(peak, Math.abs(y));
        if (block < Math.floor(2 * blocks / 3)) continue;
        a += input[j] ** 2;
        b += y ** 2;
        const phase = 2 * Math.PI * 1000 * (block * frames + j) / rate;
        sin += y * Math.sin(phase);
        cos += y * Math.cos(phase);
        count++;
      }
    }
    return { peak, rms: Math.sqrt(b / count), ratio: Math.sqrt(b / a),
      fundamental: 2 * (sin ** 2 + cos ** 2) / (count * b) };
  }
  return { module, dsp, input, output, play };
}

it('uses fixed private buffers and bounds frame counts', async () => {
  const { module, dsp, input, output } = await microphone();
  expect(bytes.length).toBeLessThan(65536);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  expect(input.buffer).toBeInstanceOf(ArrayBuffer);
  expect(Math.abs(input.byteOffset - output.byteOffset)).toBeGreaterThanOrEqual(4096);
  expect(dsp.dsp_process_block(0)).toBe(0);
  expect(dsp.dsp_process_block(2048)).toBe(1024);
  expect(dsp.memory.buffer).toBe(input.buffer);
});

it.each([16000, 48000, 96000])('rejects hum and preserves a clean 1 kHz tone at %i Hz', async rate => {
  const { dsp, play } = await microphone(rate);
  expect(play(1, t => 0.177 * sine(50, t)).ratio).toBeLessThan(10 ** (-18 / 20));
  dsp.dsp_reset();
  const tone = play(1.5, t => 0.177 * sine(1000, t));
  expect(Math.abs(20 * Math.log10(tone.ratio))).toBeLessThan(0.6);
  expect(tone.fundamental).toBeGreaterThan(0.995);
});

it('learns stationary hiss, tracks quieter rooms and honors zero suppression', async () => {
  const { dsp, play } = await microphone();
  const random = noise();
  expect(play(1.5, () => 0.025 * random()).ratio).toBeLessThanOrEqual(0.316);
  expect(dsp.dsp_get_reduction_db()).toBeGreaterThanOrEqual(8);
  expect(dsp.dsp_get_noise_floor_db()).toBeCloseTo(-32, 0);
  dsp.dsp_set_params(0, 0.125);
  expect(play(1, () => 0.002 * random()).ratio).toBeCloseTo(1, 1);
  expect(dsp.dsp_get_noise_floor_db()).toBeLessThan(-50);
});

it('levels quiet syllables without raising room noise during pauses', async () => {
  const { dsp, play } = await microphone();
  const random = noise();
  const room = () => 0.002 * random();
  play(0.5, room);
  const voice = play(2, t => room() + (0.028 + 0.009 * sine(4, t)) *
    (sine(220, t) + 0.6 * sine(660, t) + 0.4 * sine(1200, t)));
  expect(voice.rms).toBeGreaterThan(0.075);
  expect(voice.rms).toBeLessThan(0.16);
  expect(dsp.dsp_get_gain_db()).toBeGreaterThan(4);
  expect(dsp.dsp_get_noise_floor_db()).toBeLessThan(-48);
  expect(play(0.2, room).ratio).toBeLessThanOrEqual(1);
  expect(play(1, room).ratio).toBeLessThan(0.316);
  expect(play(1, () => 0).rms).toBeLessThan(1e-6);
});

it('limits hot audio and recovers from nonfinite samples', async () => {
  const { play, dsp } = await microphone();
  const bad = [NaN, Infinity, -Infinity, 3e38];
  const hot = play(1, (t, i) => bad[i % 997] ?? 2 * sine(440, t));
  expect(hot.peak).toBeGreaterThan(0.72);
  expect(hot.peak).toBeLessThanOrEqual(Math.fround(0.891));
  expect(Number.isFinite(dsp.dsp_get_output_rms())).toBe(true);
  expect(play(1, t => 0.2 * sine(440, t)).rms).toBeGreaterThan(0.1);
});

it('bypasses immediately, sanitizes invalid samples and resumes suppression', async () => {
  const { dsp, input, output, play } = await microphone();
  play(1, t => 0.03 * sine(440, t));
  dsp.dsp_set_enabled(0);
  input.set([NaN, Infinity, -Infinity, -0, 1.2, -1.2]);
  dsp.dsp_process_block(frames);
  expect(output).toEqual(input.map(x => Number.isFinite(x) ? x : 0));
  expect(dsp.dsp_get_input_rms()).toBeGreaterThan(0);
  expect(dsp.dsp_get_output_rms()).toBe(dsp.dsp_get_input_rms());
  expect(dsp.dsp_get_gain_db()).toBe(0);
  expect(dsp.dsp_get_reduction_db()).toBe(0);
  dsp.dsp_set_enabled(1);
  const random = noise();
  const resumed = play(1, () => 0.025 * random());
  expect(resumed.peak).toBeLessThan(0.09);
  expect(resumed.ratio).toBeLessThan(0.316);
});
