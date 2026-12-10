import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, RefreshCw, Trash2, X } from 'lucide-react';
import {
  cloneRoomMeetingNotes,
  formatMeetingMinutesMarkdown,
  getMeetingSourceBadgeLabelVi,
} from '../../../shared/meetingMinutesEngine.js';
import type {
  MeetingActionAck,
  MeetingEntryAddPayload,
  MeetingMinutesUpdatePayload,
  MeetingSpeechLang,
  MeetingTaskItem,
  MeetingTaskStatus,
  Participant,
  RoomMeetingNotesState,
} from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
import type { MeetingCaptureControls } from './useMultiSourceMeetingCapture.js';
import { MeetingCaptureBar } from './MeetingCaptureBar.js';

export type MeetingModalTab = 'minutes' | 'transcript';

export interface MeetingMinutesModalProps {
  open: boolean;
  standalone?: boolean;
  capture?: MeetingCaptureControls;
  initialTab?: MeetingModalTab;
  onClose: () => void;
  roomId: string | null;
  roomName?: string;
  participants: Participant[];
  meetingNotes: RoomMeetingNotesState;
  selectedLang: MeetingSpeechLang;
  onChangeLang: (lang: MeetingSpeechLang) => void;
  interimText: string;
  degradedNotice: string | null;
  localSpeakerName: string;
  onStartRecording: (lang?: MeetingSpeechLang) => Promise<MeetingActionAck | void> | void;
  onStopRecording: (autoGenerate?: boolean) => Promise<MeetingActionAck | void> | void;
  onAddManualNote: (payload: MeetingEntryAddPayload) => Promise<MeetingActionAck | void> | void;
  onGenerateMinutes: () => Promise<MeetingActionAck | void> | void;
  onUpdateMinutes: (patch: MeetingMinutesUpdatePayload) => Promise<MeetingActionAck | void> | void;
  onClearNotes: () => Promise<MeetingActionAck | void> | void;
}

const TYPING_SYNC_DEBOUNCE_MS = 350;
const UNASSIGNED_LABEL_VI = 'Chưa phân công';

function formatHhMmSs(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function parseMultilinePoints(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}

function createClientTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `task-${crypto.randomUUID()}`;
  }
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeTasksForSync(tasks: MeetingTaskItem[]): MeetingTaskItem[] {
  return tasks.map((task, idx) => ({
    ...task,
    title: task.title.trim() || `${t('Nhiệm vụ')} ${idx + 1}`,
    assignee: task.assignee.trim() || UNASSIGNED_LABEL_VI,
    dueDate: task.dueDate.trim(),
  }));
}

