export const OPEN_MEETING_MINUTES_MODAL_EVENT = 'nnc:open-meeting-minutes-modal';

export {
  getSpeechRecognitionConstructor,
  SPEECH_LANG_UNSUPPORTED_NOTICE,
  SPEECH_MIC_BLOCKED_NOTICE,
  SPEECH_NO_MIC_NOTICE,
  SPEECH_NOTHING_HEARD_NOTICE,
  SPEECH_UNSUPPORTED_OR_BLOCKED_NOTICE,
  useVoiceMeetingRecorder,
  type UseVoiceMeetingRecorderOptions,
  type UseVoiceMeetingRecorderResult,
  type WebSpeechAlternativeLike,
  type WebSpeechErrorEventLike,
  type WebSpeechRecognitionConstructor,
  type WebSpeechRecognitionInstance,
  type WebSpeechResultEventLike,
  type WebSpeechResultLike,
  type WebSpeechResultListLike,
  type WindowWithWebSpeech,
} from './useVoiceMeetingRecorder.js';

export {
  MeetingNotesStrip,
  type MeetingNotesStripProps,
} from './MeetingNotesStrip.js';

export {
  MeetingMinutesModal,
  type MeetingMinutesModalProps,
  type MeetingModalTab,
} from './MeetingMinutesModal.js';

export * from './audioPcmChunker.js';
export * from './offlineNotesStore.js';
export {
  DEFAULT_OFFLINE_WHISPER_MODEL,
  OfflineWhisperEngine,
  offlineWhisperEngine,
  type OfflineSttMockAdapter,
} from './offlineWhisperEngine.js';
