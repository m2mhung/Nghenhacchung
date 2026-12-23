import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, Check, RefreshCw, Trash2, X } from 'lucide-react';
import {
  daysUntil,
  formatIsoDateVi,
  hasExplicitDate,
  resolveDueDateIso,
} from '../../../shared/meetingDueDate.js';
import {
  cloneRoomMeetingNotes,
  formatMeetingMinutesMarkdown,
  getMeetingSourceBadgeLabelVi,
  isUnassigned,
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
const CLEAR_CONFIRM_MS = 4000;
const NEAR_END_PX = 80;
const UNASSIGNED_LABEL_VI = 'Chưa phân công';

type TaskFields = Partial<Pick<MeetingTaskItem, 'title' | 'assignee' | 'dueDate' | 'status'>>;
type TaskField = keyof TaskFields;
type TextTaskField = Exclude<TaskField, 'status'>;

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

/** Takes the room's tasks but keeps the fields this person is still editing. */
function mergeRoomTasks(
  room: MeetingTaskItem[],
  local: MeetingTaskItem[],
  held: Map<string, Set<TaskField>>
): MeetingTaskItem[] {
  if (held.size === 0) return room;
  const heldTasks = new Map(local.filter(({ id }) => held.has(id)).map((task) => [task.id, task]));
  const merged = room.map((task) => {
    const mine = heldTasks.get(task.id);
    if (!mine) return task;
    heldTasks.delete(task.id);
    const kept = [...(held.get(task.id) ?? [])].map((field) => [field, mine[field]]);
    return { ...task, ...(Object.fromEntries(kept) as TaskFields) };
  });
  // What is left was just added here, or is being edited while someone else deleted it.
  return [...merged, ...heldTasks.values()];
}

function TaskDueBadge({ iso, done }: { iso: string; done: boolean }): React.ReactElement {
  const days = daysUntil(iso);
  const [label, color] = done
    ? ['', 'text-slate-400']
    : days < 0
      ? [t('Quá hạn {n} ngày', { n: -days }), 'font-semibold text-rose-300']
      : days === 0
        ? [t('Hạn hôm nay'), 'font-semibold text-amber-300']
        : [t('Còn {n} ngày', { n: days }), days <= 2 ? 'text-amber-200' : 'text-slate-300'];
  return (
    <span className={`text-[11px] ${color}`}>
      {[formatIsoDateVi(iso), label].filter(Boolean).join(' · ')}
    </span>
  );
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
  const [manualNoteError, setManualNoteError] = useState<string | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);

  const [confirmingClear, setConfirmingClear] = useState<boolean>(false);

  const editingRef = useRef<{ field: string; taskId?: string; typed: boolean } | null>(null);
  const unsentTaskFieldsRef = useRef(new Map<string, Set<TaskField>>());
  const roomMinutesRef = useRef(meetingNotes.minutes);
  roomMinutesRef.current = meetingNotes.minutes;
  const newTaskIdRef = useRef<string | null>(null);
  const taskTableRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<MeetingMinutesUpdatePayload | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const prevOpenRef = useRef<boolean>(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const followTranscriptRef = useRef<boolean>(true);

  // Switch to requested initialTab each time the modal opens
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setActiveTab(initialTab);
      setConfirmingClear(false);
      editingRef.current = null;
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
  const syncDraftsFromRoom = useCallback(() => {
    const mins = roomMinutesRef.current;
    const editing = editingRef.current;
    if (editing?.field !== 'title') setDraftTitle(mins.title);
    if (editing?.field !== 'summary') setDraftSummary(mins.summary);
    if (editing?.field !== 'discussion') setDraftDiscussion(mins.discussionPoints.join('\n'));
    if (editing?.field !== 'decisions') setDraftDecisions(mins.decisions.join('\n'));

    const held = new Map([...unsentTaskFieldsRef.current].map(([id, fields]) => [id, new Set(fields)]));
    if (editing?.taskId) {
      const field = editing.field.slice('task-'.length) as TaskField;
      held.set(editing.taskId, new Set(held.get(editing.taskId)).add(field));
    }
    setDraftTasks((local) => mergeRoomTasks(mins.tasks, local, held));
  }, []);

  useEffect(syncDraftsFromRoom, [meetingNotes.minutes, syncDraftsFromRoom]);

  const sendPendingMinutesPatch = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const patch = pendingPatchRef.current;
    pendingPatchRef.current = null;
    unsentTaskFieldsRef.current.clear();
    if (patch) void onUpdateMinutes(patch);
    return Boolean(patch);
  }, [onUpdateMinutes]);

  const queueMinutesPatch = useCallback((patch: MeetingMinutesUpdatePayload) => {
    const pending = pendingPatchRef.current;
    pendingPatchRef.current = { ...pending, ...patch };
    if (patch.touchedTaskIds) {
      pendingPatchRef.current.touchedTaskIds = [
        ...new Set([...(pending?.touchedTaskIds ?? []), ...patch.touchedTaskIds]),
      ];
    }
  }, []);

  const beginEdit = (field: string, taskId?: string) => {
    editingRef.current = { field, taskId, typed: false };
  };

  const endEdit = () => {
    const typed = editingRef.current?.typed;
    editingRef.current = null;
    // Room changes to the field were held back while it had focus; show them now.
    if (!sendPendingMinutesPatch() && !typed) syncDraftsFromRoom();
  };

  const scheduleDebouncedMinutesPatch = useCallback(
    (patch: MeetingMinutesUpdatePayload) => {
      if (editingRef.current) editingRef.current.typed = true;
      queueMinutesPatch(patch);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(sendPendingMinutesPatch, TYPING_SYNC_DEBOUNCE_MS);
    },
    [queueMinutesPatch, sendPendingMinutesPatch]
  );

  const commitImmediateMinutesPatch = useCallback(
    (patch: MeetingMinutesUpdatePayload) => {
      queueMinutesPatch(patch);
      sendPendingMinutesPatch();
    },
    [queueMinutesPatch, sendPendingMinutesPatch]
  );

  useEffect(() => {
    const id = newTaskIdRef.current;
    if (!id) return;
    newTaskIdRef.current = null;
    const input = taskTableRef.current?.querySelector<HTMLInputElement>(`[data-task-id="${id}"] input`);
    input?.focus();
    input?.select();
  }, [draftTasks]);

  useEffect(() => {
    if (!confirmingClear) return;
    const timer = window.setTimeout(() => setConfirmingClear(false), CLEAR_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirmingClear]);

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

  const closeModal = useCallback(() => {
    // Removing a focused field fires no blur, which is what finishes the edit.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    sendPendingMinutesPatch();
    onClose();
  }, [sendPendingMinutesPatch, onClose]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closeModal]);

  // Follow the conversation, unless the reader has scrolled up to an earlier line.
  useEffect(() => {
    followTranscriptRef.current = true;
  }, [open, activeTab]);
  useEffect(() => {
    if (open && activeTab === 'transcript' && followTranscriptRef.current) {
      transcriptEndRef.current?.scrollIntoView?.({ block: 'end' });
    }
  }, [open, activeTab, meetingNotes.entries.length, interimText]);
  const trackTranscriptScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
    followTranscriptRef.current = scrollHeight - scrollTop - clientHeight < NEAR_END_PX;
  };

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
    sendPendingMinutesPatch();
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
    sendPendingMinutesPatch();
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
      title: t('Nhiệm vụ mới'),
      assignee: UNASSIGNED_LABEL_VI,
      dueDate: '',
      status: 'todo',
    };
    newTaskIdRef.current = newTask.id;
    const nextTasks = [...draftTasks, newTask];
    setDraftTasks(nextTasks);
    commitImmediateMinutesPatch({
      tasks: sanitizeTasksForSync(nextTasks),
      touchedTaskIds: [newTask.id],
    });
  };

  const handleDeleteTask = (id: string) => {
    const nextTasks = draftTasks.filter((task) => task.id !== id);
    setDraftTasks(nextTasks);
    commitImmediateMinutesPatch({ tasks: sanitizeTasksForSync(nextTasks), touchedTaskIds: [id] });
  };

  const editTask = (id: string, fields: TaskFields, typing = false) => {
    const nextTasks = draftTasks.map((task) => (task.id === id ? { ...task, ...fields } : task));
    setDraftTasks(nextTasks);
    const patch = { tasks: sanitizeTasksForSync(nextTasks), touchedTaskIds: [id] };
    if (!typing) {
      commitImmediateMinutesPatch(patch);
      return;
    }
    const unsent = unsentTaskFieldsRef.current;
    unsent.set(id, new Set([...(unsent.get(id) ?? []), ...(Object.keys(fields) as TaskField[])]));
    // Avoid sending transient empty title mid-keystroke so server never strips the active task row
    if (nextTasks.find((task) => task.id === id)?.title.trim()) {
      scheduleDebouncedMinutesPatch(patch);
    } else if (editingRef.current) {
      editingRef.current.typed = true;
    }
  };

  const finishTaskField = (task: MeetingTaskItem, idx: number, field: TextTaskField) => {
    const typed = editingRef.current?.typed;
    if (field === 'title' && !task.title.trim()) {
      editTask(task.id, { title: `${t('Nhiệm vụ')} ${idx + 1}` });
    } else if (field === 'dueDate' && typed && !hasExplicitDate(task.dueDate)) {
      // "ngày mai" means another day tomorrow, so pin down the date it stands for.
      const iso = resolveDueDateIso(task.dueDate, Date.now());
      if (iso) editTask(task.id, { dueDate: `${task.dueDate.trim()} (${formatIsoDateVi(iso)})` });
    }
    endEdit();
  };

  const handleSubmitManualNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualNoteText.trim();
    if (!clean) return;
    setManualNoteText('');
    setManualNoteError(null);
    const ack = await onAddManualNote({
      text: clean,
      source: 'manual',
    });
    if (ack?.ok === false) {
      setManualNoteText((typedSince) => typedSince || clean);
      setManualNoteError(ack.error || 'Chưa lưu được ghi chú. Hãy thử lại.');
    }
  };

  const handleModalToggleRecord = async () => {
    if (meetingNotes.isRecording) {
      sendPendingMinutesPatch();
      editingRef.current = null;
      await onStopRecording(true);
      setActiveTab('minutes');
    } else {
      await onStartRecording(selectedLang);
    }
  };

  const handleGenerateClick = async () => {
    sendPendingMinutesPatch();
    editingRef.current = null;
    await onGenerateMinutes();
    setActiveTab('minutes');
  };

  const handleClearClick = async () => {
    // This wipes the transcript and every task for the whole room, with no undo.
    if (!confirmingClear && (meetingNotes.entries.length > 0 || draftTasks.length > 0)) {
      setConfirmingClear(true);
      return;
    }
    setConfirmingClear(false);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingPatchRef.current = null;
    unsentTaskFieldsRef.current.clear();
    editingRef.current = null;
    await onClearNotes();
  };

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const { isRecording, entries } = meetingNotes;
  const saidAt = new Map(entries.map((entry) => [entry.id, entry.createdAt]));
  const taskRows = draftTasks.map((task) => ({
    task,
    dueIso: resolveDueDateIso(task.dueDate, saidAt.get(task.sourceEntryId ?? '') ?? null),
  }));
  const doneCount = draftTasks.filter(({ status }) => status === 'done').length;
  const overdueCount = taskRows.filter(
    ({ task, dueIso }) => task.status !== 'done' && dueIso !== null && daysUntil(dueIso) < 0
  ).length;
  const unassignedCount = draftTasks.filter(
    ({ status, assignee }) => status !== 'done' && isUnassigned(assignee)
  ).length;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-slate-950/80 px-2.5 py-2.5 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeModal();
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
            onClick={closeModal}
            className="inline-flex h-10 w-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-xl border border-slate-700/90 bg-slate-900 text-slate-200 transition hover:border-slate-600 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* On phones the toolbars scroll away with the content, or the task table would get a sliver. */}
        <div
          data-testid="meeting-modal-scroll"
          onScroll={trackTranscriptScroll}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto sm:flex sm:flex-col sm:overflow-hidden"
        >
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
              className={`inline-flex min-h-[40px] cursor-pointer touch-manipulation items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                confirmingClear
                  ? 'border-rose-400 bg-rose-700 text-white'
                  : 'border-slate-700/90 bg-slate-950/90 text-slate-300 hover:border-rose-500/50 hover:text-rose-200'
              }`}
            >
              <RefreshCw className="h-3 w-3 shrink-0" />
              <span>{confirmingClear ? t('Bấm lần nữa để xoá hết') : t('Xoá làm mới')}</span>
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
            className="sticky top-0 z-10 grid shrink-0 grid-cols-2 gap-1.5 border-b border-slate-800 bg-slate-950 px-3 py-2 sm:static sm:bg-slate-950/60 sm:px-5"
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
          <div
            onScroll={trackTranscriptScroll}
            className="px-3.5 py-3 sm:min-h-0 sm:flex-1 sm:overflow-x-hidden sm:overflow-y-auto sm:px-5 sm:py-4"
          >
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
                    onFocus={() => beginEdit('title')}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftTitle(val);
                      scheduleDebouncedMinutesPatch({ title: val });
                    }}
                    onBlur={endEdit}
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
                    onFocus={() => beginEdit('summary')}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftSummary(val);
                      scheduleDebouncedMinutesPatch({ summary: val });
                    }}
                    onBlur={endEdit}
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
                      onFocus={() => beginEdit('discussion')}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftDiscussion(val);
                        scheduleDebouncedMinutesPatch({
                          discussionPoints: parseMultilinePoints(val),
                        });
                      }}
                      onBlur={endEdit}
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
                      onFocus={() => beginEdit('decisions')}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftDecisions(val);
                        scheduleDebouncedMinutesPatch({
                          decisions: parseMultilinePoints(val),
                        });
                      }}
                      onBlur={endEdit}
                      placeholder={t('Mỗi quyết định đã chốt trên 1 dòng...')}
                      className="w-full min-w-0 rounded-xl border border-slate-700/90 bg-slate-950/90 px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus:border-indigo-400"
                    />
                  </div>
                </div>

                {/* 4. Task Assignment Table */}
                <div
                  ref={taskTableRef}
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
                    {draftTasks.length > 0 && (
                      <div
                        data-testid="task-progress"
                        className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300"
                      >
                        <progress
                          className="h-1.5 w-24 accent-emerald-400"
                          aria-label={t('Tiến độ nhiệm vụ')}
                          value={doneCount}
                          max={draftTasks.length}
                        />
                        <span>{t('Xong {done}/{total}', { done: doneCount, total: draftTasks.length })}</span>
                        {overdueCount > 0 && (
                          <span className="font-semibold text-rose-300">{t('Quá hạn: {n}', { n: overdueCount })}</span>
                        )}
                        {unassignedCount > 0 && (
                          <span className="text-amber-200">{t('Chưa có người nhận: {n}', { n: unassignedCount })}</span>
                        )}
                      </div>
                    )}
                  </div>

                  {draftTasks.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 px-3 py-3 text-center text-xs text-slate-400">
                      {t(
                        'Chưa có nhiệm vụ phân giao. Hãy nói "Giao cho <Tên>..." hoặc nhấn "+ Thêm nhiệm vụ".'
                      )}
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-col gap-2.5">
                      {taskRows.map(({ task, dueIso }, idx) => {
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
                            key={task.id}
                            data-task-id={task.id}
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
                                onFocus={() => beginEdit('task-title', task.id)}
                                onChange={(e) => editTask(task.id, { title: e.target.value }, true)}
                                onBlur={() => finishTaskField(task, idx, 'title')}
                                placeholder={t('Nhập đầu việc cần thực hiện...')}
                                className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-white outline-none focus:border-indigo-400"
                              />
                              <button
                                type="button"
                                data-testid={`task-delete-btn-${idx}`}
                                aria-label={`${t('Xoá nhiệm vụ')} ${idx + 1}`}
                                onClick={() => handleDeleteTask(task.id)}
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
                                    onChange={(e) => editTask(task.id, { assignee: e.target.value })}
                                    className="min-h-[36px] w-full min-w-0 cursor-pointer rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-amber-200 outline-none focus:border-indigo-400"
                                  >
                                    {assigneeOptions.map((opt) => (
                                      <option key={opt} value={opt}>
                                        {opt === UNASSIGNED_LABEL_VI ? t(opt) : opt}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    type="text"
                                    data-testid={`task-assignee-input-${idx}`}
                                    aria-label={`${t('Tên người phụ trách nhiệm vụ')} ${idx + 1}`}
                                    value={isUnassigned(task.assignee) ? '' : task.assignee}
                                    onFocus={() => beginEdit('task-assignee', task.id)}
                                    onChange={(e) => editTask(task.id, { assignee: e.target.value }, true)}
                                    onBlur={() => finishTaskField(task, idx, 'assignee')}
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
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <input
                                    type="text"
                                    data-testid={`task-due-input-${idx}`}
                                    aria-label={`${t('Hạn hoàn thành nhiệm vụ')} ${idx + 1}`}
                                    value={task.dueDate}
                                    onFocus={() => beginEdit('task-dueDate', task.id)}
                                    onChange={(e) => editTask(task.id, { dueDate: e.target.value }, true)}
                                    onBlur={() => finishTaskField(task, idx, 'dueDate')}
                                    placeholder={t('VD: Thứ 6, 15/12...')}
                                    className="min-h-[36px] w-full min-w-0 flex-1 rounded-lg border border-slate-700/90 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-400"
                                  />
                                  <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-700/90 bg-slate-950 text-slate-200 focus-within:border-indigo-400 hover:border-indigo-400">
                                    <Calendar className="h-4 w-4" aria-hidden="true" />
                                    {/* Invisible on top of the icon, so phones open their own date picker. */}
                                    <input
                                      type="date"
                                      data-testid={`task-due-date-${idx}`}
                                      aria-label={`${t('Chọn ngày hết hạn cho nhiệm vụ')} ${idx + 1}`}
                                      value={dueIso ?? ''}
                                      onClick={(e) => {
                                        try {
                                          e.currentTarget.showPicker();
                                        } catch {
                                          // Older browsers open the picker on their own.
                                        }
                                      }}
                                      onChange={(e) => {
                                        if (e.target.value) {
                                          editTask(task.id, { dueDate: formatIsoDateVi(e.target.value) });
                                        }
                                      }}
                                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                                    />
                                  </span>
                                </div>
                                {dueIso && <TaskDueBadge iso={dueIso} done={task.status === 'done'} />}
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
                                    editTask(task.id, { status: nextStatus });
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
                <div ref={transcriptEndRef} data-testid="transcript-end" />
              </div>
            )}
          </div>
        </div>

        {manualNoteError && (
          <p
            role="alert"
            data-testid="meeting-manual-note-error"
            className="shrink-0 border-t border-amber-500/35 bg-amber-950/60 px-3.5 py-2 text-xs text-amber-100 sm:px-5"
          >
            {t(manualNoteError)}
          </p>
        )}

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
