import React, { useRef } from 'react';
import { t } from '../../i18n/index.js';
import type { MeetingCaptureControls, MeetingCaptureMode } from './useMultiSourceMeetingCapture.js';

const actionClass = 'min-h-[40px] rounded-xl border px-3 py-1.5 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-indigo-300 disabled:cursor-not-allowed disabled:opacity-60';
const neutralClass = 'border-slate-600 bg-slate-950 text-slate-100 hover:border-indigo-400';
const modes: Array<{ mode: MeetingCaptureMode; id: string; label: string }> = [
  { mode: 'voice-mic', id: 'voice', label: '🎙 Giọng nói' },
  { mode: 'livestream-tab', id: 'livestream', label: '📺 Tab / Live Stream' },
  { mode: 'offline-mic', id: 'offline-mic', label: '🎙 Mic Offline (AI)' },
];

export function MeetingCaptureNotice({ capture }: { capture: MeetingCaptureControls }) {
  if (capture.noTabAudio) {
    return <p role="status" data-testid="livestream-no-audio-notice" className="break-words text-xs text-amber-200">
      {t("Chưa có âm thanh từ Tab — hãy tích chọn 'Chia sẻ âm thanh tab' (Share tab audio) khi chọn cửa sổ Live Stream!")}
    </p>;
  }
  if (!capture.captureNotice && !capture.modelError) return null;
  return <p role="status" className="break-words text-xs text-amber-200">
    {t(capture.captureNotice ?? capture.modelError ?? '')}
  </p>;
}

export function MeetingCaptureBar({ capture, standalone, isRecording }: {
  capture: MeetingCaptureControls; standalone?: boolean; isRecording: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { modelStatus, modelProgressPct, fileProgress } = capture;

  return <section aria-label={t('Nguồn chép lời')} className="shrink-0 space-y-2 border-b border-slate-800 bg-slate-900 px-3 py-2 sm:px-5">
    <div className="flex flex-wrap items-center gap-1.5">
      {modes.filter(({ mode }) => (mode !== 'voice-mic' || !standalone) &&
        (mode !== 'livestream-tab' || capture.canCaptureTab)).map(({ mode, id, label }) => (
        <button
          key={mode}
          type="button"
          data-testid={`capture-mode-${id}`}
          aria-pressed={capture.mode === mode}
          onClick={() => mode === 'livestream-tab' || (mode === 'offline-mic' && isRecording)
            ? void capture.start(mode) : capture.selectMode(mode)}
          className={`${actionClass} ${capture.mode === mode ? 'border-indigo-400 bg-indigo-900 text-indigo-50' : neutralClass}`}
        >{t(label)}</button>
      ))}
      <button
        type="button"
        data-testid="meeting-file-upload-btn"
        disabled={Boolean(fileProgress)}
        onClick={() => input.current?.click()}
        className={`${actionClass} ${neutralClass}`}
      >{t('📁 Chép lời File Audio/Video')}</button>
      <input ref={input} type="file" hidden data-testid="meeting-file-input"
        accept="audio/*,video/*,.wav,.mp3,.m4a,.webm,.ogg,.mp4"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void capture.transcribeAudioVideoFile(file);
        }}
      />
    </div>
    {!capture.canCaptureTab && <p className="text-xs text-slate-300">
      {t('Dùng File Audio/Video trên thiết bị này, hoặc mở bằng trình duyệt máy tính để chép lời Tab.')}
    </p>}
    <div data-testid="offline-stt-model-bar" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-200">
      <span role="status" data-testid="offline-stt-status-badge" className={modelStatus === 'ready' ? 'text-emerald-300' : undefined}>
        {modelStatus === 'ready' ? t('AI Offline: Sẵn sàng ✅') :
          modelStatus === 'downloading' ? `${t('Đang tải gói AI Offline')}: ${modelProgressPct}%` :
          t('AI Offline (~40MB): Chưa tải')}
      </span>
      {modelStatus !== 'ready' && modelStatus !== 'downloading' && <button
        type="button" data-testid="offline-stt-download-btn" disabled={!capture.online}
        onClick={() => void capture.downloadOfflineModel()}
        className={`${actionClass} ${neutralClass}`}
      >{t('⬇ Tải gói Offline')}</button>}
      {(!capture.online || standalone) && <span className="text-indigo-200">
        {t('📴 Đang chạy Offline — tự lưu trên thiết bị')}
      </span>}
    </div>
    {fileProgress && <div data-testid="meeting-file-progress" className="min-w-0 text-xs text-slate-100">
      <div className="break-all" role="status">
        {`${t('Đang chép lời')} ${fileProgress.fileName}: ${fileProgress.current}/${fileProgress.total} ${t('đoạn')} (${fileProgress.percent}%)…`}
      </div>
      <progress className="w-full accent-indigo-400" aria-label={t('Tiến độ chép lời file')}
        value={fileProgress.percent} max={100} />
    </div>}
    <MeetingCaptureNotice capture={capture} />
  </section>;
}
