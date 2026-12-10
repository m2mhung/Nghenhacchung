export const TARGET_WHISPER_SAMPLE_RATE = 16000;
const RATE = TARGET_WHISPER_SAMPLE_RATE;
const SILENT_RMS = 0.0015;

export function mixToMonoAndResampleTo16k(channels: Float32Array[], sourceSampleRate: number): Float32Array {
  if (!channels.length || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) return new Float32Array();
  const length = Math.min(...channels.map((channel) => channel.length));
  if (!length) return new Float32Array();
  const mono = new Float32Array(length);
  for (const channel of channels) {
    for (let i = 0; i < length; i++) mono[i] += channel[i] / channels.length;
  }
  if (sourceSampleRate === RATE) return mono;

  const ratio = sourceSampleRate / RATE;
  const result = new Float32Array(Math.round(length / ratio));
  for (let i = 0; i < result.length; i++) {
    const start = i * ratio;
    const left = Math.floor(start);
    if (ratio < 1) {
      const fraction = start - left;
      result[i] = mono[left] * (1 - fraction) + mono[Math.min(left + 1, length - 1)] * fraction;
    } else {
      const end = Math.min(length, start + ratio);
      let sum = 0;
      for (let j = left; j < end; j++) {
        sum += mono[j] * (Math.min(end, j + 1) - Math.max(start, j));
      }
      result[i] = sum / (end - start);
    }
  }
  return result;
}

export function computeRmsEnergy(samples: Float32Array): number {
  let squares = 0;
  for (const sample of samples) squares += sample * sample;
  return samples.length ? Math.min(1, Math.sqrt(squares / samples.length)) : 0;
}

function tag(view: DataView, offset: number): string {
  return String.fromCharCode(...new Uint8Array(view.buffer, offset, 4));
}

function isWave(buffer: ArrayBuffer): boolean {
  const view = new DataView(buffer);
  return view.byteLength >= 12 && tag(view, 0) === 'RIFF' && tag(view, 8) === 'WAVE';
}

export function decodeWavArrayBufferTo16kMono(buffer: ArrayBuffer): { pcm16k: Float32Array; durationSec: number } {
  if (!isWave(buffer)) throw new Error('Expected a RIFF/WAVE audio file.');
  const view = new DataView(buffer);
  const end = view.getUint32(4, true) + 8;
  if (end > view.byteLength) throw new Error('Truncated WAV file.');
  let formatOffset = 0;
  let dataOffset = 0;
  let dataSize = 0;
  for (let cursor = 12; cursor + 8 <= end;) {
    const size = view.getUint32(cursor + 4, true);
    const offset = cursor + 8;
    if (offset + size > end) throw new Error('Truncated WAV chunk.');
    const name = tag(view, cursor);
    if (name === 'fmt ' && size >= 16) formatOffset ||= offset;
    if (name === 'data' && !dataOffset) {
      dataOffset = offset;
      dataSize = size;
    }
    cursor = offset + size + (size % 2);
  }
  if (!formatOffset || !dataOffset) throw new Error('WAV file is missing its format or audio data.');
  const format = view.getUint16(formatOffset, true);
  const channelCount = view.getUint16(formatOffset + 2, true);
  const rate = view.getUint32(formatOffset + 4, true);
  const blockAlign = view.getUint16(formatOffset + 12, true);
  const bits = view.getUint16(formatOffset + 14, true);
  if (!(format === 1 && (bits === 8 || bits === 16)) && !(format === 3 && bits === 32)) {
    throw new Error('Unsupported WAV encoding. Expected 8-bit or 16-bit PCM or 32-bit IEEE float.');
  }
  const stride = bits / 8;
  if (!channelCount || !rate || blockAlign !== channelCount * stride || dataSize % blockAlign !== 0) {
    throw new Error('Invalid WAV channel or sample layout.');
  }
  const frames = dataSize / blockAlign;
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const offset = dataOffset + frame * blockAlign + channel * stride;
      const sample = bits === 8 ? (view.getUint8(offset) - 128) / 128
        : bits === 16 ? view.getInt16(offset, true) / 32768 : view.getFloat32(offset, true);
      channels[channel][frame] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    }
  }
  return { pcm16k: mixToMonoAndResampleTo16k(channels, rate), durationSec: frames / rate };
}

