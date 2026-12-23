import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingMinutesModal } from '../../../src/client/features/meeting-notes/MeetingMinutesModal.js';
import { SPEECH_MIC_BLOCKED_NOTICE, SPEECH_NOTHING_HEARD_NOTICE } from '../../../src/client/features/meeting-notes/index.js';
import {
  ENTRY_NOT_SAVED_NOTICE,
  SPEECH_SERVICE_UNREACHABLE_NOTICE,
  useMultiSourceMeetingCapture,
} from '../../../src/client/features/meeting-notes/useMultiSourceMeetingCapture.js';
import { applyMeetingMinutesUpdate, createDefaultRoomMeetingNotes } from '../../../src/shared/meetingMinutesEngine.js';
import type {
  MeetingActionAck, MeetingMinutesUpdatePayload, MeetingTaskItem, Participant, RoomMeetingNotesState,
} from '../../../src/shared/types.js';

const NOW = new Date(2026, 11, 23, 9).getTime(); // Wednesday
const task = (id: string, extra: Partial<MeetingTaskItem> = {}): MeetingTaskItem =>
  ({ id, title: 'Việc ' + id, assignee: 'Lan', dueDate: '', status: 'todo', ...extra });
const notesWith = (tasks: MeetingTaskItem[], extra: Partial<RoomMeetingNotesState> = {}) => {
  const notes = createDefaultRoomMeetingNotes('Phòng họp');
  return { ...notes, ...extra, minutes: { ...notes.minutes, tasks } };
};
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;

class FakeSpeech {
  static last: FakeSpeech;
  static count = 0;
  continuous = false; interimResults = false; lang = '';
  onstart: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { FakeSpeech.last = this; FakeSpeech.count += 1; }
  start() { this.onstart?.(); }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
  hear(transcript: string, isFinal: boolean) {
    this.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal, length: 1, 0: { transcript } } } });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  FakeSpeech.count = 0;
  vi.stubGlobal('SpeechRecognition', FakeSpeech);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** A room that applies this person's patches; `room.change` is what another member does. */
function openModal(initial: RoomMeetingNotesState) {
  let notes = initial;
  const sent: MeetingMinutesUpdatePayload[] = [];
  const onClearNotes = vi.fn();
  const onAddManualNote = vi.fn(async (): Promise<MeetingActionAck> => ({ ok: true }));
  const element = () => <MeetingMinutesModal
    open onClose={() => {}} roomId="r1" roomName="Phòng họp" meetingNotes={notes}
    participants={['Minh', 'Lan'].map((nickname) => ({ nickname })) as Participant[]}
    selectedLang="vi-VN" onChangeLang={() => {}} interimText="" degradedNotice={null} localSpeakerName="Minh"
    onStartRecording={() => {}} onStopRecording={() => {}} onAddManualNote={onAddManualNote} onGenerateMinutes={() => {}}
    onUpdateMinutes={(patch) => { sent.push(patch); room.change(patch); }} onClearNotes={onClearNotes}
  />;
  const room = {
    change(patch: MeetingMinutesUpdatePayload) {
      const result = applyMeetingMinutesUpdate(notes, { nickname: 'x' }, patch);
      if (result.ok) notes = result.meetingNotes;
      view.rerender(element());
    },
    hear(text: string) {
      const entry = { id: 'e' + notes.entries.length, speakerId: 'u', speakerName: 'Lan', text, createdAt: NOW, source: 'speech' as const };
      notes = { ...notes, entries: [...notes.entries, entry] };
      view.rerender(element());
    },
    get tasks() { return notes.minutes.tasks; },
  };
  const view = render(element());
  return { room, sent, onClearNotes, onAddManualNote };
}

it('focuses the title of a new task so it can be typed straight away', () => {
  const { room } = openModal(notesWith([]));
  fireEvent.click(screen.getByTestId('minutes-add-task-btn'));
  expect(field('task-title-input-0')).toHaveFocus();
  expect(field('task-assignee-input-0').value).toBe('');
  fireEvent.change(field('task-title-input-0'), { target: { value: 'Đặt phòng' } });
  fireEvent.blur(field('task-title-input-0'));
  fireEvent.change(screen.getByTestId('task-assignee-select-0'), { target: { value: 'Lan' } });
  expect(room.tasks).toMatchObject([{ title: 'Đặt phòng', assignee: 'Lan' }]);
});

