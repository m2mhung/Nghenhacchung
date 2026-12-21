import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as dsp from '../../../src/client/features/comms/voiceDspPipeline.js';
import { useVoiceChat } from '../../../src/client/features/comms/useVoiceChat.js';
import { VoiceChatBar } from '../../../src/client/features/comms/VoiceChatBar.js';
import { QuickVoice } from '../../../src/client/features/whiteboard/collaboration.js';

const bytes = new Uint8Array(readFileSync('public/assets/voice-dsp.wasm'));
const socket = { id: 'self', connected: true, on: vi.fn(), off: vi.fn(), emit: vi.fn() };
const room = { roomId: 'room', userId: 'user', socket, setAudioDuckingFactor: vi.fn() };
vi.mock('../../../src/client/context/RoomContext.js', () => ({ useRoom: () => room }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function processor(wasmBytes: Uint8Array) {
  const postMessage = vi.fn();
  const registerProcessor = vi.fn();
  runInNewContext(readFileSync('public/assets/voice-dsp-worklet.js', 'utf8'), {
    registerProcessor, sampleRate: 48000,
    AudioWorkletProcessor: class { port = { postMessage }; },
  });
  const [name, Processor] = registerProcessor.mock.calls[0];
  expect(name).toBe('nnc-voice-dsp');
  return { worklet: new Processor({ processorOptions: { wasmBytes } }), postMessage };
}

it('runs Rust on stereo quanta, reuses views, reports levels and bypasses in place', () => {
  const { worklet, postMessage } = processor(bytes);
  const input = new Float32Array(128).fill(0.02);
  const out = new Float32Array(128);
  const view = worklet.input;
  const run = () => worklet.process([[input, new Float32Array(128)]], [[out]]);
  for (let i = 0; i < 38; i++) expect(run()).toBe(true);
  expect(worklet.input).toBe(view);
  expect(out[100]).not.toBeCloseTo(0.01, 5);
  expect(postMessage).toHaveBeenCalledTimes(1);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
    type: 'telemetry', enabled: true, gainDb: expect.any(Number), reductionDb: expect.any(Number),
  }));
  worklet.port.onmessage({ data: { type: 'set-enabled', enabled: false } });
  run();
  expect(out).toEqual(new Float32Array(128).fill(0.01));
  worklet.process([[]], [[out]]);
  expect(out.every(x => x === 0)).toBe(true);
  worklet.port.onmessage({ data: { type: 'dispose' } });
  expect(run()).toBe(false);
});

it('copies input even if the kernel cannot compile', () => {
  const { worklet, postMessage } = processor(new Uint8Array());
  const input = new Float32Array(128).fill(0.2);
  const output = new Float32Array(128);
  worklet.process([[input]], [[output]]);
  expect(output).toEqual(input);
  expect(postMessage).toHaveBeenCalledWith({ type: 'status', mode: 'fallback' });
});

function stream() {
  const track = Object.assign(new EventTarget(), { enabled: true, readyState: 'live', stop: vi.fn() });
  return { track, media: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream };
}

function graph() {
  const destination = stream();
  const close = vi.fn(async () => {});
  const postMessage = vi.fn();
  class Node {
    port = { postMessage };
    connect = vi.fn();
    disconnect = vi.fn();
  }
  vi.stubGlobal('AudioWorkletNode', Node);
  class Context {
    audioWorklet = { addModule: vi.fn() };
    createMediaStreamSource = () => new Node();
    createMediaStreamDestination = () => Object.assign(new Node(), { stream: destination.media });
    close = close;
  }
  return { destination, close, postMessage, AudioContextCtor: Context as unknown as typeof AudioContext };
}

it('closes a failed graph and leaves raw track ownership to the caller', async () => {
  const raw = stream();
  const { close, AudioContextCtor } = graph();
  const pipeline = await dsp.createVoiceDspMicPipeline(raw.media, {
    enabled: true, AudioContextCtor, fetchFn: async () => { throw Error('offline'); },
  });
  expect(pipeline.mode).toBe('passthrough-fallback');
  expect(pipeline.outboundStream).toBe(raw.media);
  await pipeline.dispose();
  expect(close).toHaveBeenCalledTimes(1);
  expect(raw.track.stop).not.toHaveBeenCalled();
});

function Controls() {
  const voice = useVoiceChat();
  const actions = {
    onToggleVoiceDsp: voice.toggleVoiceDsp, onToggleMute: voice.toggleMute,
    onToggleDeafen: voice.toggleDeafen, onJoinVoice: voice.joinVoice, onLeaveVoice: voice.leaveVoice,
  };
  return <>
    <VoiceChatBar {...voice} {...actions} onClearError={voice.clearError}
      onChangeVoiceVolume={voice.setVoiceVolume} onToggleAutoDuck={voice.toggleAutoDuck}
      isSharingLocalTab={false} isStartingShare={false} isReceivingRemoteTab={false}
      activeStreamerName={null} activeStreamTitle={null} tabHintMessage={null}
      onClearTabHint={vi.fn()} onStartTabShare={vi.fn()} onStopTabShare={vi.fn()}
      remoteTabAudioRef={{ current: null }} />
    <QuickVoice voice={{ ...voice, ...actions }} speaking={false} />
  </>;
}

it('shares live bypass across both controls, syncs mute and releases both tracks', async () => {
  const raw = stream();
  const { destination, close, postMessage, AudioContextCtor } = graph();
  const create = dsp.createVoiceDspMicPipeline;
  vi.spyOn(dsp, 'createVoiceDspMicPipeline').mockImplementation((media, options) =>
    create(media, { ...options, AudioContextCtor, fetchFn: async () => new Response(bytes) }));
  vi.stubGlobal('RTCPeerConnection', vi.fn());
  vi.stubGlobal('navigator', { userAgent: 'jsdom', mediaDevices: { getUserMedia: async () => raw.media } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  render(<Controls />);
  const toggle = screen.getByTestId('voice-dsp-toggle-btn');
  expect(toggle.textContent).toContain('Khử ồn & Cân bằng giọng');
  fireEvent.click(screen.getByTestId('voice-join-btn'));
  expect((await screen.findByTestId('voice-dsp-status')).textContent).toContain('Rust WASM');
  socket.emit.mockClear();
  fireEvent.click(toggle);
  expect(screen.getByTestId('voice-dsp-status').textContent).toBe('Đã tắt khử ồn');
  expect(localStorage.getItem('nnc_voice_dsp_enabled')).toBe('false');
  fireEvent.click(screen.getByTestId('whiteboard-voice-dsp-toggle-btn'));
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(postMessage.mock.calls).toEqual([[{ type: 'set-enabled', enabled: false }],
    [{ type: 'set-enabled', enabled: true }]]);
  expect(socket.emit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('whiteboard-voice-mute-btn'));
  expect(raw.track.enabled).toBe(false);
  expect(destination.track.enabled).toBe(false);
  fireEvent.click(screen.getByTestId('voice-leave-btn'));
  expect(close).toHaveBeenCalledOnce();
  expect(destination.track.stop).toHaveBeenCalledOnce();
  expect(raw.track.stop).toHaveBeenCalledOnce();
});
