import { useCallback, useEffect, useRef, useState } from 'react';
import type { MeetingSpeechLang } from '../../../shared/types.js';

export interface WebSpeechAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface WebSpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: WebSpeechAlternativeLike | undefined;
  item?: (index: number) => WebSpeechAlternativeLike | undefined;
}

export interface WebSpeechResultListLike {
  readonly length: number;
  [index: number]: WebSpeechResultLike | undefined;
  item?: (index: number) => WebSpeechResultLike | undefined;
}

export interface WebSpeechResultEventLike {
  readonly resultIndex?: number;
  readonly results: WebSpeechResultListLike;
}

export interface WebSpeechErrorEventLike {
  readonly error?: string;
  readonly message?: string;
}

export interface WebSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: ((ev?: unknown) => void) | null;
  onresult: ((ev: WebSpeechResultEventLike) => void) | null;
  onerror: ((ev: WebSpeechErrorEventLike) => void) | null;
  onend: ((ev?: unknown) => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

export type WebSpeechRecognitionConstructor = new () => WebSpeechRecognitionInstance;

export interface WindowWithWebSpeech {
  SpeechRecognition?: WebSpeechRecognitionConstructor;
  webkitSpeechRecognition?: WebSpeechRecognitionConstructor;
}

export const SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE =
  'Trình duyệt này chưa hỗ trợ nhận diện giọng nói tự động khi đang gọi Voice — bạn vẫn xem biên bản trực tiếp và nhập ghi chú nhanh bên dưới.';

export const SPEECH_LANG_UNSUPPORTED_NOTICE =
  'Trình duyệt chưa hỗ trợ gói ngôn ngữ nhận diện này — bạn vẫn xem biên bản trực tiếp và nhập ghi chú nhanh bên dưới.';

export const SPEECH_MIC_BLOCKED_NOTICE =
  'Trình duyệt đang chặn mic — hãy bấm biểu tượng ổ khoá trên thanh địa chỉ, cho phép Micro rồi bấm "🎙 Giọng nói" để thử lại.';

export const SPEECH_NO_MIC_NOTICE =
  'Không tìm thấy micro — hãy cắm hoặc bật micro rồi bấm "🎙 Giọng nói" để thử lại.';

export const SPEECH_NOTHING_HEARD_NOTICE =
  'Đang nghe nhưng chưa thấy tiếng bạn. Nếu bạn đang nói, hãy kiểm tra xem đã chọn đúng micro và micro có bị tắt tiếng không.';

/** Chrome reports "no-speech" after about 8 seconds of silence, so this is roughly 16 seconds. */
const NOTHING_HEARD_AFTER_RUNS = 2;
const RAPID_EMPTY_END_THRESHOLD_MS = 350;
const MAX_CONSECUTIVE_RAPID_EMPTY_ENDS = 3;
const AUTO_RESTART_DELAY_MS = 250;

const BLOCKING_SPEECH_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'language-not-supported',
  'network',
]);

export function getSpeechRecognitionConstructor(
  win: WindowWithWebSpeech | undefined = typeof window !== 'undefined'
    ? (window as unknown as WindowWithWebSpeech)
    : undefined
): WebSpeechRecognitionConstructor | null {
  if (!win) return null;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
  return typeof ctor === 'function' ? ctor : null;
}

/** Joins pieces of one sentence, dropping a piece that the next one repeats and continues. */
function joinGrowingSegments(segments: string[]): string {
  const kept: string[] = [];
  for (const segment of segments) {
    const previous = kept.at(-1);
    if (previous && segment.toLowerCase().startsWith(previous.toLowerCase())) kept.pop();
    kept.push(segment);
  }
  return kept.join(' ').trim();
}

export interface UseVoiceMeetingRecorderOptions {
  isRecording: boolean;
  lang: MeetingSpeechLang;
  inVoice: boolean;
  isMuted: boolean;
  isSleeping?: boolean;
  onFinalTranscript: (text: string) => void;
  onNetworkError?: () => void;
}

export interface UseVoiceMeetingRecorderResult {
  isSpeechSupported: boolean;
  isListening: boolean;
  interimText: string;
  degradedNotice: string | null;
  /** Takes the sentence still being spoken, so stopping mid-sentence does not lose it. */
  takeInterim: () => string;
  /** Listens again after a blocked mic or an unreachable service, once the person asks for it. */
  retry: () => void;
}

/**
 * Free on-device Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`)
 * recorder for active unmuted Voice Chat participants, or someone who chose to record alone.
 *
 * Strictly isolated from `navigator.audioSession`, `sharedAudioContext`,
 * `audioDuckingFactor`, and WebRTC `MediaStreamTrack`s so Voice Chat recovery (T-18),
 * music auto-ducking (T-20), and post-Voice-Leave 100% volume recovery (T-26)
 * are never touched or disrupted.
 */