it('keeps what is being typed while other people change the table', () => {
  const { room, sent } = openModal(notesWith([task('a'), task('b')]));
  act(() => field('task-title-input-0').focus());
  fireEvent.change(field('task-title-input-0'), { target: { value: 'Việc a đang sửa' } });
  act(() => room.change({ tasks: [task('a', { status: 'done' })], touchedTaskIds: ['a'] }));
  act(() => room.change({ tasks: [task('c')], touchedTaskIds: ['c', 'b'] }));
  expect(field('task-title-input-0').value).toBe('Việc a đang sửa');
  expect((screen.getByTestId('task-status-select-0') as HTMLSelectElement).value).toBe('done');
  expect(field('task-title-input-1').value).toBe('Việc c');
  act(() => { vi.advanceTimersByTime(400); });
  expect(sent.at(-1)?.touchedTaskIds).toEqual(['a']);
  expect(room.tasks.map(({ id }) => id)).toEqual(['a', 'c']);
  expect(room.tasks[0].title).toBe('Việc a đang sửa');
});

it('shows a change that arrived while the field was focused once it is left untouched', () => {
  const { room } = openModal(notesWith([task('a')]));
  act(() => field('task-title-input-0').focus());
  act(() => room.change({ tasks: [task('a', { title: 'Người khác sửa' })], touchedTaskIds: ['a'] }));
  expect(field('task-title-input-0').value).toBe('Việc a');
  act(() => field('task-title-input-0').blur());
  expect(field('task-title-input-0').value).toBe('Người khác sửa');
});

it('pins a typed relative deadline to its date, fills the date picker and counts progress', () => {
  const { room } = openModal(notesWith([
    task('a'), task('b', { dueDate: '20/12/2026', assignee: 'Chưa phân công' }), task('c', { status: 'done', dueDate: '1/12/2026' }),
  ]));
  expect(screen.getByTestId('task-row-1')).toHaveTextContent('20/12/2026 · Quá hạn 3 ngày');
  expect(screen.getByTestId('task-progress')).toHaveTextContent('Xong 1/3Quá hạn: 1Chưa có người nhận: 1');

  act(() => field('task-due-input-0').focus());
  fireEvent.change(field('task-due-input-0'), { target: { value: 'thứ 6' } });
  act(() => field('task-due-input-0').blur());
  expect(room.tasks[0].dueDate).toBe('thứ 6 (25/12/2026)');
  expect(field('task-due-date-0').value).toBe('2026-12-25');
  expect(screen.getByTestId('task-row-0')).toHaveTextContent('Còn 2 ngày');

  fireEvent.change(field('task-due-date-1'), { target: { value: '2026-12-23' } });
  expect(room.tasks[1].dueDate).toBe('23/12/2026');
  expect(screen.getByTestId('task-row-1')).toHaveTextContent('Hạn hôm nay');
});

it('asks once more before wiping the transcript and tasks of the whole room', () => {
  const { onClearNotes } = openModal(notesWith([task('a')]));
  fireEvent.click(screen.getByTestId('meeting-clear-btn'));
  expect(onClearNotes).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(5000); });
  fireEvent.click(screen.getByTestId('meeting-clear-btn'));
  expect(onClearNotes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('meeting-clear-btn'));
  expect(onClearNotes).toHaveBeenCalledOnce();
});

function renderCapture(initial: Partial<Parameters<typeof useMultiSourceMeetingCapture>[0]> = {}) {
  const onStart = vi.fn(async () => ({ ok: true }));
  const onTranscriptEntry = vi.fn(async () => ({ ok: true }));
  const base = {
    inVoice: false, isMuted: false, isSleeping: false, isRecording: false, lang: 'vi-VN' as const,
    onStart, onStop: vi.fn(), onTranscriptEntry, onAutoGenerateMinutes: vi.fn(), ...initial,
  };
  const hook = renderHook((props: Partial<typeof base>) => useMultiSourceMeetingCapture({ ...base, ...props }), {
    initialProps: {},
  });
  return { ...hook, onStart, onTranscriptEntry };
}

