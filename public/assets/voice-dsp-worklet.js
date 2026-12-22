class NncVoiceDspProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { wasmBytes, enabled = true, suppressionStrength = 0.85, targetRms = 0.125 } =
      options?.processorOptions ?? {};
    this.enabled = enabled;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'dispose') this.disposed = true;
      if (!this.dsp || this.disposed) return;
      if (data.type === 'set-enabled') {
        this.enabled = data.enabled;
        this.dsp.dsp_set_enabled(this.enabled ? 1 : 0);
      } else if (data.type === 'set-params') {
        this.dsp.dsp_set_params(data.suppressionStrength, data.targetRms);
      } else if (data.type === 'reset') this.dsp.dsp_reset();
    };
    try {
      const mod = new WebAssembly.Module(wasmBytes);
      const dsp = new WebAssembly.Instance(mod, {}).exports;
      dsp.dsp_init(sampleRate);
      dsp.dsp_set_params(suppressionStrength, targetRms);
      dsp.dsp_set_enabled(enabled ? 1 : 0);
      this.dsp = dsp;
      this.refreshViews();
    } catch {
      this.fallback();
    }
  }

  fallback() {
    this.dsp = null;
    this.port.postMessage({ type: 'status', mode: 'fallback' });
  }

  refreshViews() {
    const buffer = this.dsp.memory.buffer;
    if (buffer === this.cachedBuffer) return;
    this.cachedBuffer = buffer;
    // Matches the Rust kernel's fixed input and output capacity.
    this.input = new Float32Array(buffer, this.dsp.dsp_get_input_ptr(), 1024);
    this.output = new Float32Array(buffer, this.dsp.dsp_get_output_ptr(), 1024);
  }

  process(inputs, outputs) {
    if (this.disposed) return false;
    const left = inputs[0]?.[0];
    const right = inputs[0]?.[1];
    const output = outputs[0];
    if (!output?.length) return true;
    const n = left?.length;
    if (!n) {
      for (let ch = 0; ch < output.length; ch++) output[ch].fill(0);
      return true;
    }
    const dsp = this.dsp;
    if (dsp && n <= 1024) {
      try {
        this.refreshViews();
        if (right) {
          for (let i = 0; i < n; i++) this.input[i] = (left[i] + right[i]) * 0.5;
        } else this.input.set(left);
        dsp.dsp_process_block(n);
        this.refreshViews();
        for (let ch = 0; ch < output.length; ch++) {
          for (let i = 0; i < n; i++) output[ch][i] = this.output[i];
        }
        if (++this.blocks === 38) {
          this.blocks = 0;
          this.port.postMessage({
            type: 'telemetry', enabled: this.enabled,
            inputRms: dsp.dsp_get_input_rms(), outputRms: dsp.dsp_get_output_rms(),
            noiseFloorDb: dsp.dsp_get_noise_floor_db(), gainDb: dsp.dsp_get_gain_db(),
            reductionDb: dsp.dsp_get_reduction_db(),
            speechProb: dsp.dsp_get_speech_prob?.(),
          });
        }
        return true;
      } catch {
        this.fallback();
      }
    }
    for (let ch = 0; ch < output.length; ch++) output[ch].set(left);
    return true;
  }
}

registerProcessor('nnc-voice-dsp', NncVoiceDspProcessor);
