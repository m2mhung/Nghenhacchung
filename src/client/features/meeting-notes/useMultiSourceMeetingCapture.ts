import { useEffect, useRef, useState } from 'react';
import type { MeetingActionAck, MeetingEntryAddPayload, MeetingSpeechLang } from '../../../shared/types.js';
import { detectPlatformCapabilities, recoverPlatformAudioAfterVoiceExit } from '../../lib/platformAudio.js';
import { getSpeechRecognitionConstructor, SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE, useVoiceMeetingRecorder } from './useVoiceMeetingRecorder.js';
import { decodeMediaFileToPcm16kChunks, startMediaStreamPcm16kCapture } from './audioPcmChunker.js';
import { getStoredOfflineModelReadyMeta } from './offlineNotesStore.js';
import { offlineWhisperEngine } from './offlineWhisperEngine.js';

export type MeetingCaptureMode = 'voice-mic' | 'offline-mic' | 'livestream-tab';
type Action = () => Promise<MeetingActionAck | void> | void;
type CaptureSession = {
  mode: 'offline-mic' | 'livestream-tab';
  release?: (discard: boolean) => Promise<void>;
  pending: Promise<void>;
  started: Promise<MeetingActionAck | void>;
  discard: boolean;
};

interface CaptureOptions {
  isRecording: boolean;
  lang: MeetingSpeechLang;
  inVoice: boolean;
  isMuted: boolean;
  isSleeping: boolean;
  standalone?: boolean;
  onStart: Action;
  onStop: Action;
  onTranscriptEntry: (entry: MeetingEntryAddPayload) => Promise<MeetingActionAck | void> | void;
  onAutoGenerateMinutes: Action;
}