it('records the person who presses record outside Voice Chat, and nobody who did not ask', async () => {
  const bystander = renderCapture();
  bystander.rerender({ isRecording: true });
  expect(FakeSpeech.count).toBe(0);
  expect(bystander.result.current.usesOwnMic).toBe(false);

  const { result, rerender, onStart, onTranscriptEntry } = renderCapture();
  await act(async () => { await result.current.start(); });
  expect(onStart).toHaveBeenCalledOnce();
  rerender({ isRecording: true });
  expect(result.current.isListening).toBe(true);
  act(() => FakeSpeech.last.hear('Giao cho Lan làm slide', true));
  expect(onTranscriptEntry).toHaveBeenCalledWith({ text: 'Giao cho Lan làm slide', source: 'speech' });

  // The permission was for this recording only.
  rerender({ isRecording: false });
  rerender({ isRecording: true });
  expect(result.current.usesOwnMic).toBe(false);
});

it('lets a bystander join without restarting the recording, and forgets them if starting fails', async () => {
  const joining = renderCapture({ isRecording: true });
  await act(async () => { await joining.result.current.start('voice-mic'); });
  expect(joining.onStart).not.toHaveBeenCalled();
  expect(joining.result.current.isListening).toBe(true);

  const refused = renderCapture({ onStart: vi.fn(async () => ({ ok: false })) });
  await act(async () => { await refused.result.current.start(); });
  refused.rerender({ isRecording: true });
  expect(refused.result.current.usesOwnMic).toBe(false);
});

it('writes down the unfinished sentence once when the recording stops or the mic is muted', async () => {
  const { result, rerender, onTranscriptEntry } = renderCapture({ inVoice: true, isRecording: true });
  act(() => FakeSpeech.last.hear('Giao cho Lan làm', false));
  expect(result.current.interimText).toBe('Giao cho Lan làm');
  await act(async () => { await result.current.stopCapture(); });
  rerender({ isRecording: false });
  expect(onTranscriptEntry.mock.calls).toEqual([[{ text: 'Giao cho Lan làm', source: 'speech' }]]);

  rerender({ isRecording: true });
  act(() => FakeSpeech.last.hear('câu thứ hai', false));
  rerender({ isRecording: true, isMuted: true });
  expect(onTranscriptEntry).toHaveBeenCalledTimes(2);
  expect(onTranscriptEntry).toHaveBeenLastCalledWith({ text: 'câu thứ hai', source: 'speech' });
});

it('says why nothing is recorded when the speech service is unreachable, and tries again by itself', () => {
  const { result } = renderCapture({ inVoice: true, isRecording: true });
  act(() => FakeSpeech.last.onerror?.({ error: 'network' }));
  expect(result.current.degradedNotice).toBe(SPEECH_SERVICE_UNREACHABLE_NOTICE);
  const before = FakeSpeech.count;
  act(() => { vi.advanceTimersByTime(15_000); });
  expect(FakeSpeech.count).toBe(before + 1);
  expect(result.current.degradedNotice).toBeNull();
  expect(result.current.isListening).toBe(true);
});

it('explains a blocked microphone and listens again when asked to', async () => {
  const { result } = renderCapture({ inVoice: true, isRecording: true });
  act(() => FakeSpeech.last.onerror?.({ error: 'not-allowed' }));
  expect(result.current.degradedNotice).toBe(SPEECH_MIC_BLOCKED_NOTICE);
  await act(async () => { await result.current.start('voice-mic'); });
  expect(result.current.degradedNotice).toBeNull();
  expect(result.current.isListening).toBe(true);
});

it('says when a new recording hears nothing, and stops saying so once it has heard this person', () => {
  const { result } = renderCapture({ inVoice: true, isRecording: true });
  const silentRun = () => {
    act(() => { vi.advanceTimersByTime(8000); FakeSpeech.last.onerror?.({ error: 'no-speech' }); FakeSpeech.last.onend?.(); });
    act(() => { vi.advanceTimersByTime(300); });
  };
  silentRun();
  expect(result.current.degradedNotice).toBeNull();
  silentRun();
  expect(result.current.degradedNotice).toBe(SPEECH_NOTHING_HEARD_NOTICE);
  expect(result.current.isListening).toBe(true);
  act(() => FakeSpeech.last.hear('xin chào', false));
  expect(result.current.degradedNotice).toBeNull();
  // From here on silence only means that this person is listening to the others.
  silentRun(); silentRun(); silentRun();
  expect(result.current.degradedNotice).toBeNull();
});