export function useVoiceMeetingRecorder({
  isRecording,
  lang,
  inVoice,
  isMuted,
  isSleeping = false,
  onFinalTranscript,
  onNetworkError,
}: UseVoiceMeetingRecorderOptions): UseVoiceMeetingRecorderResult {
  const ctor = getSpeechRecognitionConstructor();
  const isSpeechSupported = ctor !== null;

  const [isListening, setIsListening] = useState<boolean>(false);
  const [interimText, setInterimText] = useState<string>('');
  const [degradedNotice, setDegradedNotice] = useState<string | null>(null);

  const onFinalTranscriptRef = useRef(onFinalTranscript);
  onFinalTranscriptRef.current = onFinalTranscript;

  const networkErrorRef = useRef(onNetworkError);
  networkErrorRef.current = onNetworkError;

  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const pendingInterimRef = useRef('');
  const activeRecRef = useRef<WebSpeechRecognitionInstance | null>(null);

  const takeInterim = useCallback(() => {
    const text = pendingInterimRef.current;
    pendingInterimRef.current = '';
    if (text) {
      setInterimText('');
      // Drop the browser's own final for this sentence, or it would be written twice.
      activeRecRef.current?.abort?.();
    }
    return text;
  }, []);

  const sessionBlockedRef = useRef<boolean>(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    if (!sessionBlockedRef.current) return;
    sessionBlockedRef.current = false;
    setDegradedNotice(null);
    setAttempt((count) => count + 1);
  }, []);
  const rapidEmptyEndCountRef = useRef<number>(0);
  /** Silent runs since recording began; null once this person has been heard, so the mic works. */
  const silentRunsRef = useRef<number | null>(0);

  const prevIsRecordingRef = useRef<boolean>(false);
  const prevInVoiceRef = useRef<boolean>(false);
  const prevIsMutedRef = useRef<boolean>(false);

  useEffect(() => {
    const startedNewRecording = !prevIsRecordingRef.current && isRecording;
    const rejoinedVoice = !prevInVoiceRef.current && inVoice;
    const unmutedCleanly = prevIsMutedRef.current && !isMuted;

    prevIsRecordingRef.current = isRecording;
    prevInVoiceRef.current = inVoice;
    prevIsMutedRef.current = isMuted;

    if (startedNewRecording || rejoinedVoice || unmutedCleanly) {
      sessionBlockedRef.current = false;
      silentRunsRef.current = 0;
      rapidEmptyEndCountRef.current = 0;
      setDegradedNotice(null);
    }

    if (!isRecording) {
      sessionBlockedRef.current = false;
      rapidEmptyEndCountRef.current = 0;
      setIsListening(false);
      setInterimText('');
      setDegradedNotice(null);
      return;
    }

    const activeCtor = getSpeechRecognitionConstructor();
    if (!activeCtor) {
      setIsListening(false);
      setInterimText('');
      setDegradedNotice(SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE);
      return;
    }

    const eligibleToCapture = isRecording && inVoice && !isMuted && !isSleeping;
    if (!eligibleToCapture || sessionBlockedRef.current) {
      setIsListening(false);
      setInterimText('');
      return;
    }

    let disposed = false;
    let activeRec: WebSpeechRecognitionInstance | null = null;
    let restartTimer: number | null = null;
    let lastStartAtMs = 0;
    let hadResultInRun = false;
    const isAndroid = /Android/i.test(navigator.userAgent);

    const clearPendingRestart = () => {
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
    };

    const safeAbortInstance = (rec: WebSpeechRecognitionInstance | null) => {
      if (!rec) return;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (typeof rec.abort === 'function') {
          rec.abort();
        } else {
          rec.stop();
        }
      } catch {
        try {
          rec.stop();
        } catch {
          // ignore browser-specific recognition teardown exceptions
        }
      }
    };

    const blockSessionGracefully = (notice: string) => {
      sessionBlockedRef.current = true;
      clearPendingRestart();
      setIsListening(false);
      setInterimText('');
      setDegradedNotice(notice);
    };

    // Browsers may end a run, or be cut off by mute, without finalising the last sentence.
    const sendUnfinishedSentence = () => {
      const text = pendingInterimRef.current;
      pendingInterimRef.current = '';
      if (!text) return;
      setInterimText('');
      if (isRecordingRef.current) onFinalTranscriptRef.current(text);
    };

    const startRecognitionRun = () => {
      if (disposed || sessionBlockedRef.current) return;

      let rec: WebSpeechRecognitionInstance;
      try {
        rec = new activeCtor();
      } catch {
        blockSessionGracefully(SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE);
        return;
      }

      activeRec = rec;
      activeRecRef.current = rec;
      hadResultInRun = false;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = lang === 'en-US' ? 'en-US' : 'vi-VN';

      rec.onstart = () => {
        if (disposed) return;
        setIsListening(true);
      };

      rec.onresult = (event: WebSpeechResultEventLike) => {
        if (disposed) return;
        const results = event?.results;
        if (!results || typeof results.length !== 'number') return;

        hadResultInRun = true;
        rapidEmptyEndCountRef.current = 0;
        silentRunsRef.current = null;
        setDegradedNotice(null);

        const startIdx =
          typeof event.resultIndex === 'number' && event.resultIndex >= 0 ? event.resultIndex : 0;

        const finalSegments: string[] = [];
        let interimSegments: string[] = [];

        for (let i = 0; i < results.length; i += 1) {
          const res = results[i] ?? (typeof results.item === 'function' ? results.item(i) : undefined);
          // Earlier finals were already sent; earlier interim text is still part of the sentence.
          if (!res) continue;
          if (res.isFinal && i < startIdx) {
            const isDraft = isAndroid && (res[0] ?? res.item?.(0))?.confidence === 0;
            if (!isDraft) {
              if (isAndroid) interimSegments = [];
              continue;
            }
          }
          const alt = res[0] ?? (typeof res.item === 'function' ? res.item(0) : undefined);
          const transcript = typeof alt?.transcript === 'string' ? alt.transcript : '';
          if (!transcript) continue;

          // Chrome on Android marks every growing draft "xin", "xin chào", … as final with confidence 0.
          if (res.isFinal && !(isAndroid && alt?.confidence === 0)) {
            const trimmedFinal = transcript.trim();
            if (trimmedFinal) {
              finalSegments.push(trimmedFinal);
              if (isAndroid) interimSegments = [];
            }
          } else {
            const trimmedInterim = transcript.trim();
            if (trimmedInterim) {
              interimSegments.push(trimmedInterim);
            }
          }
        }

        const joinedFinal = finalSegments.join(' ').trim();
        const joinedInterim = isAndroid ? joinGrowingSegments(interimSegments) : interimSegments.join(' ').trim();

        pendingInterimRef.current = joinedInterim;
        if (joinedFinal) {
          setInterimText(joinedInterim);
          onFinalTranscriptRef.current(joinedFinal);
        } else {
          setInterimText(joinedInterim);
        }
      };

      rec.onerror = (event: WebSpeechErrorEventLike) => {
        if (disposed) return;
        const code = String(event?.error ?? '').trim().toLowerCase();
        if (code === 'no-speech' && silentRunsRef.current !== null) {
          // A recording that has never heard this person may be listening to the wrong microphone.
          silentRunsRef.current += 1;
          if (silentRunsRef.current >= NOTHING_HEARD_AFTER_RUNS) setDegradedNotice(SPEECH_NOTHING_HEARD_NOTICE);
          return;
        }
        if (!code || code === 'no-speech' || code === 'aborted') {
          // Normal pause between sentences or intentional abort — ignore silently
          return;
        }
        if (BLOCKING_SPEECH_ERRORS.has(code)) {
          if (code === 'network') networkErrorRef.current?.();
          safeAbortInstance(rec);
          if (activeRec === rec) {
            activeRec = null;
          }
          blockSessionGracefully(
            code === 'language-not-supported'
              ? SPEECH_LANG_UNSUPPORTED_NOTICE
              : code === 'not-allowed' || code === 'service-not-allowed'
                ? SPEECH_MIC_BLOCKED_NOTICE
                : code === 'audio-capture'
                  ? SPEECH_NO_MIC_NOTICE
                  : SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE
          );
        }
      };

      rec.onend = () => {
        if (disposed) return;
        if (activeRec === rec) {
          activeRec = null;
        }
        setIsListening(false);
        sendUnfinishedSentence();

        if (sessionBlockedRef.current) {
          return;
        }

        const runDurationMs = Date.now() - lastStartAtMs;
        if (!hadResultInRun && runDurationMs < RAPID_EMPTY_END_THRESHOLD_MS) {
          rapidEmptyEndCountRef.current += 1;
        } else {
          rapidEmptyEndCountRef.current = 0;
        }

        if (rapidEmptyEndCountRef.current >= MAX_CONSECUTIVE_RAPID_EMPTY_ENDS) {
          blockSessionGracefully(SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE);
          return;
        }

        clearPendingRestart();
        restartTimer = window.setTimeout(() => {
          restartTimer = null;
          if (disposed || sessionBlockedRef.current) return;
          startRecognitionRun();
        }, AUTO_RESTART_DELAY_MS);
      };

      lastStartAtMs = Date.now();
      try {
        rec.start();
        if (!disposed && !sessionBlockedRef.current) {
          setIsListening(true);
        }
      } catch {
        safeAbortInstance(rec);
        if (activeRec === rec) {
          activeRec = null;
        }
        blockSessionGracefully(SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE);
      }
    };

    startRecognitionRun();

    return () => {
      disposed = true;
      clearPendingRestart();
      const recToStop = activeRec;
      activeRec = null;
      activeRecRef.current = null;
      safeAbortInstance(recToStop);
      sendUnfinishedSentence();
      setIsListening(false);
      setInterimText('');
    };
  }, [isRecording, lang, inVoice, isMuted, isSleeping, attempt]);

  return {
    isSpeechSupported,
    isListening,
    interimText,
    degradedNotice,
    takeInterim,
    retry,
  };
}

export default useVoiceMeetingRecorder;
