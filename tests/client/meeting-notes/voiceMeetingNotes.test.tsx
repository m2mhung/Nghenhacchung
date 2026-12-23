import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/client/App.js';
import {
  RoomContext,
  type RoomContextValue,
  type TypedClientSocket,
} from '../../../src/client/context/RoomContext.js';
import { CommsPanel } from '../../../src/client/features/comms/CommsPanel.js';
import {
  getSpeechRecognitionConstructor,
  SPEECH_LANG_UNSUPPORTED_NOTICE,
  SPEECH_NO_MIC_NOTICE,
  SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE,
  useVoiceMeetingRecorder,
  type WebSpeechErrorEventLike,
  type WebSpeechRecognitionInstance,
  type WebSpeechResultEventLike,
  type WindowWithWebSpeech,
} from '../../../src/client/features/meeting-notes/index.js';
import { resetPlatformAudioForTests } from '../../../src/client/lib/platformAudio.js';
import {
  applyMeetingEntryAdd,
  applyMeetingStart,
  applyMeetingStop,
  createDefaultRoomMeetingNotes,
} from '../../../src/shared/meetingMinutesEngine.js';
import type {
  MeetingActionAck,
  RoomMeetingNotesState,
  RoomSnapshot,
  VoiceJoinAck,
} from '../../../src/shared/types.js';

class MockSpeechRecognition implements WebSpeechRecognitionInstance {
  public static instances: MockSpeechRecognition[] = [];
  public static throwOnStart = false;

  public continuous = false;
  public interimResults = false;
  public lang = 'vi-VN';
  public onstart: ((ev?: unknown) => void) | null = null;
  public onresult: ((ev: WebSpeechResultEventLike) => void) | null = null;
  public onerror: ((ev: WebSpeechErrorEventLike) => void) | null = null;
  public onend: ((ev?: unknown) => void) | null = null;

  public started = false;
  public aborted = false;
  public stopped = false;

  public start = vi.fn(() => {
    if (MockSpeechRecognition.throwOnStart) {
      throw new Error('InvalidStateError');
    }
    this.started = true;
    this.onstart?.();
  });

  public stop = vi.fn(() => {
    this.stopped = true;
    this.started = false;
    this.onend?.();
  });

  public abort = vi.fn(() => {
    this.aborted = true;
    this.started = false;
    this.onend?.();
  });

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }

  public emitSpeech(transcript: string, isFinal: boolean): void {
    this.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal,
          length: 1,
          0: { transcript, confidence: 0.96 },
        },
      },
    });
  }

  public emitError(error: string): void {
    this.onerror?.({ error });
  }

  public emitEnd(): void {
    this.started = false;
    this.onend?.();
  }
}

type EventHandler = (...args: unknown[]) => void;

class MockSocket {
  public id = 'sock-minh';
  public connected = true;
  private listeners = new Map<string, Set<EventHandler>>();

  public emit = vi.fn((_event: string, ..._args: unknown[]) => this);
  public connect = vi.fn(() => {
    this.connected = true;
    return this;
  });
  public disconnect = vi.fn(() => {
    this.connected = false;
    return this;
  });

  public on = vi.fn((event: string, handler: EventHandler) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return this;
  });

  public off = vi.fn((event: string, handler?: EventHandler) => {
    if (!handler) {
      this.listeners.delete(event);
      return this;
    }
    this.listeners.get(event)?.delete(handler);
    return this;
  });

  public triggerServerEvent(event: string, payload: unknown): void {
    for (const fn of Array.from(this.listeners.get(event) ?? [])) {
      fn(payload);
    }
  }
}

class FakeMediaStreamTrack {
  public kind: 'audio' | 'video' = 'audio';
  public enabled = true;
  public readyState: MediaStreamTrackState = 'live';
  public label = 'Mock Mic';
  public onended: (() => void) | null = null;
  public stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

class FakeMediaStream {
  private tracks: FakeMediaStreamTrack[];
  constructor(tracks: FakeMediaStreamTrack[] = [new FakeMediaStreamTrack()]) {
    this.tracks = tracks;
  }
  public getTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }
  public getAudioTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }
}

