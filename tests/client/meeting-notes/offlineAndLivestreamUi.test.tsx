import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../../src/client/App.js';
import { RoomContext, type RoomContextValue } from '../../../src/client/context/RoomContext.js';
import { encodeMono16kToWavBlob } from '../../../src/client/features/meeting-notes/audioPcmChunker.js';
import { loadOfflineMeetingNotes } from '../../../src/client/features/meeting-notes/offlineNotesStore.js';
import { useMultiSourceMeetingCapture } from '../../../src/client/features/meeting-notes/useMultiSourceMeetingCapture.js';
import { startMediaStreamPcm16kCapture } from '../../../src/client/features/meeting-notes/audioPcmChunker.js';

vi.mock('../../../src/client/features/meeting-notes/audioPcmChunker.js', async (original) => ({
  ...await original<typeof import('../../../src/client/features/meeting-notes/audioPcmChunker.js')>(),
  startMediaStreamPcm16kCapture: vi.fn(),
}));

const room: RoomContextValue = {
  socket: null, connected: false, reconnecting: false, roomId: null, userId: 'local', nickname: '',
  room: null, clockOffsetMs: 0, rttMs: 0, audioDuckingFactor: 1, setAudioDuckingFactor: vi.fn(),
  joinRoom: vi.fn(), createRoom: vi.fn(), leaveRoom: vi.fn(), updateNickname: vi.fn(),
};
const options = {
  standalone: true, inVoice: false, isMuted: false, isSleeping: false, isRecording: false,
  lang: 'vi-VN' as const, onStart: vi.fn(), onStop: vi.fn(), onTranscriptEntry: vi.fn(),
  onAutoGenerateMinutes: vi.fn(),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
  delete window.__nncOfflineSttMock;
  delete window.__ngheNhacTabAudioStream;
});

it('opens the landing studio, persists manual notes and transcribes a real WAV into minutes', async () => {
  const text = 'Chốt lịch đào tạo. Giao cho Hùng gửi slide trước thứ 3.';
  let resolveTranscription!: (result: string) => void;
  const transcribe = vi.fn(() => new Promise<string>((resolve) => { resolveTranscription = resolve; }));
  window.__nncOfflineSttMock = { transcribePcm16k: transcribe };
  render(<RoomContext.Provider value={room}><App /></RoomContext.Provider>);
  fireEvent.click(screen.getByTestId('open-offline-notes-btn'));
  await screen.findByTestId('meeting-minutes-modal');
  fireEvent.click(screen.getByTestId('meeting-tab-transcript'));
  fireEvent.change(screen.getByTestId('meeting-manual-note-input'), { target: { value: 'Ghi chú thủ công' } });
  fireEvent.click(screen.getByTestId('meeting-manual-note-submit'));

  const pcm = Float32Array.from({ length: 24000 }, (_, i) => 0.2 * Math.sin(i / 9));
  const wav = encodeMono16kToWavBlob(pcm);
  const audio = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(wav);
  });
  const file = new File([audio], 'dao-tao.wav', { type: 'audio/wav' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => audio });
  fireEvent.change(screen.getByTestId('meeting-file-input'), { target: { files: [file] } });
  expect(screen.getByTestId('meeting-file-progress')).toBeVisible();
  await waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
  await act(async () => resolveTranscription(text));
  expect(await screen.findByText('📁 File ghi âm')).toBeVisible();
  await waitFor(async () => {
    const stored = await loadOfflineMeetingNotes();
    expect(stored.entries.map(({ source }) => source)).toEqual(['manual', 'file']);
    expect(stored.minutes.decisions).toContain('Chốt lịch đào tạo');
    expect(stored.minutes.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ assignee: 'Hùng', dueDate: 'thứ 3' }),
    ]));
  });
});

it('stops a video-only picker stream and shows a no-audio notice', async () => {
  const video = { stop: vi.fn() };
  const picker = vi.fn(async () => ({ getAudioTracks: () => [], getTracks: () => [video] }));
  vi.stubGlobal('navigator', { ...navigator, onLine: true, mediaDevices: { getDisplayMedia: picker } });
  const { result } = renderHook(() => useMultiSourceMeetingCapture(options));
  await act(async () => { await result.current.start('livestream-tab'); });
  expect(picker).toHaveBeenCalledWith({ audio: true, video: true });
  expect(video.stop).toHaveBeenCalledOnce();
  expect(result.current.noTabAudio).toBe(true);
});

it('taps active shared tab audio and leaves the borrowed track and music session alone', async () => {
  const audio = Object.assign(new EventTarget(), { readyState: 'live', stop: vi.fn() });
  const picker = vi.fn();
  const mic = vi.fn();
  const setSession = vi.fn();
  vi.stubGlobal('navigator', {
    ...navigator, onLine: true, mediaDevices: { getDisplayMedia: picker, getUserMedia: mic },
    audioSession: Object.defineProperty({}, 'type', { set: setSession }),
  });
  const Stream = class {
    constructor(private tracks: typeof audio[]) {}
    getAudioTracks() { return this.tracks; }
  };
  vi.stubGlobal('MediaStream', Stream);
  window.__ngheNhacTabAudioStream = new Stream([audio]) as unknown as MediaStream;
  window.__nncOfflineSttMock = { transcribePcm16k: () => 'Chốt lịch phát sóng.' };
  const stop = vi.fn(async () => {});
  vi.mocked(startMediaStreamPcm16kCapture).mockImplementation((_stream, { onChunk }) => {
    queueMicrotask(() => onChunk({ pcm16k: new Float32Array(16000).fill(0.2), rms: 0.2 }));
    return { stop };
  });
  const onTranscriptEntry = vi.fn();
  const { result } = renderHook(() => useMultiSourceMeetingCapture({ ...options, standalone: false, isRecording: true, onTranscriptEntry }));
  await act(async () => { await result.current.start('livestream-tab'); });
  await waitFor(() => expect(onTranscriptEntry).toHaveBeenCalledWith({
    source: 'livestream', speakerName: '📺 Live Stream', text: 'Chốt lịch phát sóng.',
  }));
  await act(async () => { await result.current.stopCapture(); });
  expect(stop).toHaveBeenCalledOnce();
  for (const spy of [picker, mic, setSession, audio.stop]) expect(spy).not.toHaveBeenCalled();
});