export function encodeMono16kToWavBlob(pcm16k: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + pcm16k.length * 2);
  const header = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const encoder = new TextEncoder();
  header.set(encoder.encode('RIFF'), 0);
  view.setUint32(4, buffer.byteLength - 8, true);
  header.set(encoder.encode('WAVEfmt '), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  header.set(encoder.encode('data'), 36);
  view.setUint32(40, pcm16k.length * 2, true);
  for (let i = 0; i < pcm16k.length; i++) {
    const sample = Math.max(-1, Math.min(1, pcm16k[i]));
    view.setInt16(44 + 2 * i, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

interface FileChunkOptions {
  chunkSec?: number;
  overlapSec?: number;
  minRms?: number;
  onProgress?: (progress: { chunkIndex: number; totalChunks: number }) => void;
}

function sampleCount(value: number, label: string, scale: number, allowZero = false): number {
  const count = Math.round(value * scale);
  if (!Number.isSafeInteger(count) || value < 0 || (!allowZero && count < 1)) {
    throw new RangeError(`Invalid ${label}.`);
  }
  return count;
}

export function splitPcm16kIntoChunks(pcm16k: Float32Array, options: FileChunkOptions = {}) {
  const width = sampleCount(options.chunkSec ?? 10, 'chunk duration', RATE);
  const overlap = sampleCount(options.overlapSec ?? Math.min(0.25, width / RATE / 4), 'chunk overlap', RATE, true);
  if (overlap >= width) throw new RangeError('Chunk overlap must be shorter than the chunk.');
  const step = width - overlap;
  const totalChunks = pcm16k.length ? 1 + Math.ceil(Math.max(0, pcm16k.length - width) / step) : 0;
  const chunks = [];
  for (let index = 0; index < totalChunks; index++) {
    const start = index * step;
    const end = Math.min(start + width, pcm16k.length);
    const rms = computeRmsEnergy(pcm16k.subarray(start, end));
    if (rms > 0 && rms >= (options.minRms ?? SILENT_RMS)) {
      chunks.push({ pcm16k: pcm16k.slice(start, end), startSec: start / RATE, endSec: end / RATE, rms });
    }
    options.onProgress?.({ chunkIndex: index + 1, totalChunks });
  }
  return chunks;
}

export interface StreamingSpeechChunkerOptions {
  minSpeechRms?: number;
  silenceHoldMs?: number;
  minChunkDurationMs?: number;
  maxChunkDurationMs?: number;
  overlapMs?: number;
}

export class StreamingSpeechChunker {
  private readonly threshold: number;
  private readonly silenceHold: number;
  private readonly minimum: number;
  private readonly overlap: number;
  private readonly buffer: Float32Array;
  private readonly frame = new Float32Array(RATE / 100);
  private pending = 0;
  private used = 0;
  private speech = 0;
  private silence = 0;

  constructor(options: StreamingSpeechChunkerOptions = {}) {
    this.threshold = options.minSpeechRms ?? 0.006;
    this.silenceHold = sampleCount(options.silenceHoldMs ?? 550, 'silence hold', RATE / 1000);
    this.minimum = sampleCount(options.minChunkDurationMs ?? 900, 'minimum chunk duration', RATE / 1000);
    this.overlap = sampleCount(options.overlapMs ?? 280, 'overlap', RATE / 1000, true);
    const maximum = sampleCount(options.maxChunkDurationMs ?? 8500, 'maximum chunk duration', RATE / 1000);
    if (this.overlap >= maximum) throw new RangeError('Overlap must be shorter than the maximum chunk duration.');
    this.buffer = new Float32Array(maximum);
  }

  pushSamples16k(samples: Float32Array): Float32Array[] {
    const chunks: Float32Array[] = [];
    for (let offset = 0; offset < samples.length;) {
      const size = Math.min(samples.length - offset, this.frame.length - this.pending);
      this.frame.set(samples.subarray(offset, offset + size), this.pending);
      this.pending += size;
      offset += size;
      if (this.pending === this.frame.length) {
        this.consume(this.frame, chunks);
        this.pending = 0;
      }
    }
    return chunks;
  }

  private consume(frame: Float32Array, chunks: Float32Array[]) {
    const rms = computeRmsEnergy(frame);
    const voiced = rms > 0 && rms >= this.threshold;
    if (!voiced && !this.used) return;
    for (let offset = 0; offset < frame.length;) {
      const size = Math.min(frame.length - offset, this.buffer.length - this.used);
      this.buffer.set(frame.subarray(offset, offset + size), this.used);
      this.used += size;
      offset += size;
      if (voiced) {
        this.speech += size;
        this.silence = 0;
      } else {
        this.silence += size;
      }
      if (this.silence >= this.silenceHold) {
        if (this.speech >= this.minimum) chunks.push(this.buffer.slice(0, this.used - this.silence));
        this.used = this.speech = this.silence = 0;
        return;
      }
      if (this.used === this.buffer.length) {
        if (this.speech) {
          chunks.push(this.buffer.slice(0, this.used));
          this.buffer.copyWithin(0, this.used - this.overlap, this.used);
          this.used = this.overlap;
        } else {
          this.used = 0;
        }
        this.speech = 0;
        this.silence = Math.min(this.silence, this.used);
      }
    }
  }

  flush(): Float32Array | null {
    const chunks: Float32Array[] = [];
    if (this.pending) this.consume(this.frame.subarray(0, this.pending), chunks);
    const chunk = chunks[0] ?? (this.speech >= RATE * 0.32
      ? this.buffer.slice(0, this.used - this.silence)
      : null);
    this.pending = this.used = this.speech = this.silence = 0;
    return chunk;
  }
}

export function filterWhisperHallucination(rawText: string, chunkRms?: number): string {
  if (chunkRms !== undefined && chunkRms < SILENT_RMS) return '';
  const text = rawText
    .replace(/\[(?:blank_audio|inaudible|âm nhạc)\]|\((?:nhạc|music)\)/giu, ' ')
    .replace(/subtitles by amara\.org|hãy subscribe cho kênh ghiền mì gõ\s+để không bỏ lỡ những video hấp dẫn/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (!tokens.length || (tokens.length >= 5 && tokens.every((token) => token === tokens[0]))) return '';
  return text;
}

export function startMediaStreamPcm16kCapture(stream: MediaStream, options: {
  onChunk: (chunk: { pcm16k: Float32Array; rms: number }) => void;
  onAudioLevel?: (rms: number) => void;
  chunkerOptions?: StreamingSpeechChunkerOptions;
}): { stop: () => Promise<void> } {
  if (!stream.getAudioTracks().length) throw new Error('The media stream contains no audio tracks.');
  const chunker = new StreamingSpeechChunker(options.chunkerOptions);
  const context = new AudioContext();
  try {
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const mute = context.createGain();
    const emit = (pcm16k: Float32Array) => options.onChunk({ pcm16k, rms: computeRmsEnergy(pcm16k) });
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    // Keep a fractional source-sample carry so repeated blocks do not drift.
    let carry = new Float32Array();
    let inputSamples = 0;
    let outputSamples = 0;
    processor.onaudioprocess = ({ inputBuffer }) => {
      const input = inputBuffer.getChannelData(0);
      const samples = new Float32Array(carry.length + input.length);
      samples.set(carry);
      samples.set(input, carry.length);
      const rate = inputBuffer.sampleRate;
      const ratio = rate / RATE;
      const base = inputSamples - carry.length;
      inputSamples += input.length;
      const end = Math.floor(inputSamples / ratio);
      const pcm16k = new Float32Array(end - outputSamples);
      for (let i = 0; i < pcm16k.length; i++) {
        const start = (outputSamples + i) * ratio - base;
        const finish = start + ratio;
        for (let j = Math.max(0, Math.floor(start)); j < Math.min(samples.length, Math.ceil(finish)); j++) {
          pcm16k[i] += samples[j] * (Math.min(finish, j + 1) - Math.max(start, j)) / ratio;
        }
      }
      outputSamples = end;
      carry = samples.slice(Math.floor(end * ratio) - base);
      options.onAudioLevel?.(computeRmsEnergy(pcm16k));
      for (const chunk of chunker.pushSamples16k(pcm16k)) emit(chunk);
    };
    void context.resume().catch(() => {});
    let stopping: Promise<void> | undefined;
    return { stop: () => stopping ??= Promise.resolve().then(async () => {
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      mute.disconnect();
      try {
        const final = chunker.flush();
        if (final) emit(final);
      } finally {
        await context.close();
      }
    }) };
  } catch (error) {
    void context.close().catch(() => {});
    throw error;
  }
}

export async function decodeMediaFileToPcm16kChunks(fileOrBlob: Blob, options?: FileChunkOptions) {
  const buffer = await fileOrBlob.arrayBuffer();
  if (isWave(buffer)) {
    try {
      const { pcm16k, durationSec } = decodeWavArrayBufferTo16kMono(buffer);
      return { durationSec, chunks: splitPcm16kIntoChunks(pcm16k, options) };
    } catch (error) {
      if (typeof AudioContext === 'undefined' || error instanceof RangeError) throw error;
    }
  }
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(buffer);
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
    const pcm16k = mixToMonoAndResampleTo16k(channels, audio.sampleRate);
    return { durationSec: audio.duration, chunks: splitPcm16kIntoChunks(pcm16k, options) };
  } finally {
    await context.close();
  }
}