it('writes one entry for the growing drafts that Chrome on Android marks as final', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile');
  const { result, onTranscriptEntry } = renderCapture({ inVoice: true, isRecording: true });
  const hear = (...heard: Array<[string, number]>) => act(() => FakeSpeech.last.onresult?.({
    resultIndex: heard.length - 1,
    results: Object.assign({ length: heard.length }, heard.map(([transcript, confidence]) =>
      ({ isFinal: true, length: 1, 0: { transcript, confidence } }))),
  }));
  hear(['giao cho', 0]);
  hear(['giao cho', 0], ['giao cho Lan', 0]);
  expect(result.current.interimText).toBe('giao cho Lan');
  expect(onTranscriptEntry).not.toHaveBeenCalled();
  hear(['giao cho', 0], ['giao cho Lan', 0], ['giao cho Lan làm slide', 0.9]);
  act(() => FakeSpeech.last.onend?.());
  expect(onTranscriptEntry.mock.calls).toEqual([[{ text: 'giao cho Lan làm slide', source: 'speech' }]]);
  vi.restoreAllMocks();
});

it('keeps trying to save a sentence the room refused, and says so when it cannot', async () => {
  const ack = vi.fn<() => Promise<MeetingActionAck>>().mockResolvedValue({ ok: true }).mockResolvedValueOnce({ ok: false });
  const { result } = renderCapture({ inVoice: true, isRecording: true, onTranscriptEntry: ack });
  act(() => FakeSpeech.last.hear('Giao cho Lan làm slide', true));
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(ack).toHaveBeenCalledTimes(2);
  expect(result.current.captureNotice).toBeNull();

  ack.mockResolvedValue({ ok: false });
  act(() => FakeSpeech.last.hear('câu bị mất', true));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(ack).toHaveBeenCalledTimes(6);
  expect(result.current.captureNotice).toBe(ENTRY_NOT_SAVED_NOTICE);
  ack.mockResolvedValue({ ok: true });
  await act(async () => { FakeSpeech.last.hear('câu sau', true); });
  expect(result.current.captureNotice).toBeNull();
});

it('gives a typed note back when it could not be saved', async () => {
  const { onAddManualNote } = openModal(notesWith([]));
  onAddManualNote.mockResolvedValueOnce({ ok: false, error: 'Bạn chưa ở trong phòng nào.' });
  const send = async () => { await act(async () => { fireEvent.click(screen.getByTestId('meeting-manual-note-submit')); }); };
  fireEvent.change(field('meeting-manual-note-input'), { target: { value: 'Lan: đặt phòng' } });
  await send();
  expect(field('meeting-manual-note-input').value).toBe('Lan: đặt phòng');
  expect(screen.getByTestId('meeting-manual-note-error')).toHaveTextContent('Bạn chưa ở trong phòng nào.');
  await send();
  expect(field('meeting-manual-note-input').value).toBe('');
  expect(screen.queryByTestId('meeting-manual-note-error')).toBeNull();
});

it('follows the transcript to the newest line unless the reader has scrolled up', () => {
  const scrollIntoView = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollIntoView;
  try {
    const { room } = openModal(notesWith([]));
    fireEvent.click(screen.getByTestId('meeting-tab-transcript'));
    scrollIntoView.mockClear();
    act(() => room.hear('câu một'));
    expect(scrollIntoView).toHaveBeenCalledOnce();

    const pane = screen.getByTestId('meeting-modal-scroll');
    Object.defineProperties(pane, { scrollHeight: { value: 1000 }, clientHeight: { value: 300 } });
    fireEvent.scroll(pane, { target: { scrollTop: 100 } });
    act(() => room.hear('câu hai'));
    expect(scrollIntoView).toHaveBeenCalledOnce();
    fireEvent.scroll(pane, { target: { scrollTop: 690 } });
    act(() => room.hear('câu ba'));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});