export function useMultiSourceMeetingCapture(options: CaptureOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [mode, setMode] = useState<MeetingCaptureMode>(options.standalone ? 'offline-mic' : 'voice-mic');
  const [activeMode, setActiveMode] = useState<CaptureSession['mode'] | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [speechNetworkFailed, setSpeechNetworkFailed] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [noTabAudio, setNoTabAudio] = useState(false);
  const [modelStatus, setModelStatus] = useState(() =>
    getStoredOfflineModelReadyMeta() ? 'ready' as const : offlineWhisperEngine.getStatus()
  );
  const [modelProgressPct, setModelProgressPct] = useState(0);
  const [modelError, setModelError] = useState<string | null>(null);
  const [fileProgress, setFileProgress] = useState<{
    fileName: string; current: number; total: number; percent: number;
  } | null>(null);
  const live = useRef<CaptureSession | null>(null);
  const fileJob = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const canCaptureTab = detectPlatformCapabilities().canCaptureTabAudio;
  const speechSupported = Boolean(getSpeechRecognitionConstructor());
  const effectiveMode = mode === 'voice-mic' && (!online || !speechSupported || speechNetworkFailed)
    ? 'offline-mic' : mode;

  async function downloadOfflineModel() {
    if (!navigator.onLine && !getStoredOfflineModelReadyMeta() && offlineWhisperEngine.getStatus() !== 'ready') {
      setModelError('Cần tải gói AI một lần khi có mạng.');
      return false;
    }
    setModelError(null);
    if (offlineWhisperEngine.getStatus() !== 'ready' && navigator.onLine) setModelStatus('downloading');
    try {
      await offlineWhisperEngine.prepareModel({
        lang: latest.current.lang,
        onProgress: (percent) => { if (mounted.current) setModelProgressPct(Math.round(percent)); },
      });
      if (mounted.current) setModelStatus('ready');
      return true;
    } catch {
      if (mounted.current) {
        setModelStatus('error');
        setModelError('Không thể mở gói AI Offline. Hãy kết nối mạng và thử tải lại.');
      }
      return false;
    }
  }

  async function stopCapture(discard = false) {
    const session = live.current;
    if (!session) return;
    live.current = null;
    session.discard = discard;
    if (mounted.current) setActiveMode(null);
    await session.release?.(discard);
    if (!discard) await session.pending;
  }

  async function startCapture(target: CaptureSession['mode'], startMeeting: boolean) {
    if (live.current || latest.current.isSleeping) return;
    if (target === 'offline-mic' && latest.current.inVoice && latest.current.isMuted) return;
    setCaptureNotice(null);
    setNoTabAudio(false);
    const session: CaptureSession = {
      mode: target, pending: Promise.resolve(), started: Promise.resolve(), discard: false,
    };
    live.current = session;
    const tap = target === 'livestream-tab'
      ? window.__ngheNhacTabAudioStream?.getAudioTracks().find((track) => track.readyState === 'live')
      : undefined;
    const ownsStream = !tap;
    const standaloneMic = target === 'offline-mic' && !latest.current.inVoice;
    let started = false;
    try {
      const stream = tap ? new MediaStream([tap]) : target === 'livestream-tab'
        ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
        : await navigator.mediaDevices.getUserMedia({ audio: true });
      const audio = stream.getAudioTracks().find((track) => track.readyState === 'live');
      const closeTracks = (waitBeforeSettle?: Promise<void>) => {
        if (!ownsStream) return;
        for (const track of stream.getTracks()) track.stop();
        if (standaloneMic) {
          void recoverPlatformAudioAfterVoiceExit({
            waitBeforeSettle, isStillInVoice: () => latest.current.inVoice,
          });
        }
      };
      if (live.current !== session) {
        closeTracks();
        return;
      }
      if (!audio) {
        closeTracks();
        if (target === 'livestream-tab') setNoTabAudio(true);
        return;
      }
      if (ownsStream) for (const video of stream.getVideoTracks()) video.stop();
      session.release = async () => closeTracks();
      const model = downloadOfflineModel();
      const lang = latest.current.lang;
      const eligible = () => !session.discard && !latest.current.isSleeping &&
        (target !== 'offline-mic' || !latest.current.inVoice || !latest.current.isMuted);
      const recorder = startMediaStreamPcm16kCapture(new MediaStream([audio]), {
        onChunk: (chunk) => {
          if (!eligible()) return;
          session.pending = session.pending.then(async () => {
            const ack = await session.started;
            if (ack?.ok === false || !(await model) || !eligible()) return;
            const text = await offlineWhisperEngine.transcribePcm16k({ ...chunk, lang });
            if (text && eligible()) {
              await latest.current.onTranscriptEntry(target === 'livestream-tab'
                ? { text, source: 'livestream', speakerName: '📺 Live Stream' }
                : { text, source: 'offline-mic' });
            }
          }).catch(() => {
            if (mounted.current && eligible()) setCaptureNotice('Không thể chép lời đoạn âm thanh này.');
          });
        },
      });
      const ended = () => {
        if (live.current !== session) return;
        void stopCapture().then(() => latest.current.onStop());
      };
      audio.addEventListener('ended', ended);
      session.release = async () => {
        audio.removeEventListener('ended', ended);
        const closed = recorder.stop().catch(() => {});
        closeTracks(closed);
        await closed;
      };
      session.started = model.then((ready) => {
        if (!ready || live.current !== session) return { ok: false };
        if (startMeeting && !latest.current.isRecording) return latest.current.onStart();
      });
      if ((await session.started)?.ok === false || live.current !== session) return;
      started = true;
      setActiveMode(target);
    } catch (error) {
      if (live.current !== session) return;
      const cancelled = error instanceof Error && ['NotAllowedError', 'AbortError'].includes(error.name);
      if (!cancelled || target === 'offline-mic') {
        setCaptureNotice(target === 'livestream-tab' ? 'Không thể lấy âm thanh từ Tab.' : 'Không thể mở mic. Hãy kiểm tra quyền truy cập mic.');
      }
    } finally {
      // A failed picker or model initialization must never keep a stream open.
      if (live.current === session && !started) {
        await stopCapture(true);
      }
    }
  }

  const speech = useVoiceMeetingRecorder({
    ...options,
    isRecording: options.isRecording && effectiveMode === 'voice-mic',
    onFinalTranscript: (text) => { void latest.current.onTranscriptEntry({ text, source: 'speech' }); },
    onNetworkError: () => setSpeechNetworkFailed(true),
  });

  useEffect(() => {
    mounted.current = true;
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      mounted.current = false;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      fileJob.current?.abort();
      void stopCapture(true);
    };
  }, []);

  useEffect(() => {
    if (options.isSleeping || (live.current?.mode === 'offline-mic' && options.inVoice && options.isMuted)) {
      void stopCapture(true);
    } else if (options.isRecording && effectiveMode === 'offline-mic' &&
      (options.inVoice || options.standalone || mode === 'offline-mic') && modelStatus === 'ready') {
      void startCapture('offline-mic', false);
    } else if (!options.isRecording && activeMode) {
      void stopCapture(true);
    }
  }, [options.isRecording, options.inVoice, options.isMuted, options.isSleeping, effectiveMode, modelStatus]);

  function selectMode(next: MeetingCaptureMode) {
    if (next === mode) return;
    void stopCapture();
    setNoTabAudio(false);
    setCaptureNotice(null);
    if (next === 'voice-mic') setSpeechNetworkFailed(false);
    setMode(next);
  }

  function start(next = effectiveMode) {
    if (next === 'offline-mic' && mode === 'voice-mic' && !latest.current.standalone &&
      (!latest.current.inVoice || modelStatus !== 'ready')) return latest.current.onStart();
    selectMode(next);
    if (next === 'voice-mic') return latest.current.onStart();
    return startCapture(next, true);
  }

  async function transcribeAudioVideoFile(file: File) {
    if (fileJob.current) return;
    const job = new AbortController();
    fileJob.current = job;
    const { lang } = latest.current;
    let added = false;
    setCaptureNotice(null);
    setFileProgress({ fileName: file.name, current: 0, total: 0, percent: 0 });
    try {
      if (!(await downloadOfflineModel()) || job.signal.aborted) return;
      const { chunks } = await decodeMediaFileToPcm16kChunks(file);
      for (const [index, chunk] of chunks.entries()) {
        if (job.signal.aborted) return;
        const text = await offlineWhisperEngine.transcribePcm16k({ ...chunk, lang });
        if (job.signal.aborted) return;
        if (text) {
          const ack = await latest.current.onTranscriptEntry({
            text, source: 'file', speakerName: '📁 ' + file.name.slice(0, 48),
          });
          added ||= ack?.ok !== false;
        }
        if (job.signal.aborted) return;
        const current = index + 1;
        setFileProgress({
          fileName: file.name, current, total: chunks.length,
          percent: Math.round(100 * current / chunks.length),
        });
      }
      if (added) await latest.current.onAutoGenerateMinutes();
      else setCaptureNotice('Không tìm thấy lời nói trong file này.');
    } catch {
      if (!job.signal.aborted) setCaptureNotice('Không thể chép lời file này. Hãy thử một file âm thanh khác.');
    } finally {
      fileJob.current = null;
      if (!job.signal.aborted) setFileProgress(null);
    }
  }

  return {
    ...speech,
    degradedNotice: options.isRecording && options.inVoice && mode === 'voice-mic' && !speechSupported &&
      modelStatus !== 'ready' ? SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE : speech.degradedNotice,
    mode, activeMode, canCaptureTab, online, noTabAudio, captureNotice,
    modelStatus, modelProgressPct, modelError, downloadOfflineModel, fileProgress,
    selectMode, start, stopCapture, transcribeAudioVideoFile,
  };
}

export type MeetingCaptureControls = ReturnType<typeof useMultiSourceMeetingCapture>;
