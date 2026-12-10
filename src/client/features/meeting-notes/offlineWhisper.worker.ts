import { filterWhisperHallucination } from './audioPcmChunker.js';
import type { OfflineWhisperReply, OfflineWhisperRequest } from './offlineWhisperEngine.js';

type Transcriber = import('@huggingface/transformers').AutomaticSpeechRecognitionPipeline;
const scope = globalThis as unknown as {
  postMessage: (message: OfflineWhisperReply) => void;
  onmessage: (event: MessageEvent<OfflineWhisperRequest>) => void;
};
let transcriber: Transcriber | undefined;
let loadedModelId: string | undefined;

async function handle(request: OfflineWhisperRequest) {
  const { requestId } = request;
  try {
    if (request.type === 'init') {
      // The controller sends the default model ID so this worker only imports its types.
      const modelId = request.modelId ?? 'onnx-community/whisper-tiny';
      if (!transcriber || loadedModelId !== modelId) {
        const { env, pipeline } = await import('@huggingface/transformers');
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        const wasm = env.backends.onnx?.wasm;
        if (wasm) {
          wasm.wasmPaths = '/assets/ort/';
          wasm.numThreads = 1;
        }
        const create = (dtype: 'q8' | 'fp32') => pipeline('automatic-speech-recognition', modelId, {
          device: 'wasm',
          dtype,
          progress_callback: (event) => {
            if (event.status === 'progress' && Number.isFinite(event.progress)) {
              scope.postMessage({
                type: 'progress', requestId,
                progress: Math.min(99, Math.max(0, event.progress)),
                statusText: event.file,
              });
            }
          },
        });
        if (transcriber) await transcriber.dispose();
        transcriber = undefined;
        // A missing quantized model can be retried with full precision.
        try {
          transcriber = await create('q8');
        } catch (error) {
          if (!(error instanceof Error) || !/could not locate|404|not found/i.test(error.message)) throw error;
          transcriber = await create('fp32');
        }
        loadedModelId = modelId;
      }
      scope.postMessage({ type: 'ready', requestId, modelId });
    } else {
      if (!transcriber) throw new Error('Offline Whisper model is not prepared.');
      const output = await transcriber(request.pcm16k, {
        language: request.lang === 'en-US' ? 'english' : 'vietnamese',
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      const text = Array.isArray(output) ? output.map((result) => result.text).join(' ') : output.text;
      scope.postMessage({ type: 'result', requestId, text: filterWhisperHallucination(text) });
    }
  } catch (error) {
    scope.postMessage({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error) });
  }
}

let tail = Promise.resolve();
scope.onmessage = ({ data }) => {
  tail = tail.then(() => handle(data));
};