function createTestRoomSnapshot(
  meetingNotes?: RoomMeetingNotesState
): RoomSnapshot {
  return {
    roomId: 'r-7k2',
    name: 'Phòng họp Sprint',
    createdAt: 1700000000000,
    participants: [
      {
        socketId: 'sock-minh',
        userId: 'u-minh',
        nickname: 'Minh',
        joinedAt: 1700000000100,
        role: 'host',
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
      {
        socketId: 'sock-lan',
        userId: 'u-lan',
        nickname: 'Lan',
        joinedAt: 1700000000200,
        role: 'member',
        inVoice: true,
        isMuted: false,
        isDeafened: false,
        isSharingTabAudio: false,
      },
    ],
    queue: [],
    playback: {
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      updatedAtServerMs: 1700000001000,
      playbackRate: 1,
    },
    messages: [],
    activeTabStreamerSocketId: null,
    meetingNotes: meetingNotes ?? createDefaultRoomMeetingNotes('Phòng họp Sprint'),
  };
}

function createTestRoomContext(
  room: RoomSnapshot,
  mockSocket: MockSocket,
  overrides: Partial<RoomContextValue> = {}
): RoomContextValue {
  return {
    socket: mockSocket as unknown as TypedClientSocket,
    connected: true,
    reconnecting: false,
    roomId: room.roomId,
    userId: 'u-minh',
    nickname: 'Minh',
    room,
    clockOffsetMs: 0,
    rttMs: 8,
    audioDuckingFactor: 1,
    setAudioDuckingFactor: vi.fn(),
    joinRoom: vi.fn().mockResolvedValue({ ok: true, room }),
    createRoom: vi.fn().mockResolvedValue({ ok: true, roomId: room.roomId, room }),
    leaveRoom: vi.fn(),
    updateNickname: vi.fn(),
    ...overrides,
  };
}

describe('T-28 — Voice-Chat Web Speech Recorder, Privacy Banner, Editable Meeting Minutes & Task Assignment UI', () => {
  const winSpeech = window as unknown as WindowWithWebSpeech;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    MockSpeechRecognition.instances = [];
    MockSpeechRecognition.throwOnStart = false;
    winSpeech.SpeechRecognition = MockSpeechRecognition;
    delete winSpeech.webkitSpeechRecognition;

    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
    vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() =>
      Promise.resolve()
    );
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, tracks: [] }),
    } as Response);
  });

  afterEach(() => {
    delete winSpeech.SpeechRecognition;
    delete winSpeech.webkitSpeechRecognition;
    delete (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    globalThis.fetch = originalFetch;
    resetPlatformAudioForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. useVoiceMeetingRecorder — Privacy Lifecycle & Cross-Browser Fallback', () => {
    it('detects SpeechRecognition or webkitSpeechRecognition dynamically at runtime', () => {
      expect(getSpeechRecognitionConstructor({ SpeechRecognition: MockSpeechRecognition })).toBe(
        MockSpeechRecognition
      );
      expect(
        getSpeechRecognitionConstructor({ webkitSpeechRecognition: MockSpeechRecognition })
      ).toBe(MockSpeechRecognition);
      expect(getSpeechRecognitionConstructor({})).toBeNull();
    });

    it('only starts when isRecording && inVoice && !isMuted && !isSleeping, emits interim/final speech, and immediately aborts on mute, leaveVoice, or sleepTimer', () => {
      const onFinalTranscript = vi.fn();

      const { result, rerender } = renderHook(
        (props: {
          isRecording: boolean;
          lang: 'vi-VN' | 'en-US';
          inVoice: boolean;
          isMuted: boolean;
          isSleeping?: boolean;
        }) =>
          useVoiceMeetingRecorder({
            ...props,
            onFinalTranscript,
          }),
        {
          initialProps: {
            isRecording: true,
            lang: 'vi-VN' as 'vi-VN' | 'en-US',
            inVoice: false,
            isMuted: false,
            isSleeping: false,
          },
        }
      );

      // Not in Voice Chat yet -> must not instantiate SpeechRecognition
      expect(result.current.isSpeechSupported).toBe(true);
      expect(result.current.isListening).toBe(false);
      expect(MockSpeechRecognition.instances).toHaveLength(0);

      // Join Voice Chat while muted -> still must not start capturing
      rerender({
        isRecording: true,
        lang: 'vi-VN',
        inVoice: true,
        isMuted: true,
        isSleeping: false,
      });
      expect(result.current.isListening).toBe(false);
      expect(MockSpeechRecognition.instances).toHaveLength(0);

      // Unmute in Voice Chat while recording -> starts recognition immediately
      rerender({
        isRecording: true,
        lang: 'vi-VN',
        inVoice: true,
        isMuted: false,
        isSleeping: false,
      });
      expect(MockSpeechRecognition.instances).toHaveLength(1);
      const rec1 = MockSpeechRecognition.instances[0];
      expect(rec1.continuous).toBe(true);
      expect(rec1.interimResults).toBe(true);
      expect(rec1.lang).toBe('vi-VN');
      expect(result.current.isListening).toBe(true);

      // Emit interim speech followed by finalized speech
      act(() => {
        rec1.emitSpeech('Giao cho Lan kiểm tra', false);
      });
      expect(result.current.interimText).toBe('Giao cho Lan kiểm tra');
      expect(onFinalTranscript).not.toHaveBeenCalled();

      act(() => {
        rec1.emitSpeech('Giao cho Lan kiểm tra giao diện trước thứ 6.', true);
      });
      expect(result.current.interimText).toBe('');
      expect(onFinalTranscript).toHaveBeenCalledWith(
        'Giao cho Lan kiểm tra giao diện trước thứ 6.'
      );

      // Muting mic immediately aborts recognition and clears interim preview
      act(() => {
        rec1.emitSpeech('Đoạn đang nói dở', false);
      });
      expect(result.current.interimText).toBe('Đoạn đang nói dở');

      rerender({
        isRecording: true,
        lang: 'vi-VN',
        inVoice: true,
        isMuted: true,
        isSleeping: false,
      });
      expect(rec1.abort).toHaveBeenCalledTimes(1);
      expect(result.current.isListening).toBe(false);
      expect(result.current.interimText).toBe('');

      // Unmute with English en-US -> starts new recognition session cleanly
      rerender({
        isRecording: true,
        lang: 'en-US',
        inVoice: true,
        isMuted: false,
        isSleeping: false,
      });
      expect(MockSpeechRecognition.instances).toHaveLength(2);
      const rec2 = MockSpeechRecognition.instances[1];
      expect(rec2.lang).toBe('en-US');
      expect(result.current.isListening).toBe(true);

      // Sleep Timer shutdown immediately aborts recognition
      rerender({
        isRecording: true,
        lang: 'en-US',
        inVoice: true,
        isMuted: false,
        isSleeping: true,
      });
      expect(rec2.abort).toHaveBeenCalledTimes(1);
      expect(result.current.isListening).toBe(false);

      // Wake & leaveVoice -> stays stopped
      rerender({
        isRecording: true,
        lang: 'en-US',
        inVoice: false,
        isMuted: false,
        isSleeping: false,
      });
      expect(result.current.isListening).toBe(false);
    });

    it('degrades gracefully with friendly Vietnamese notice and 0 console.error when SpeechRecognition is undefined, blocked by error, or hits rapid empty iOS restart loop', () => {
      vi.useFakeTimers();
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onFinalTranscript = vi.fn();

      // Case A: Browser without SpeechRecognition / webkitSpeechRecognition
      delete winSpeech.SpeechRecognition;
      const unsupportedHook = renderHook(() =>
        useVoiceMeetingRecorder({
          isRecording: true,
          lang: 'vi-VN',
          inVoice: true,
          isMuted: false,
          onFinalTranscript,
        })
      );
      expect(unsupportedHook.result.current.isSpeechSupported).toBe(false);
      expect(unsupportedHook.result.current.isListening).toBe(false);
      expect(unsupportedHook.result.current.degradedNotice).toBe(
        SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE
      );
      unsupportedHook.unmount();

      // Case B: Browser emits 'audio-capture' / 'not-allowed' / 'language-not-supported'
      winSpeech.webkitSpeechRecognition = MockSpeechRecognition;
      const blockedHook = renderHook(
        (props: { isMuted: boolean; lang: 'vi-VN' | 'en-US' }) =>
          useVoiceMeetingRecorder({
            isRecording: true,
            lang: props.lang,
            inVoice: true,
            isMuted: props.isMuted,
            onFinalTranscript,
          }),
        { initialProps: { isMuted: false, lang: 'vi-VN' as 'vi-VN' | 'en-US' } }
      );

      const firstRec = MockSpeechRecognition.instances[0];
      expect(firstRec).toBeDefined();

      // 'no-speech' is ignored silently without blocking
      act(() => {
        firstRec.emitError('no-speech');
      });
      expect(blockedHook.result.current.degradedNotice).toBeNull();

      // 'audio-capture' means there is no microphone: blocks retries and says so
      act(() => {
        firstRec.emitError('audio-capture');
      });
      expect(blockedHook.result.current.isListening).toBe(false);
      expect(blockedHook.result.current.degradedNotice).toBe(SPEECH_NO_MIC_NOTICE);

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(MockSpeechRecognition.instances).toHaveLength(1);

      // Mute -> Unmute resets sessionBlocked and tries again; 'language-not-supported' gives language notice
      blockedHook.rerender({ isMuted: true, lang: 'en-US' });
      blockedHook.rerender({ isMuted: false, lang: 'en-US' });
      expect(MockSpeechRecognition.instances).toHaveLength(2);
      act(() => {
        MockSpeechRecognition.instances[1].emitError('language-not-supported');
      });
      expect(blockedHook.result.current.degradedNotice).toBe(SPEECH_LANG_UNSUPPORTED_NOTICE);
      blockedHook.unmount();

      // Case C: Rapid empty onend (<350ms) 3 consecutive times stops retrying cleanly
      MockSpeechRecognition.instances = [];
      const loopGuardHook = renderHook(() =>
        useVoiceMeetingRecorder({
          isRecording: true,
          lang: 'vi-VN',
          inVoice: true,
          isMuted: false,
          onFinalTranscript,
        })
      );

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const currentInstance =
          MockSpeechRecognition.instances[MockSpeechRecognition.instances.length - 1];
        act(() => {
          vi.advanceTimersByTime(50);
          currentInstance.emitEnd();
        });
        if (attempt < 2) {
          act(() => {
            vi.advanceTimersByTime(260);
          });
        }
      }

      expect(loopGuardHook.result.current.isListening).toBe(false);
      expect(loopGuardHook.result.current.degradedNotice).toBe(
        SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE
      );
      const countAfterGuard = MockSpeechRecognition.instances.length;
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(MockSpeechRecognition.instances).toHaveLength(countAfterGuard);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      loopGuardHook.unmount();
    });

    it('preserves T-26 post-Voice-Leave navigator.audioSession playback recovery and audioDuckingFactor=1 without interference', async () => {
      const winAny = window as unknown as Record<string, unknown>;
      const origRTCPC = winAny.RTCPeerConnection;
      const origAudioCtx = winAny.AudioContext;

      class StubRTCPeerConnection {
        public connectionState = 'connected';
        public iceConnectionState = 'connected';
        public signalingState = 'stable';
        public addTrack = vi.fn(() => ({ track: null, replaceTrack: vi.fn() }));
        public getSenders = vi.fn(() => []);
        public close = vi.fn();
      }
      class StubAudioContext {
        public state = 'running';
        public sampleRate = 44100;
        public destination = {};
        public suspend = vi.fn(async () => {});
        public resume = vi.fn(async () => {});
        public close = vi.fn(async () => {});
        public createBuffer = vi.fn(() => ({}));
        public createBufferSource = vi.fn(() => ({ connect: vi.fn(), start: vi.fn() }));
        public createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
        public createAnalyser = vi.fn(() => ({
          fftSize: 256,
          smoothingTimeConstant: 0.5,
          disconnect: vi.fn(),
          getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0),
        }));
      }

      winAny.RTCPeerConnection = StubRTCPeerConnection;
      winAny.AudioContext = StubAudioContext;

      try {
        const audioSessionTransitions: string[] = [];
        let currentSessionType = 'playback';
        Object.defineProperty(navigator, 'audioSession', {
          configurable: true,
          value: {
            get type() {
              return currentSessionType;
            },
            set type(next: string) {
              currentSessionType = next;
              audioSessionTransitions.push(next);
            },
          },
        });

        const fakeStream = new FakeMediaStream();
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: vi.fn().mockResolvedValue(fakeStream),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          },
        });

        const mockSocket = new MockSocket();
        mockSocket.emit = vi.fn((event: string, ...args: unknown[]) => {
          const ack = args[args.length - 1];
          if (event === 'voice:join' && typeof ack === 'function') {
            (ack as (res: VoiceJoinAck) => void)({
              ok: true,
              peerSocketIds: [],
              peers: [],
            });
          }
          return mockSocket;
        });

        const started = applyMeetingStart(
          createDefaultRoomMeetingNotes('Phòng T-26'),
          { userId: 'u-minh', nickname: 'Minh' },
          { lang: 'vi-VN' },
          1700000010000
        );
        const room = createTestRoomSnapshot(started.meetingNotes);
        const setAudioDuckingFactor = vi.fn();
        const ctx = createTestRoomContext(room, mockSocket, { setAudioDuckingFactor });

        render(
          <RoomContext.Provider value={ctx}>
            <CommsPanel />
          </RoomContext.Provider>
        );

        // Join Voice Chat while recording is active
        fireEvent.click(screen.getByTestId('voice-join-btn'));
        await waitFor(() => {
          expect(screen.getByTestId('voice-leave-btn')).toBeInTheDocument();
          expect(MockSpeechRecognition.instances.length).toBeGreaterThanOrEqual(1);
        });
        expect(currentSessionType).toBe('play-and-record');
        const activeSpeechRec =
          MockSpeechRecognition.instances[MockSpeechRecognition.instances.length - 1];

        // Click "Rời Voice" -> SpeechRecognition immediately aborts AND T-26 audioSession recovers synchronously to 'playback'
        audioSessionTransitions.length = 0;
        fireEvent.click(screen.getByTestId('voice-leave-btn'));

        expect(activeSpeechRec.abort).toHaveBeenCalledTimes(1);
        expect(audioSessionTransitions).toContain('auto');
        expect(currentSessionType).toBe('playback');
        expect(setAudioDuckingFactor).toHaveBeenLastCalledWith(1);
      } finally {
        winAny.RTCPeerConnection = origRTCPC;
        winAny.AudioContext = origAudioCtx;
      }
    });
  });

  describe('2. Privacy Banners, Editable MeetingMinutesModal, Task Reassignment & Markdown Export', () => {
    it('renders room-wide recording indicators in Header + Mobile Tab + VoiceChatBar, opens portaled dialog, syncs task reassignment & edits, and copies Markdown', async () => {
      const writeTextSpy = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextSpy },
      });

      const mockSocket = new MockSocket();
      let notesState = applyMeetingStart(
        createDefaultRoomMeetingNotes('Phòng Sprint Tuần 50'),
        { userId: 'u-minh', nickname: 'Minh' },
        { lang: 'vi-VN' },
        1700000020000
      ).meetingNotes;

      const add1 = applyMeetingEntryAdd(
        notesState,
        { userId: 'u-minh', nickname: 'Minh' },
        {
          text: 'Chúng ta chốt ra mắt tính năng mới vào tuần này. Giao cho Lan chuẩn bị tài liệu hướng dẫn trước thứ 6.',
          source: 'speech',
        },
        1700000022000
      );
      if (add1.ok) notesState = add1.meetingNotes;

      const add2 = applyMeetingEntryAdd(
        notesState,
        { userId: 'u-lan', nickname: 'Lan' },
        {
          text: 'Mình sẽ kiểm tra giao diện mobile vào ngày mai.',
          source: 'speech',
        },
        1700000025000
      );
      if (add2.ok) notesState = add2.meetingNotes;

      const room = createTestRoomSnapshot(notesState);
      const stopMeetingRecording = vi.fn(async (autoGenerate?: boolean): Promise<MeetingActionAck> => {
        const stopped = applyMeetingStop(
          notesState,
          { userId: 'u-minh', nickname: 'Minh' },
          room.participants,
          { autoGenerate },
          1700000030000
        );
        notesState = stopped.meetingNotes;
        mockSocket.triggerServerEvent('meeting:updated', notesState);
        return { ok: true, meetingNotes: notesState };
      });
      const updateMeetingMinutes = vi.fn().mockResolvedValue({ ok: true });
      const addMeetingTranscriptEntry = vi.fn().mockResolvedValue({ ok: true });

      const ctx = createTestRoomContext(room, mockSocket, {
        stopMeetingRecording,
        updateMeetingMinutes,
        addMeetingTranscriptEntry,
      });

      render(
        <RoomContext.Provider value={ctx}>
          <App />
        </RoomContext.Provider>
      );

      // 1. Header pill, mobile tab recording dot, and VoiceChatBar privacy banner are all visible
      const headerPill = screen.getByTestId('header-meeting-recording-pill');
      expect(headerPill).toHaveTextContent('Đang ghi biên bản');
      expect(screen.getByTestId('mobile-comms-recording-dot')).toBeInTheDocument();

      const banner = screen.getByTestId('meeting-recording-banner');
      expect(banner).toHaveTextContent('Đang ghi biên bản · Bắt đầu bởi Minh');
      expect(banner).toHaveTextContent('Lan:');

      // 2. Clicking "⏹ Dừng ghi & Lập biên bản" stops recording with autoGenerate=true and opens portaled MeetingMinutesModal
      fireEvent.click(screen.getByTestId('meeting-record-toggle-btn'));

      await waitFor(() => {
        expect(stopMeetingRecording).toHaveBeenCalledWith(true);
      });

      const modal = await screen.findByTestId('meeting-minutes-modal');
      expect(modal).toHaveAttribute('role', 'dialog');
      expect(modal).toHaveAttribute('aria-modal', 'true');
      expect(modal.parentElement?.parentElement).toBe(document.body);

      // Verify auto-generated summary, decision, and 2 extracted tasks assigned to Lan
      await waitFor(() => {
        expect(
          (screen.getByTestId('minutes-summary-input') as HTMLTextAreaElement).value
        ).toContain('Minh, Lan');
      });
      expect(
        (screen.getByTestId('minutes-decisions-input') as HTMLTextAreaElement).value
      ).toMatch(/chốt ra mắt tính năng mới/i);

      const assigneeSelect0 = screen.getByTestId('task-assignee-select-0') as HTMLSelectElement;
      expect(assigneeSelect0.value).toBe('Lan');
      expect((screen.getByTestId('task-due-input-0') as HTMLInputElement).value).toMatch(/thứ 6/i);

      // 3. Reassign task 0 from Lan -> Minh via 1-click select & change status to 'in-progress'
      fireEvent.change(assigneeSelect0, { target: { value: 'Minh' } });
      expect(updateMeetingMinutes).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tasks: expect.arrayContaining([
            expect.objectContaining({ assignee: 'Minh' }),
          ]),
        })
      );

      const statusSelect0 = screen.getByTestId('task-status-select-0') as HTMLSelectElement;
      fireEvent.change(statusSelect0, { target: { value: 'in-progress' } });
      expect(updateMeetingMinutes).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tasks: expect.arrayContaining([
            expect.objectContaining({ assignee: 'Minh', status: 'in-progress' }),
          ]),
        })
      );

      // Update due date & blur -> syncs immediately on blur
      const dueInput0 = screen.getByTestId('task-due-input-0') as HTMLInputElement;
      fireEvent.focus(dueInput0);
      fireEvent.change(dueInput0, { target: { value: 'Thứ 6 (16/12)' } });
      fireEvent.blur(dueInput0);
      expect(updateMeetingMinutes).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tasks: expect.arrayContaining([
            expect.objectContaining({ dueDate: 'Thứ 6 (16/12)' }),
          ]),
        })
      );

      // Add a 3rd task via "+ Thêm nhiệm vụ"
      fireEvent.click(screen.getByTestId('minutes-add-task-btn'));
      expect(screen.getByTestId('task-title-input-2')).toBeInTheDocument();

      // 4. Copy Markdown via 1-click button -> copies structured # Biên bản họp + task table with Minh
      fireEvent.click(screen.getByTestId('meeting-copy-md-btn'));
      await waitFor(() => {
        expect(writeTextSpy).toHaveBeenCalledTimes(1);
      });
      expect(await screen.findByTestId('meeting-copied-badge')).toHaveTextContent('Đã sao chép!');
      const copiedMd = String(writeTextSpy.mock.calls[0][0]);
      expect(copiedMd).toContain('# Biên bản họp');
      expect(copiedMd).toContain('| 1 |');
      expect(copiedMd).toContain('| Minh | Thứ 6 (16/12) | Đang thực hiện |');

      // 5. Switch to Transcript tab & submit a manual quick note
      fireEvent.click(screen.getByTestId('meeting-tab-transcript'));
      const transcriptItems = within(modal).getAllByTestId('transcript-entry-item');
      expect(transcriptItems).toHaveLength(2);

      fireEvent.change(screen.getByTestId('meeting-manual-note-input'), {
        target: { value: 'Ghi chú bổ sung: kiểm tra thêm Safari iOS.' },
      });
      fireEvent.click(screen.getByTestId('meeting-manual-note-submit'));
      await waitFor(() => {
        expect(addMeetingTranscriptEntry).toHaveBeenCalledWith({
          text: 'Ghi chú bổ sung: kiểm tra thêm Safari iOS.',
          source: 'manual',
        });
      });
    });
  });
});
