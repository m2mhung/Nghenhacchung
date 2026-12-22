export interface VoiceDspTelemetry {
  mode: 'wasm-worklet' | 'passthrough-fallback';
  enabled: boolean;
  inputRms: number;
  outputRms: number;
  noiseFloorDb: number;
  gainDb: number;
  reductionDb: number;
  speechProb?: number;
}

export interface VoiceDspMicPipeline {
  readonly rawStream: MediaStream;
  readonly outboundStream: MediaStream;
  readonly mode: VoiceDspTelemetry['mode'];
  setEnabled(enabled: boolean): void;
  setMuted(muted: boolean): void;
  dispose(): Promise<void>;
}

let cachedBytes: ArrayBuffer | undefined;

export async function createVoiceDspMicPipeline(rawStream: MediaStream, options: {
  enabled: boolean;
  onTelemetry?: (t: VoiceDspTelemetry) => void;
  fetchFn?: typeof fetch;
  AudioContextCtor?: typeof AudioContext;
  signal?: AbortSignal;
}): Promise<VoiceDspMicPipeline> {
  let ctx: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let destination: MediaStreamAudioDestinationNode | undefined;
  let closing: Promise<void> | undefined;
  let mode: VoiceDspTelemetry['mode'] = 'passthrough-fallback';
  let enabled = options.enabled;

  function dispose() {
    if (closing) return closing;
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.postMessage({ type: 'dispose' });
      node.port.close?.();
    }
    source?.disconnect();
    node?.disconnect();
    destination?.disconnect();
    destination?.stream.getTracks().forEach(track => track.stop());
    closing = ctx?.close().catch(() => {}) ?? Promise.resolve();
    return closing;
  }

  const Ctor = options.AudioContextCtor ?? globalThis.AudioContext;
  if (Ctor && typeof AudioWorkletNode !== 'undefined' &&
      (options.AudioContextCtor || !/jsdom/i.test(globalThis.navigator?.userAgent ?? ''))) {
    const timeout = new AbortController();
    const abort = () => timeout.abort();
    options.signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, 5000);
    try {
      ctx = new Ctor();
      if (!ctx.audioWorklet?.addModule) throw new Error('AudioWorklet unavailable');
      const context = ctx;
      const load = async () => {
        let bytes = options.fetchFn ? undefined : cachedBytes;
        if (!bytes) {
          const response = await (options.fetchFn ?? fetch)('/assets/voice-dsp.wasm', { signal: timeout.signal });
          if (!response.ok) throw new Error('DSP unavailable');
          bytes = await response.arrayBuffer();
          if (!WebAssembly.validate(bytes)) throw new Error('Invalid DSP');
          if (!options.fetchFn) cachedBytes = bytes;
        }
        await context.audioWorklet.addModule('/assets/voice-dsp-worklet.js');
        if (context.state === 'suspended') await context.resume();
        return bytes;
      };
      const wasmBytes = await Promise.race([load(), new Promise<never>((_, reject) =>
        timeout.signal.addEventListener('abort', () => reject(new Error('DSP cancelled'))))]);
      source = ctx.createMediaStreamSource(rawStream);
      destination = ctx.createMediaStreamDestination();
      destination.channelCount = 1;
      node = new AudioWorkletNode(ctx, 'nnc-voice-dsp', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { wasmBytes, enabled },
      });
      mode = 'wasm-worklet';
      const bypass = () => {
        if (mode === 'passthrough-fallback') return;
        mode = 'passthrough-fallback';
        // Preserve the sender's track even if the processor permanently stops.
        source!.disconnect();
        node!.disconnect();
        source!.connect(destination!);
        options.onTelemetry?.({ mode, enabled, inputRms: 0, outputRms: 0,
          noiseFloorDb: 0, gainDb: 0, reductionDb: 0 });
      };
      node.onprocessorerror = bypass;
      node.port.onmessage = ({ data }) => {
        if (data.type === 'telemetry') options.onTelemetry?.({ ...data, mode });
        if (data.mode === 'fallback') bypass();
      };
      source.connect(node);
      node.connect(destination);
    } catch {
      mode = 'passthrough-fallback';
      await dispose();
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  const outboundStream = mode === 'wasm-worklet' && destination ? destination.stream : rawStream;
  return {
    rawStream, outboundStream, get mode() { return mode; },
    setEnabled(next) {
      if (enabled !== next && !closing) node?.port.postMessage({ type: 'set-enabled', enabled: next });
      enabled = next;
    },
    setMuted(muted) {
      for (const track of rawStream.getAudioTracks()) track.enabled = !muted;
      if (outboundStream !== rawStream) {
        for (const track of outboundStream.getAudioTracks()) track.enabled = !muted;
      }
    },
    dispose,
  };
}