export function MeetingMinutesModal({
  open,
  standalone,
  capture,
  initialTab = 'minutes',
  onClose,
  roomId,
  roomName,
  participants,
  meetingNotes,
  selectedLang,
  onChangeLang,
  interimText,
  degradedNotice,
  localSpeakerName,
  onStartRecording,
  onStopRecording,
  onAddManualNote,
  onGenerateMinutes,
  onUpdateMinutes,
  onClearNotes,
}: MeetingMinutesModalProps): React.ReactElement | null {
  const [activeTab, setActiveTab] = useState<MeetingModalTab>(initialTab);
  const [draftTitle, setDraftTitle] = useState<string>(meetingNotes.minutes.title);
  const [draftSummary, setDraftSummary] = useState<string>(meetingNotes.minutes.summary);
  const [draftDiscussion, setDraftDiscussion] = useState<string>(() =>
    meetingNotes.minutes.discussionPoints.join('\n')
  );
  const [draftDecisions, setDraftDecisions] = useState<string>(() =>
    meetingNotes.minutes.decisions.join('\n')
  );
  const [draftTasks, setDraftTasks] = useState<MeetingTaskItem[]>(meetingNotes.minutes.tasks);

  const [manualNoteText, setManualNoteText] = useState<string>('');
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);

  const focusedSectionRef = useRef<
    'title' | 'summary' | 'discussion' | 'decisions' | 'tasks' | null
  >(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<MeetingMinutesUpdatePayload | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const prevOpenRef = useRef<boolean>(false);

  // Switch to requested initialTab each time the modal opens
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setActiveTab(initialTab);
      focusedSectionRef.current = null;
    }
    prevOpenRef.current = open;
  }, [open, initialTab]);

  // Also switch tab when initialTab changes while already open (e.g. clicking Stop & Generate)
  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [initialTab, open]);

  // Keep local drafts synchronized with authoritative room minutes without clobbering active typing
  useEffect(() => {
    const mins = meetingNotes.minutes;
    if (focusedSectionRef.current !== 'title') {
      setDraftTitle(mins.title);
    }
    if (focusedSectionRef.current !== 'summary') {
      setDraftSummary(mins.summary);
    }
    if (focusedSectionRef.current !== 'discussion') {
      setDraftDiscussion(mins.discussionPoints.join('\n'));
    }
    if (focusedSectionRef.current !== 'decisions') {
      setDraftDecisions(mins.decisions.join('\n'));
    }
    if (focusedSectionRef.current !== 'tasks') {
      setDraftTasks(mins.tasks);
    }
  }, [meetingNotes.minutes]);

  const flushPendingMinutesPatch = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const patch = pendingPatchRef.current;
    if (patch) {
      pendingPatchRef.current = null;
      void onUpdateMinutes(patch);
    }
  }, [onUpdateMinutes]);

  const scheduleDebouncedMinutesPatch = useCallback(
    (patch: MeetingMinutesUpdatePayload) => {
      pendingPatchRef.current = {
        ...(pendingPatchRef.current ?? {}),
        ...patch,
      };
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        const toSend = pendingPatchRef.current;
        pendingPatchRef.current = null;
        if (toSend) {
          void onUpdateMinutes(toSend);
        }
      }, TYPING_SYNC_DEBOUNCE_MS);
    },
    [onUpdateMinutes]
  );

  const commitImmediateMinutesPatch = useCallback(
    (patch: MeetingMinutesUpdatePayload) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const merged: MeetingMinutesUpdatePayload = {
        ...(pendingPatchRef.current ?? {}),
        ...patch,
      };
      pendingPatchRef.current = null;
      void onUpdateMinutes(merged);
    },
    [onUpdateMinutes]
  );

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        flushPendingMinutesPatch();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, flushPendingMinutesPatch, onClose]);

  const participantNicknames = useMemo(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const p of participants) {
      const clean = p?.nickname?.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        names.push(clean);
      }
    }
    return names;
  }, [participants]);

  const buildLiveExportState = useCallback((): RoomMeetingNotesState => {
    const base = cloneRoomMeetingNotes(meetingNotes, roomName);
    return {
      ...base,
      minutes: {
        ...base.minutes,
        title: draftTitle.trim() || base.minutes.title,
        summary: draftSummary.trim(),
        discussionPoints: parseMultilinePoints(draftDiscussion),
        decisions: parseMultilinePoints(draftDecisions),
        tasks: sanitizeTasksForSync(draftTasks),
      },
    };
  }, [
    meetingNotes,
    roomName,
    draftTitle,
    draftSummary,
    draftDiscussion,
    draftDecisions,
    draftTasks,
  ]);

  const handleCopyMarkdown = async () => {
    flushPendingMinutesPatch();
    const markdown = formatMeetingMinutesMarkdown(buildLiveExportState(), {
      roomId: roomId ?? undefined,
      roomName,
    });

    let copiedViaClipboard = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(markdown);
        copiedViaClipboard = true;
      }
    } catch {
      copiedViaClipboard = false;
    }

    if (!copiedViaClipboard && typeof document !== 'undefined') {
      try {
        const helper = document.createElement('textarea');
        helper.value = markdown;
        helper.setAttribute('readonly', 'true');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand?.('copy');
        document.body.removeChild(helper);
      } catch {
        // ignore fallback copy errors in synthetic environments
      }
    }

    setCopiedFeedback(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedFeedback(false);
      copiedTimerRef.current = null;
    }, 2400);
  };

  const handleDownloadMarkdown = () => {
    flushPendingMinutesPatch();
    const markdown = formatMeetingMinutesMarkdown(buildLiveExportState(), {
      roomId: roomId ?? undefined,
      roomName,
    });
    const safeRoomSlug = (roomId || 'phong-hop').replace(/[^a-zA-Z0-9_-]/g, '-');
    const filename = `bien-ban-hop-${safeRoomSlug}.md`;

    try {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore revoke errors
        }
      }, 1000);
    } catch {
      // ignore download errors in non-browser unit environments
    }
  };

  const handleAddTask = () => {
    const newTask: MeetingTaskItem = {
      id: createClientTaskId(),
      title: 'Nhiệm vụ mới',
      assignee: UNASSIGNED_LABEL_VI,
      dueDate: '',
      status: 'todo',
    };
    const nextTasks = [...draftTasks, newTask];
    setDraftTasks(nextTasks);
    commitImmediateMinutesPatch({ tasks: sanitizeTasksForSync(nextTasks) });
  };

  const handleDeleteTask = (idx: number) => {
    const nextTasks = draftTasks.filter((_, i) => i !== idx);
    setDraftTasks(nextTasks);
    commitImmediateMinutesPatch({ tasks: sanitizeTasksForSync(nextTasks) });
  };

  const handleTaskFieldTyping = (
    idx: number,
    patchField: Partial<Pick<MeetingTaskItem, 'title' | 'assignee' | 'dueDate'>>
  ) => {
    const nextTasks = draftTasks.map((item, i) => (i === idx ? { ...item, ...patchField } : item));
    setDraftTasks(nextTasks);
    // Avoid sending transient empty title mid-keystroke so server never strips the active task row
    const hasEmptyTitle = nextTasks.some((item) => !item.title.trim());
    if (!hasEmptyTitle) {
      scheduleDebouncedMinutesPatch({ tasks: sanitizeTasksForSync(nextTasks) });
    }
  };

  const handleTaskImmediateSelect = (
    idx: number,
    patchField: Partial<Pick<MeetingTaskItem, 'assignee' | 'status'>>
  ) => {
    const nextTasks = draftTasks.map((item, i) => (i === idx ? { ...item, ...patchField } : item));
    setDraftTasks(nextTasks);
    commitImmediateMinutesPatch({ tasks: sanitizeTasksForSync(nextTasks) });
  };

  const handleSubmitManualNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualNoteText.trim();
    if (!clean) return;
    setManualNoteText('');
    await onAddManualNote({
      text: clean,
      source: 'manual',
    });
  };

  const handleModalToggleRecord = async () => {
    if (meetingNotes.isRecording) {
      focusedSectionRef.current = null;
      await onStopRecording(true);
      setActiveTab('minutes');
    } else {
      await onStartRecording(selectedLang);
    }
  };

  const handleGenerateClick = async () => {
    flushPendingMinutesPatch();
    focusedSectionRef.current = null;
    await onGenerateMinutes();
    setActiveTab('minutes');
  };

  const handleClearClick = async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingPatchRef.current = null;
    focusedSectionRef.current = null;
    await onClearNotes();
  };

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const { isRecording, entries } = meetingNotes;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-slate-950/80 px-2.5 py-2.5 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          flushPendingMinutesPatch();
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('Biên bản họp & Phân giao nhiệm vụ')}
        data-testid="meeting-minutes-modal"
        className="flex max-h-[calc(100dvh-1.25rem)] w-full max-w-3xl min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900 text-slate-100 shadow-2xl sm:max-h-[88dvh]"
      >
        {/* Top Modal Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/85 px-3.5 py-2.5 sm:px-5 sm:py-3">
          <div className="flex min-w-0 items-center gap-2">
            {isRecording && (
              <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-85" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
              </span>
            )}
            <h2 className="truncate text-sm font-bold text-white sm:text-base">
              {t('Biên bản họp & Phân giao nhiệm vụ')}
            </h2>
          </div>

          <button
            type="button"
            data-testid="meeting-modal-close-btn"
            aria-label={t('Đóng hộp thoại biên bản họp')}
            onClick={() => {
              flushPendingMinutesPatch();
              onClose();
            }}
            className="inline-flex h-10 w-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border border-slate-700/90 bg-slate-900 text-slate-200 transition hover:border-slate-600 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Toolbar (Start/Stop, Language, Generate, Copy MD, Download .md, Clear) */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800/90 bg-slate-900/95 px-3 py-2 sm:gap-2 sm:px-5">
          <button
            type="button"
            data-testid="modal-meeting-record-btn"
            onClick={() => void handleModalToggleRecord()}
            className={`inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              isRecording
                ? 'border-rose-400/60 bg-rose-600 text-white hover:bg-rose-700'
                : 'border-emerald-500/50 bg-emerald-700 text-white hover:bg-emerald-600'
            }`}
          >
            <span>
              {isRecording ? t('⏹ Dừng ghi & Lập biên bản') : t('📝 Ghi biên bản')}
            </span>
          </button>

          <select
            data-testid="meeting-lang-select"
            aria-label={t('Ngôn ngữ nhận diện giọng nói')}
            value={selectedLang}
            onChange={(e) => {
              const next = e.target.value === 'en-US' ? 'en-US' : 'vi-VN';
              onChangeLang(next);
            }}
            className="min-h-[40px] min-w-0 cursor-pointer rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-indigo-400"
          >
            <option value="vi-VN">Tiếng Việt (vi-VN)</option>
            <option value="en-US">English (en-US)</option>
          </select>

          <button
            type="button"
            data-testid="meeting-generate-btn"
            disabled={entries.length === 0}
            onClick={() => void handleGenerateClick()}
            className="inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-indigo-400/50 bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>{t('✨ Sắp xếp & Giao việc')}</span>
          </button>

          <button
            type="button"
            data-testid="meeting-copy-md-btn"
            onClick={() => void handleCopyMarkdown()}
            className="inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-indigo-400/60"
          >
            {copiedFeedback ? (
              <span
                data-testid="meeting-copied-badge"
                className="inline-flex items-center gap-1 text-emerald-300"
              >
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span>{t('Đã sao chép!')}</span>
              </span>
            ) : (
              <span>{t('📋 Sao chép Markdown')}</span>
            )}
          </button>

          <button
            type="button"
            data-testid="meeting-export-md-btn"
            onClick={handleDownloadMarkdown}
            className="inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-indigo-400/60"
          >
            <span>{t('⬇ Tải biên bản (.md)')}</span>
          </button>

          <button
            type="button"
            data-testid="meeting-clear-btn"
            onClick={() => void handleClearClick()}
            className="inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1 rounded-xl border border-slate-700/90 bg-slate-950/90 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-200"
          >
            <RefreshCw className="h-3 w-3 shrink-0" />
            <span>{t('Xoá làm mới')}</span>
          </button>
        </div>

        {capture && <MeetingCaptureBar capture={capture} standalone={standalone} isRecording={isRecording} />}

        {/* Degraded Speech Fallback Notice (if browser lacks or restricts Web Speech) */}
        {degradedNotice && (
          <div
            data-testid="modal-speech-degraded-notice"
            className="shrink-0 border-b border-amber-500/35 bg-amber-950/60 px-3.5 py-2 text-[11px] leading-relaxed text-amber-100 sm:px-5"
          >
            {t(degradedNotice)}
          </div>
        )}

        {/* 2 Segmented Views */}
        <div
          role="tablist"
          aria-label={t('Chế độ xem biên bản họp')}
          className="grid shrink-0 grid-cols-2 gap-1.5 border-b border-slate-800 bg-slate-950/60 px-3 py-2 sm:px-5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'minutes'}
            data-testid="meeting-tab-minutes"
            onClick={() => setActiveTab('minutes')}
            className={`inline-flex min-h-[40px] min-w-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'minutes'
                ? 'border-indigo-400/60 bg-indigo-600 text-white shadow-sm'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <span className="truncate">{t('📋 Biên bản & Giao việc')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'transcript'}
            data-testid="meeting-tab-transcript"
            onClick={() => setActiveTab('transcript')}
            className={`inline-flex min-h-[40px] min-w-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
              activeTab === 'transcript'
                ? 'border-indigo-400/60 bg-indigo-600 text-white shadow-sm'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <span className="truncate">{`${t('🎙 Nhật ký trao đổi')} (${entries.length})`}</span>
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-3 sm:px-5 sm:py-4">
          {activeTab === 'minutes' ? (
            <div className="flex min-w-0 flex-col gap-3.5">
              {/* Editable Meeting Title */}
              <div className="flex min-w-0 flex-col gap-1">
                <label
                  htmlFor="minutes-title-input"
                  className="text-xs font-semibold text-slate-200"
                >
                  {t('Tiêu đề biên bản')}
                </label>
                <input
                  id="minutes-title-input"
                  data-testid="minutes-title-input"
                  type="text"
                  maxLength={140}
                  value={draftTitle}
                  onFocus={() => {
                    focusedSectionRef.current = 'title';
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDraftTitle(val);
                    scheduleDebouncedMinutesPatch({ title: val });
                  }}
                  onBlur={() => {
                    focusedSectionRef.current = null;
                    flushPendingMinutesPatch();
                  }}
                  placeholder={t('Biên bản họp & Phân giao nhiệm vụ')}
                  className="min-h-[40px] w-full min-w-0 rounded-xl border border-slate-700/90 bg-slate-950/90 px-3 py-2 text-xs font-semibold text-white outline-none focus:border-indigo-400"
                />
              </div>

              {/* 1. Summary */}
              <div className="flex min-w-0 flex-col gap-1">
                <label
                  htmlFor="minutes-summary-input"
                  className="text-xs font-semibold text-slate-200"
                >
                  {t('1. Tóm tắt cuộc họp')}
                </label>
                <textarea
                  id="minutes-summary-input"
                  data-testid="minutes-summary-input"
                  rows={2}
                  value={draftSummary}
                  onFocus={() => {
                    focusedSectionRef.current = 'summary';
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDraftSummary(val);
                    scheduleDebouncedMinutesPatch({ summary: val });
                  }}
                  onBlur={() => {
                    focusedSectionRef.current = null;
                    flushPendingMinutesPatch();
                  }}
                  placeholder={t('Tóm tắt nhanh nội dung, thành viên tham gia và kết quả cuộc họp...')}
                  className="w-full min-w-0 rounded-xl border border-slate-700/90 bg-slate-950/90 px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-indigo-400"
                />
              </div>

              {/* 2. Discussion Points & 3. Decisions */}
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="minutes-discussion-input"
                    className="text-xs font-semibold text-slate-200"
                  >
                    {t('2. Nội dung trao đổi chính')}
                  </label>
                  <textarea
                    id="minutes-discussion-input"
                    data-testid="minutes-discussion-input"
                    rows={3}
                    value={draftDiscussion}
                    onFocus={() => {
                      focusedSectionRef.current = 'discussion';
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftDiscussion(val);
                      scheduleDebouncedMinutesPatch({
                        discussionPoints: parseMultilinePoints(val),
                      });
                    }}
                    onBlur={() => {
                      focusedSectionRef.current = null;
                      flushPendingMinutesPatch();
                    }}
                    placeholder={t('Mỗi ý trao đổi chính trên 1 dòng...')}
                    className="w-full min-w-0 rounded-xl border border-slate-700/90 bg-slate-950/90 px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-indigo-400"
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="minutes-decisions-input"
                    className="text-xs font-semibold text-slate-200"
                  >
                    {t('3. Quyết định & Thống nhất')}
                  </label>
                  <textarea
                    id="minutes-decisions-input"
                    data-testid="minutes-decisions-input"
                    rows={3}
                    value={draftDecisions}
                    onFocus={() => {
                      focusedSectionRef.current = 'decisions';
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftDecisions(val);
                      scheduleDebouncedMinutesPatch({
                        decisions: parseMultilinePoints(val),
                      });
                    }}
                    onBlur={() => {
                      focusedSectionRef.current = null;
                      flushPendingMinutesPatch();
                    }}
                    placeholder={t('Mỗi quyết định đã chốt trên 1 dòng...')}
                    className="w-full min-w-0 rounded-xl border border-slate-700/90 bg-slate-950/90 px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-indigo-400"
                  />
                </div>
              </div>

              {/* 4. Task Assignment Table */}
              <div
                data-testid="minutes-task-table"
                className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-slate-800 bg-slate-950/55 p-3"
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">
                    {`${t('4. Bảng phân giao nhiệm vụ')} (${draftTasks.length})`}
                  </span>
                  <button
                    type="button"
                    data-testid="minutes-add-task-btn"
                    onClick={handleAddTask}
                    className="inline-flex min-h-[36px] shrink-0 cursor-pointer touch-manipulation items-center gap-1 rounded-xl border border-indigo-400/50 bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                  >
                    <span>{t('+ Thêm nhiệm vụ')}</span>
                  </button>
                </div>

                {draftTasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 px-3 py-3 text-center text-xs text-slate-400">
                    {t(
                      'Chưa có nhiệm vụ phân giao. Hãy nói "Giao cho <Tên>..." hoặc nhấn "+ Thêm nhiệm vụ".'
                    )}
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-2.5">
                    {draftTasks.map((task, idx) => {
                      const currentAssignee = task.assignee.trim() || UNASSIGNED_LABEL_VI;
                      const assigneeOptions: string[] = [UNASSIGNED_LABEL_VI];
                      for (const nick of participantNicknames) {
                        if (!assigneeOptions.includes(nick)) {
                          assigneeOptions.push(nick);
                        }
                      }
                      if (!assigneeOptions.includes(currentAssignee)) {
                        assigneeOptions.push(currentAssignee);
                      }

                      return (
                        <div
                          key={task.id || `task-${idx}`}
                          data-testid={`task-row-${idx}`}
                          className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-800/90 bg-slate-900/90 p-2.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-indigo-500/20 font-mono text-[11px] font-bold text-indigo-200">
                              {idx + 1}
                            </span>
                            <input
                              type="text"
                              data-testid={`task-title-input-${idx}`}
                              aria-label={`${t('Mô tả nhiệm vụ')} ${idx + 1}`}
                              value={task.title}
                              onFocus={() => {
                                focusedSectionRef.current = 'tasks';
                              }}
                              onChange={(e) =>
                                handleTaskFieldTyping(idx, { title: e.target.value })
                              }
                              onBlur={() => {
                                focusedSectionRef.current = null;
                                if (!task.title.trim()) {
                                  const repaired = draftTasks.map((item, i) =>
                                    i === idx
                                      ? { ...item, title: `${t('Nhiệm vụ')} ${idx + 1}` }
                                      : item
                                  );
                                  setDraftTasks(repaired);
                                  commitImmediateMinutesPatch({
                                    tasks: sanitizeTasksForSync(repaired),
                                  });
                                } else {
                                  flushPendingMinutesPatch();
                                }
                              }}
                              placeholder={t('Nhập đầu việc cần thực hiện...')}
                              className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-white outline-none focus:border-indigo-400"
                            />
                            <button
                              type="button"
                              data-testid={`task-delete-btn-${idx}`}
                              aria-label={`${t('Xoá nhiệm vụ')} ${idx + 1}`}
                              onClick={() => handleDeleteTask(idx)}
                              className="inline-flex h-10 w-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-lg border border-slate-700/80 bg-slate-950 text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
                            {/* Assignee quick-pick select + custom editable input */}
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="text-[11px] font-medium text-slate-400">
                                {t('Người phụ trách')}
                              </span>
                              <div className="flex min-w-0 flex-col gap-1.5">
                                <select
                                  data-testid={`task-assignee-select-${idx}`}
                                  aria-label={`${t('Chọn nhanh người phụ trách nhiệm vụ')} ${idx + 1}`}
                                  value={currentAssignee}
                                  onChange={(e) =>
                                    handleTaskImmediateSelect(idx, { assignee: e.target.value })
                                  }
                                  className="min-h-[36px] w-full min-w-0 cursor-pointer rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-amber-200 outline-none focus:border-indigo-400"
                                >
                                  {assigneeOptions.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="text"
                                  data-testid={`task-assignee-input-${idx}`}
                                  aria-label={`${t('Tên người phụ trách nhiệm vụ')} ${idx + 1}`}
                                  value={task.assignee}
                                  onFocus={() => {
                                    focusedSectionRef.current = 'tasks';
                                  }}
                                  onChange={(e) =>
                                    handleTaskFieldTyping(idx, { assignee: e.target.value })
                                  }
                                  onBlur={() => {
                                    focusedSectionRef.current = null;
                                    flushPendingMinutesPatch();
                                  }}
                                  placeholder={t('Nhập tên người nhận việc...')}
                                  className="min-h-[34px] w-full min-w-0 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-xs text-slate-200 outline-none focus:border-indigo-400"
                                />
                              </div>
                            </div>

                            {/* Due date */}
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="text-[11px] font-medium text-slate-400">
                                {t('Hạn hoàn thành')}
                              </span>
                              <input
                                type="text"
                                data-testid={`task-due-input-${idx}`}
                                aria-label={`${t('Hạn hoàn thành nhiệm vụ')} ${idx + 1}`}
                                value={task.dueDate}
                                onFocus={() => {
                                  focusedSectionRef.current = 'tasks';
                                }}
                                onChange={(e) =>
                                  handleTaskFieldTyping(idx, { dueDate: e.target.value })
                                }
                                onBlur={() => {
                                  focusedSectionRef.current = null;
                                  flushPendingMinutesPatch();
                                }}
                                placeholder={t('VD: Thứ 6, 15/12...')}
                                className="min-h-[36px] w-full min-w-0 rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-400"
                              />
                            </div>

                            {/* Task status */}
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="text-[11px] font-medium text-slate-400">
                                {t('Trạng thái')}
                              </span>
                              <select
                                data-testid={`task-status-select-${idx}`}
                                aria-label={`${t('Trạng thái nhiệm vụ')} ${idx + 1}`}
                                value={task.status}
                                onChange={(e) => {
                                  const nextStatus: MeetingTaskStatus =
                                    e.target.value === 'in-progress' || e.target.value === 'done'
                                      ? e.target.value
                                      : 'todo';
                                  handleTaskImmediateSelect(idx, { status: nextStatus });
                                }}
                                className={`min-h-[36px] w-full min-w-0 cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold outline-none focus:border-indigo-400 ${
                                  task.status === 'done'
                                    ? 'border-emerald-500/50 bg-emerald-950/70 text-emerald-200'
                                    : task.status === 'in-progress'
                                      ? 'border-amber-500/50 bg-amber-950/70 text-amber-200'
                                      : 'border-slate-700/90 bg-slate-950 text-slate-200'
                                }`}
                              >
                                <option value="todo">{t('Chưa làm')}</option>
                                <option value="in-progress">{t('Đang làm')}</option>
                                <option value="done">{t('Hoàn thành')}</option>
                              </select>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Tab 2: Chronological Transcript Entries + Live Interim Speech */
            <div className="flex min-w-0 flex-col gap-2">
              {entries.length === 0 && !interimText ? (
                <div className="rounded-xl border border-dashed border-slate-800 px-4 py-6 text-center text-xs leading-relaxed text-slate-400">
                  {t(
                    'Chưa có lượt phát biểu hay ghi chú nào. Hãy nhấn "📝 Ghi biên bản" và trò chuyện qua Voice Chat hoặc gõ ghi chú nhanh bên dưới!'
                  )}
                </div>
              ) : (
                entries.map((entry) => (
                  <div
                    key={entry.id}
                    data-testid="transcript-entry-item"
                    className="flex min-w-0 flex-col gap-1 rounded-xl border border-slate-800/90 bg-slate-950/75 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatHhMmSs(entry.createdAt)}
                      </span>
                      <span className="max-w-[10rem] truncate rounded-md bg-indigo-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-200">
                        {entry.speakerName}
                      </span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          entry.source === 'manual'
                            ? 'bg-amber-500/15 text-amber-200'
                            : 'bg-emerald-500/15 text-emerald-200'
                        }`}
                      >
                        {t(getMeetingSourceBadgeLabelVi(entry.source))}
                      </span>
                    </div>
                    <p className="min-w-0 break-words leading-relaxed text-slate-100">
                      {entry.text}
                    </p>
                  </div>
                ))
              )}

              {interimText && (
                <div
                  data-testid="transcript-interim-preview"
                  className="flex min-w-0 items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-3 py-2 text-xs italic text-emerald-100"
                >
                  <span className="h-2 w-2 shrink-0 animate-ping rounded-full bg-emerald-400" />
                  <span className="min-w-0 break-words">
                    <strong>{localSpeakerName || t('Bạn')}:</strong> {interimText}…
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Always-Available Quick Manual Note Footer (works even when Web Speech API is unavailable) */}
        <form
          onSubmit={(e) => void handleSubmitManualNote(e)}
          className="flex shrink-0 items-center gap-2 border-t border-slate-800 bg-slate-950/90 px-3 py-2.5 sm:px-5"
        >
          <input
            type="text"
            data-testid="meeting-manual-note-input"
            maxLength={600}
            value={manualNoteText}
            onChange={(e) => setManualNoteText(e.target.value)}
            placeholder={t('Nhập ghi chú nhanh hoặc đầu việc (vd: Giao cho Lan kiểm tra UI trước thứ 6)...')}
            aria-label={t('Nhập ghi chú họp thủ công')}
            className="min-h-[40px] min-w-0 flex-1 rounded-xl border border-slate-700/90 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-400 outline-none focus:border-indigo-400"
          />
          <button
            type="submit"
            data-testid="meeting-manual-note-submit"
            disabled={!manualNoteText.trim()}
            className="inline-flex min-h-[40px] shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('Thêm ghi chú')}
          </button>
        </form>
      </div>
    </div>,
    document.body
  );
}

export default MeetingMinutesModal;
