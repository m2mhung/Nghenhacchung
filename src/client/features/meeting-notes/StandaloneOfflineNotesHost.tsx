import React, { useEffect, useRef, useState } from 'react';
import {
  applyMeetingClear, applyMeetingEntryAdd, applyMeetingGenerate, applyMeetingMinutesUpdate,
  applyMeetingStart, applyMeetingStop, createDefaultRoomMeetingNotes,
} from '../../../shared/meetingMinutesEngine.js';
import type { MeetingActionAck, MeetingSpeechLang, RoomMeetingNotesState } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
import { MeetingMinutesModal } from './MeetingMinutesModal.js';
import { loadOfflineMeetingNotes, saveOfflineMeetingNotes, STANDALONE_OFFLINE_SESSION_KEY } from './offlineNotesStore.js';
import { useMultiSourceMeetingCapture } from './useMultiSourceMeetingCapture.js';

const localUser = { userId: 'local', nickname: 'Bạn' };
const title = 'Ghi chú Offline & Live Stream';

export function StandaloneOfflineNotesHost({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [notes, setNotes] = useState(() => createDefaultRoomMeetingNotes(title));
  const [lang, setLang] = useState<MeetingSpeechLang>('vi-VN');
  const [hydrated, setHydrated] = useState(false);
  const current = useRef(notes);
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void loadOfflineMeetingNotes(STANDALONE_OFFLINE_SESSION_KEY, title).then((saved) => {
      if (cancelled) return;
      if (saved) {
        current.current = { ...saved, isRecording: false };
        setNotes(current.current);
        setLang(saved.lang);
      }
      setHydrated(true);
    });
    return () => { cancelled = true; };
  }, []);

  function commit(result: { ok: true; meetingNotes: RoomMeetingNotesState } | { ok: false; error: string }): MeetingActionAck {
    if (!result.ok) return result;
    current.current = result.meetingNotes;
    setNotes(result.meetingNotes);
    void saveOfflineMeetingNotes(result.meetingNotes).catch(() => setStorageError(true));
    return result;
  }

  const start = async (nextLang = lang) => commit(applyMeetingStart(current.current, localUser, { lang: nextLang }));
  const stop = async (autoGenerate = true) => commit(applyMeetingStop(current.current, localUser, [], { autoGenerate }));
  const generate = async () => commit(applyMeetingGenerate(current.current, localUser, []));
  const update: React.ComponentProps<typeof MeetingMinutesModal>['onUpdateMinutes'] =
    async (patch) => commit(applyMeetingMinutesUpdate(current.current, localUser, patch));
  const addEntry: React.ComponentProps<typeof MeetingMinutesModal>['onAddManualNote'] =
    async (entry) => commit(applyMeetingEntryAdd(current.current, localUser, entry));
  const capture = useMultiSourceMeetingCapture({
    standalone: true, isRecording: notes.isRecording, lang, inVoice: false, isMuted: false,
    isSleeping: false, onStart: start, onStop: stop, onTranscriptEntry: addEntry,
    onAutoGenerateMinutes: generate,
  });

  async function stopRecording(autoGenerate = true) {
    await capture.stopCapture();
    return stop(autoGenerate);
  }

  return <MeetingMinutesModal
    open={open && hydrated}
    standalone
    capture={capture}
    onClose={() => {
      void capture.stopCapture().then(() => {
        if (current.current.isRecording) stop();
      });
      onClose();
    }}
    roomId={null}
    roomName={t(title)}
    participants={[]}
    meetingNotes={notes}
    selectedLang={lang}
    onChangeLang={(nextLang) => {
      setLang(nextLang);
      if (notes.isRecording) start(nextLang);
    }}
    interimText={capture.interimText}
    degradedNotice={storageError ? t('Không thể lưu ghi chú trên thiết bị này.') : capture.degradedNotice}
    localSpeakerName={t('Bạn')}
    onStartRecording={() => capture.start()}
    onStopRecording={stopRecording}
    onAddManualNote={addEntry}
    onGenerateMinutes={generate}
    onUpdateMinutes={update}
    onClearNotes={async () => {
      await capture.stopCapture(true);
      return commit(applyMeetingClear(current.current, localUser, title));
    }}
  />;
}
