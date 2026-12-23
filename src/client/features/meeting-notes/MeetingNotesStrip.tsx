import React from 'react';
import type { RoomMeetingNotesState } from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
import { getCaptureStatusText } from './captureStatus.js';

export interface MeetingNotesStripProps {
  meetingNotes: RoomMeetingNotesState;
  /** In Voice Chat, or recording alone at their own request. */
  inVoice: boolean;
  isMuted: boolean;
  isListening: boolean;
  interimText: string;
  degradedNotice: string | null;
  localSpeakerName: string;
  isBusy?: boolean;
  livestreamActive?: boolean;
  offlineMicActive?: boolean;
  onRecordMyself?: () => void;
  onStartLivestream?: () => void;
  captureFeedback?: React.ReactNode;
  onStartRecording: () => void;
  onStopAndOpenMinutes: () => void;
  onOpenModal: () => void;
}

function formatHhMmSs(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function MeetingNotesStrip({
  meetingNotes,
  inVoice,
  isMuted,
  isListening,
  interimText,
  degradedNotice,
  localSpeakerName,
  isBusy = false,
  livestreamActive,
  offlineMicActive,
  onRecordMyself,
  onStartLivestream,
  captureFeedback,
  onStartRecording,
  onStopAndOpenMinutes,
  onOpenModal,
}: MeetingNotesStripProps): React.ReactElement {
  const { isRecording, lang, startedBy, entries, minutes } = meetingNotes;
  const entryCount = entries.length;
  const taskCount = minutes.tasks.length;
  const hasCounts = entryCount > 0 || taskCount > 0;
  const latestEntry = entryCount > 0 ? entries[entryCount - 1] : null;

  const captureStatusText = getCaptureStatusText({
    livestreamActive, offlineMicActive, usesOwnMic: inVoice, isMuted, isListening, degradedNotice, lang,
  });

  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-slate-800/80 pt-2.5">
      {/* Compact Meeting Notes Action Row (375px–1920px, >=40px touch targets, WCAG AA >=4.5:1) */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="meeting-record-toggle-btn"
          data-recording={isRecording ? 'true' : 'false'}
          disabled={isBusy}
          onClick={isRecording ? onStopAndOpenMinutes : onStartRecording}
          className={`inline-flex min-h-[40px] min-w-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
            isRecording
              ? 'w-full border-rose-400/60 bg-rose-600 text-white shadow-md shadow-rose-600/25 hover:bg-rose-700 sm:w-auto sm:flex-1'
              : 'min-w-[8.5rem] flex-1 border-indigo-500/45 bg-slate-900 text-slate-100 hover:border-indigo-400/70 hover:bg-slate-800'
          }`}
        >
          {isRecording ? (
            <>
              <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-80" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-white" />
              </span>
              <span className="truncate">{t('⏹ Dừng ghi & Lập biên bản')}</span>
            </>
          ) : (
            <span className="truncate">{t('📝 Ghi biên bản')}</span>
          )}
        </button>

        <button
          type="button"
          data-testid="meeting-open-modal-btn"
          onClick={onOpenModal}
          className={`inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-indigo-500/50 hover:bg-slate-800 ${
            isRecording ? 'w-full sm:w-auto sm:shrink-0' : 'shrink-0'
          }`}
        >
          <span>{t('📋 Biên bản')}</span>
          {hasCounts && (
            <span
              data-testid="meeting-counts-badge"
              className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white"
            >
              {`${entryCount} ${t('mục')} · ${taskCount} ${t('việc')}`}
            </span>
          )}
        </button>

        {onStartLivestream && !livestreamActive && (
          <button
            type="button"
            data-testid="meeting-livestream-record-btn"
            onClick={onStartLivestream}
            disabled={isBusy}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center whitespace-nowrap rounded-xl border border-indigo-400/60 bg-indigo-950 px-3 py-2 text-xs font-semibold text-indigo-100 hover:bg-indigo-900 focus-visible:outline-2 focus-visible:outline-indigo-300"
          >
            {t('📺 Ghi chú Tab / Live')}
          </button>
        )}
      </div>
      {captureFeedback}

      {/* Room-Wide Unmistakable Privacy Banner whenever recording is active */}
      {isRecording && (
        <div
          role="status"
          aria-live="polite"
          data-testid="meeting-recording-banner"
          className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-rose-500/50 bg-rose-950/75 px-3 py-2.5 text-xs text-rose-100 shadow-sm"
        >
          <div className="flex min-w-0 items-center gap-2 font-semibold text-white">
            <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-85" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
            </span>
            <span className="min-w-0 break-words leading-snug">
              {`${t('Đang ghi biên bản')} · ${t('Bắt đầu bởi')} ${startedBy || t('thành viên')}`}
            </span>
          </div>

          <div
            data-testid="meeting-local-capture-state"
            className="min-w-0 break-words text-[11px] leading-relaxed text-rose-100/95"
          >
            {captureStatusText}
          </div>
          {onRecordMyself && !inVoice && !livestreamActive && !offlineMicActive && (
            <button
              type="button"
              data-testid="meeting-record-myself-btn"
              onClick={onRecordMyself}
              className="min-h-[40px] cursor-pointer touch-manipulation self-start rounded-xl border border-rose-300/50 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 focus-visible:outline-2 focus-visible:outline-rose-200"
            >
              {t('🎙 Ghi lời tôi')}
            </button>
          )}

          {interimText ? (
            <div
              data-testid="meeting-banner-live-line"
              className="min-w-0 truncate rounded-lg border border-rose-400/30 bg-slate-950/70 px-2.5 py-1.5 text-[11px] italic text-amber-200"
            >
              {`${localSpeakerName || t('Bạn')}: ${interimText}…`}
            </div>
          ) : latestEntry ? (
            <div
              data-testid="meeting-banner-live-line"
              className="min-w-0 break-words rounded-lg border border-rose-400/25 bg-slate-950/70 px-2.5 py-1.5 text-[11px] text-slate-100"
            >
              <span className="font-mono text-rose-300">{`[${formatHhMmSs(latestEntry.createdAt)}]`}</span>{' '}
              <strong className="font-semibold text-amber-200">{latestEntry.speakerName}:</strong>{' '}
              <span>{latestEntry.text}</span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default MeetingNotesStrip;
