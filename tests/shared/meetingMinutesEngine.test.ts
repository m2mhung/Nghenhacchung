import { describe, expect, it } from 'vitest';
import {
  applyMeetingClear,
  applyMeetingEntryAdd,
  applyMeetingGenerate,
  applyMeetingMinutesUpdate,
  applyMeetingStart,
  applyMeetingStop,
  cloneRoomMeetingNotes,
  createDefaultRoomMeetingNotes,
  extractDueDateMention,
  formatMeetingMinutesMarkdown,
  formatMeetingMinutesText,
  generateMeetingMinutesFromTranscript,
  MAX_MEETING_ENTRIES,
  MAX_MEETING_ENTRY_CHARS,
  SPEECH_DEDUPE_WINDOW_MS,
  stripVietnameseDiacritics,
} from '../../src/shared/meetingMinutesEngine.js';
import type { MeetingTranscriptEntry } from '../../src/shared/types.js';

describe('Shared Meeting Notes & Heuristic VI/EN Minutes Engine', () => {
  it('strips Vietnamese diacritics and normalizes Đ/đ accurately', () => {
    expect(stripVietnameseDiacritics('Nguyễn Minh Đức')).toBe('Nguyen Minh Duc');
    expect(stripVietnameseDiacritics('Hùng đang điều phối phòng')).toBe(
      'Hung dang dieu phoi phong'
    );
    expect(stripVietnameseDiacritics('Phương Thảo')).toBe('Phuong Thao');
  });

  it('enforces recording privacy for speech entries while allowing manual notes anytime', () => {
    const initial = createDefaultRoomMeetingNotes('Sprint 12');
    expect(initial.isRecording).toBe(false);

    // Speech entry while !isRecording MUST be rejected for privacy
    const rejectedSpeech = applyMeetingEntryAdd(
      initial,
      { userId: 'u-minh', nickname: 'Minh' },
      { text: 'Giao cho Hùng kiểm tra API', source: 'speech' },
      1_000
    );
    expect(rejectedSpeech.ok).toBe(false);
    if (!rejectedSpeech.ok) {
      expect(rejectedSpeech.error).toContain('chưa bắt đầu');
    }

    // Empty entry is rejected
    const emptyRes = applyMeetingEntryAdd(
      initial,
      { userId: 'u-minh', nickname: 'Minh' },
      { text: '   \n\t  ', source: 'manual' },
      1_050
    );
    expect(emptyRes.ok).toBe(false);

    // Manual note while !isRecording IS permitted (e.g. adding missed items during review)
    const manualWhileStopped = applyMeetingEntryAdd(
      initial,
      { userId: 'u-minh', nickname: 'Minh' },
      { text: '  Ghi chú   thủ công:\nChốt phát hành bản 1.2  ', source: 'manual' },
      1_100
    );
    expect(manualWhileStopped.ok).toBe(true);
    if (manualWhileStopped.ok) {
      expect(manualWhileStopped.entry.text).toBe('Ghi chú thủ công: Chốt phát hành bản 1.2');
      expect(manualWhileStopped.entry.source).toBe('manual');
      expect(manualWhileStopped.meetingNotes.entries).toHaveLength(1);
    }

    // Overlong entry is cleanly truncated to MAX_MEETING_ENTRY_CHARS
    const started = applyMeetingStart(
      initial,
      { userId: 'u-minh', nickname: 'Minh' },
      { lang: 'vi-VN' },
      2_000
    );
    expect(started.meetingNotes.isRecording).toBe(true);
    expect(started.transitioned).toBe(true);

    const hugeText = 'A'.repeat(MAX_MEETING_ENTRY_CHARS + 120);
    const truncatedRes = applyMeetingEntryAdd(
      started.meetingNotes,
      { userId: 'u-minh', nickname: 'Minh' },
      { text: hugeText, source: 'speech' },
      2_200
    );
    expect(truncatedRes.ok).toBe(true);
    if (truncatedRes.ok) {
      expect(truncatedRes.entry.text).toHaveLength(MAX_MEETING_ENTRY_CHARS);
    }
  });

  it('deduplicates consecutive duplicate Web Speech finals within 2.5s per speaker and caps at 500 entries', () => {
    let state = applyMeetingStart(
      createDefaultRoomMeetingNotes('Daily Standup'),
      { userId: 'u-minh', nickname: 'Minh' },
      { lang: 'vi-VN' },
      10_000
    ).meetingNotes;

    const first = applyMeetingEntryAdd(
      state,
      { userId: 'u-hung', nickname: 'Hùng' },
      { text: 'Mình sẽ hoàn thành API đăng nhập trước thứ 6', source: 'speech', createdAt: 10_500 }
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.deduplicated).toBe(false);
    state = first.meetingNotes;

    // Duplicate final 1.8s later with different casing & trailing period -> deduplicated!
    const dupWithinWindow = applyMeetingEntryAdd(
      state,
      { userId: 'u-hung', nickname: 'Hùng' },
      {
        text: 'mình sẽ hoàn thành api đăng nhập trước thứ 6.',
        source: 'speech',
        createdAt: 10_500 + SPEECH_DEDUPE_WINDOW_MS - 400,
      }
    );
    expect(dupWithinWindow.ok).toBe(true);
    if (dupWithinWindow.ok) {
      expect(dupWithinWindow.deduplicated).toBe(true);
      expect(dupWithinWindow.entry.id).toBe(first.entry.id);
      expect(dupWithinWindow.meetingNotes.entries).toHaveLength(1);
    }

    // Same phrase from a DIFFERENT speaker within 2.5s is NOT deduplicated
    const differentSpeaker = applyMeetingEntryAdd(
      state,
      { userId: 'u-lan', nickname: 'Lan' },
      { text: 'Mình sẽ hoàn thành API đăng nhập trước thứ 6', source: 'speech', createdAt: 11_000 }
    );
    expect(differentSpeaker.ok).toBe(true);
    if (differentSpeaker.ok) {
      expect(differentSpeaker.deduplicated).toBe(false);
      expect(differentSpeaker.meetingNotes.entries).toHaveLength(2);
      state = differentSpeaker.meetingNotes;
    }

    // Same phrase from Hùng AFTER 2.5s window (> 2500ms) is accepted as a new utterance
    const afterWindow = applyMeetingEntryAdd(
      state,
      { userId: 'u-hung', nickname: 'Hùng' },
      {
        text: 'Mình sẽ hoàn thành API đăng nhập trước thứ 6',
        source: 'speech',
        createdAt: 10_500 + SPEECH_DEDUPE_WINDOW_MS + 500,
      }
    );
    expect(afterWindow.ok).toBe(true);
    if (afterWindow.ok) {
      expect(afterWindow.deduplicated).toBe(false);
      expect(afterWindow.meetingNotes.entries).toHaveLength(3);
      state = afterWindow.meetingNotes;
    }

    // Cap ring buffer at MAX_MEETING_ENTRIES (500)
    for (let i = 0; i < MAX_MEETING_ENTRIES + 15; i += 1) {
      const added = applyMeetingEntryAdd(
        state,
        { userId: 'u-minh', nickname: 'Minh' },
        { text: `Lượt trao đổi số ${i}`, source: 'manual', createdAt: 20_000 + i * 10 }
      );
      if (added.ok) state = added.meetingNotes;
    }
    expect(state.entries).toHaveLength(MAX_MEETING_ENTRIES);
    expect(state.entries[state.entries.length - 1].text).toBe(
      `Lượt trao đổi số ${MAX_MEETING_ENTRIES + 14}`
    );
  });

  it('extracts Vietnamese summary, discussion points, decisions, assignees (including accent-insensitive & first-person), and due dates', () => {
    const participants = [
      { nickname: 'Minh Host' },
      { nickname: 'Nguyễn Hùng' },
      { nickname: 'Lan' },
    ];

    const entries: MeetingTranscriptEntry[] = [
      {
        id: 'e-1',
        speakerId: 'u-minh',
        speakerName: 'Minh Host',
        text: 'Alo alo mọi người nghe rõ không? Ok bắt đầu họp nhé.',
        createdAt: 1_760_000_001_000,
        source: 'speech',
      },
      {
        id: 'e-2',
        speakerId: 'u-minh',
        speakerName: 'Minh Host',
        text: 'Chúng ta cần cải thiện giao diện trang chủ cho mượt hơn trên di động. Thống nhất giữ kiến trúc đồng bộ WebRTC P2P không tốn phí server.',
        createdAt: 1_760_000_005_000,
        source: 'speech',
      },
      {
        id: 'e-3',
        speakerId: 'u-minh',
        speakerName: 'Minh Host',
        // Unaccented spoken name "hung" -> must match participant "Nguyễn Hùng"!
        text: 'Chốt giao cho hung hoàn thành API biên bản họp trước thứ 6 nhé.',
        createdAt: 1_760_000_010_000,
        source: 'speech',
      },
      {
        id: 'e-4',
        speakerId: 'u-minh',
        speakerName: 'Minh Host',
        // Named subject responsibility + explicit DD/MM date
        text: 'Lan phụ trách kiểm thử giao diện trên iOS Safari hạn là 15/12.',
        createdAt: 1_760_000_015_000,
        source: 'speech',
      },
      {
        id: 'e-5',
        speakerId: 'u-lan',
        speakerName: 'Lan',
        // First-person commitment -> assigned to speaker "Lan" + relative due date "ngày mai"
        text: 'Dạ vâng. Mình sẽ gửi danh sách kịch bản test vào ngày mai.',
        createdAt: 1_760_000_020_000,
        source: 'speech',
      },
      {
        id: 'e-6',
        speakerId: 'u-hung',
        speakerName: 'Nguyễn Hùng',
        // Delegation to external person not yet in room -> title-cased "Tuấn"
        text: 'Nhờ tuấn chuẩn bị slide báo cáo sprint trước chiều mai.',
        createdAt: 1_760_000_025_000,
        source: 'speech',
      },
      {
        id: 'e-7',
        speakerId: 'u-minh',
        speakerName: 'Minh Host',
        // Unassigned general obligation -> fallback 'Chưa phân công'
        text: 'Nhiệm vụ: rà soát lại cấu hình bảo mật CSP trong tuần này.',
        createdAt: 1_760_000_030_000,
        source: 'manual',
      },
    ];

    const minutes = generateMeetingMinutesFromTranscript(entries, participants, {
      lang: 'vi-VN',
      roomTitle: 'Biên bản họp Sprint 27',
      nowMs: 1_760_000_040_000,
      updatedBy: 'Minh Host',
    });

    expect(minutes.title).toBe('Biên bản họp Sprint 27');
    expect(minutes.generatedAt).toBe(1_760_000_040_000);
    expect(minutes.updatedBy).toBe('Minh Host');

    // Summary states speakers, turn count, decision count, and task count
    expect(minutes.summary).toContain('Minh Host');
    expect(minutes.summary).toContain('Lan');
    expect(minutes.summary).toContain('Nguyễn Hùng');
    expect(minutes.summary).toContain('7 lượt trao đổi');

    // Trivial filler "Alo alo mọi người nghe rõ không" and "Dạ vâng" must be filtered from discussionPoints
    expect(minutes.discussionPoints.some((p) => /nghe rõ không/i.test(p))).toBe(false);
    expect(minutes.discussionPoints.some((p) => p.endsWith(': Dạ vâng'))).toBe(false);
    expect(
      minutes.discussionPoints.some((p) =>
        p.includes('Minh Host: Chúng ta cần cải thiện giao diện trang chủ')
      )
    ).toBe(true);

    // Decisions extracted via 'Thống nhất' and 'Chốt'
    expect(minutes.decisions.length).toBeGreaterThanOrEqual(2);
    expect(minutes.decisions.some((d) => d.includes('Thống nhất giữ kiến trúc đồng bộ WebRTC P2P'))).toBe(
      true
    );
    expect(minutes.decisions.some((d) => d.includes('Chốt giao cho hung hoàn thành API'))).toBe(
      true
    );

    // Compound word "giao diện trang chủ" must NOT create a bogus person named "Diện"
    expect(minutes.tasks.some((t) => normalizeAssignee(t.assignee) === 'diện')).toBe(false);

    // Verify all 5 real tasks
    expect(minutes.tasks).toHaveLength(5);

    const hungTask = minutes.tasks.find((t) => t.assignee === 'Nguyễn Hùng');
    expect(hungTask).toBeDefined();
    expect(hungTask?.title).toContain('Hoàn thành API biên bản họp');
    expect(hungTask?.dueDate).toBe('thứ 6');
    expect(hungTask?.status).toBe('todo');
    expect(hungTask?.sourceEntryId).toBe('e-3');

    const lanTasks = minutes.tasks.filter((t) => t.assignee === 'Lan');
    expect(lanTasks).toHaveLength(2);
    expect(lanTasks[0].title.toLowerCase()).toContain('kiểm thử giao diện trên ios safari');
    expect(lanTasks[0].dueDate).toBe('15/12');
    expect(lanTasks[1].title).toContain('Gửi danh sách kịch bản test');
    expect(lanTasks[1].dueDate).toBe('ngày mai');

    const tuanTask = minutes.tasks.find((t) => t.assignee === 'Tuấn');
    expect(tuanTask).toBeDefined();
    expect(tuanTask?.title).toContain('Chuẩn bị slide báo cáo sprint');
    expect(tuanTask?.dueDate).toBe('chiều mai');

    const unassignedTask = minutes.tasks.find((t) => t.assignee === 'Chưa phân công');
    expect(unassignedTask).toBeDefined();
    expect(unassignedTask?.title).toContain('Rà soát lại cấu hình bảo mật CSP');
    expect(unassignedTask?.dueDate).toBe('tuần này');
  });

  it('supports English (en-US) transcript extraction, due dates, and preserves done/in-progress task status on regeneration', () => {
    const participants = [{ nickname: 'Alex' }, { nickname: 'Sarah' }];
    const entries: MeetingTranscriptEntry[] = [
      {
        id: 'en-1',
        speakerId: 'u-alex',
        speakerName: 'Alex',
        text: 'We agreed to ship the P2P meeting minutes feature without any paid cloud APIs.',
        createdAt: 1_000,
        source: 'speech',
      },
      {
        id: 'en-2',
        speakerId: 'u-alex',
        speakerName: 'Alex',
        text: 'Assign to Sarah to finalize the mobile modal layout by Friday.',
        createdAt: 2_000,
        source: 'speech',
      },
      {
        id: 'en-3',
        speakerId: 'u-alex',
        speakerName: 'Alex',
        text: "I'll handle the regression benchmark before 12/18.",
        createdAt: 3_000,
        source: 'speech',
      },
      {
        id: 'en-4',
        speakerId: 'u-sarah',
        speakerName: 'Sarah',
        text: 'Todo: update release changelog tomorrow.',
        createdAt: 4_000,
        source: 'manual',
      },
    ];

    expect(extractDueDateMention('Kiểm tra lại trước khi deploy')).toBe('');
    expect(extractDueDateMention('Hoàn thành trước ngày 22/12/2026')).toBe('22/12/2026');
    expect(extractDueDateMention('Submit report by Friday')).toBe('Friday');

    let state = createDefaultRoomMeetingNotes('Engineering Sync');
    state.lang = 'en-US';
    state.entries = entries;

    const firstGen = applyMeetingGenerate(state, { nickname: 'Alex' }, participants, 5_000);
    expect(firstGen.ok).toBe(true);
    if (!firstGen.ok) return;

    const genDoc = firstGen.meetingNotes.minutes;
    expect(genDoc.summary).toContain('Alex, Sarah');
    expect(genDoc.summary).toContain('1 agreed decision');
    expect(genDoc.decisions).toHaveLength(1);
    expect(genDoc.tasks).toHaveLength(3);
    expect(genDoc.tasks[0]).toMatchObject({
      assignee: 'Sarah',
      dueDate: 'Friday',
      status: 'todo',
    });
    expect(genDoc.tasks[1]).toMatchObject({
      assignee: 'Alex',
      dueDate: '12/18',
      status: 'todo',
    });
    expect(genDoc.tasks[2]).toMatchObject({
      assignee: 'Unassigned',
      dueDate: 'tomorrow',
      status: 'todo',
    });

    // Mark Sarah's task as 'done' via applyMeetingMinutesUpdate, then re-run applyMeetingGenerate
    const updatedTasks = genDoc.tasks.map((t, idx) =>
      idx === 0 ? { ...t, status: 'done' as const } : t
    );
    const patched = applyMeetingMinutesUpdate(
      firstGen.meetingNotes,
      { nickname: 'Sarah' },
      { tasks: updatedTasks },
      6_000
    );
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;
    expect(patched.meetingNotes.minutes.tasks[0].status).toBe('done');

    const regenerated = applyMeetingGenerate(
      patched.meetingNotes,
      { nickname: 'Alex' },
      participants,
      7_000
    );
    expect(regenerated.ok).toBe(true);
    if (!regenerated.ok) return;
    expect(regenerated.meetingNotes.minutes.tasks[0].status).toBe('done');
    expect(regenerated.meetingNotes.minutes.tasks[0].id).toBe(genDoc.tasks[0].id);
  });

  it('formats Markdown (with task table & escaped pipes) and plain-text exports cleanly, and resets via applyMeetingClear', () => {
    let state = applyMeetingStart(
      createDefaultRoomMeetingNotes('Phòng Họp Nhóm Sản Phẩm'),
      { userId: 'u-minh', nickname: 'Minh' },
      { lang: 'vi-VN' },
      1_760_500_000_000
    ).meetingNotes;

    const added1 = applyMeetingEntryAdd(
      state,
      { userId: 'u-minh', nickname: 'Minh' },
      {
        text: 'Quyết định chọn phương án A cho luồng onboarding. @Hùng thiết kế banner | icon mới trước thứ 5.',
        source: 'speech',
        createdAt: 1_760_500_010_000,
      }
    );
    if (added1.ok) state = added1.meetingNotes;

    const stopped = applyMeetingStop(
      state,
      { userId: 'u-minh', nickname: 'Minh' },
      [{ nickname: 'Minh' }, { nickname: 'Hùng' }],
      { autoGenerate: true },
      1_760_500_020_000
    );
    state = stopped.meetingNotes;
    expect(state.isRecording).toBe(false);
    expect(state.stoppedBy).toBe('Minh');
    expect(state.minutes.tasks).toHaveLength(1);
    expect(state.minutes.tasks[0].assignee).toBe('Hùng');
    expect(state.minutes.tasks[0].dueDate).toBe('thứ 5');

    const md = formatMeetingMinutesMarkdown(state, {
      roomId: 'r-7k2',
      roomName: 'Phòng Họp Nhóm Sản Phẩm',
      includeTranscript: true,
    });
    expect(md).toContain('# Biên bản họp — Phòng Họp Nhóm Sản Phẩm');
    expect(md).toContain('## 1. Tóm tắt cuộc họp');
    expect(md).toContain('## 2. Nội dung trao đổi chính');
    expect(md).toContain('## 3. Quyết định & Thống nhất');
    expect(md).toContain('## 4. Bảng phân giao nhiệm vụ');
    expect(md).toContain('| STT | Nhiệm vụ | Người phụ trách | Hạn hoàn thành | Trạng thái |');
    expect(md).toContain('banner \\| icon mới');
    expect(md).toContain('| Hùng | thứ 5 |');
    expect(md).toContain('## 5. Nhật ký trao đổi Voice Chat');
    expect(md).toContain('**Minh**:');

    const mdNoTranscript = formatMeetingMinutesMarkdown(state, {
      includeTranscript: false,
    });
    expect(mdNoTranscript).not.toContain('## 5. Nhật ký trao đổi Voice Chat');

    const txt = formatMeetingMinutesText(state, {
      roomId: 'r-7k2',
      roomName: 'Phòng Họp Nhóm Sản Phẩm',
    });
    expect(txt).toContain('1. TÓM TẮT CUỘC HỌP');
    expect(txt).toContain('4. BẢNG PHÂN GIAO NHIỆM VỤ');
    expect(txt).toContain('Phụ trách: Hùng');
    expect(txt).toContain('Hạn: thứ 5');

    // Deep clone isolation check
    const cloned = cloneRoomMeetingNotes(state);
    cloned.minutes.tasks[0].assignee = 'Mutated';
    expect(state.minutes.tasks[0].assignee).toBe('Hùng');

    // Clear resets entries, recording flags, and minutes cleanly
    const cleared = applyMeetingClear(state, { nickname: 'Minh' }, 'Phòng Họp Nhóm Sản Phẩm');
    expect(cleared.meetingNotes.isRecording).toBe(false);
    expect(cleared.meetingNotes.entries).toEqual([]);
    expect(cleared.meetingNotes.minutes.tasks).toEqual([]);
    expect(cleared.meetingNotes.startedAt).toBeNull();
  });
});

function normalizeAssignee(s: string): string {
  return s.trim().toLowerCase();
}

describe('Offline transcription sources', () => {
  const caller = { userId: 'u-offline', nickname: 'Minh' };

  it.each(['speech', 'livestream', 'offline-mic'] as const)(
    'gates and deduplicates %s utterances while retaining their source',
    (source) => {
      const notes = createDefaultRoomMeetingNotes();
      const payload = { text: 'Confirm the deadline', source };
      expect(applyMeetingEntryAdd(notes, caller, payload, 1000).ok).toBe(false);
      const started = applyMeetingStart(notes, caller, {}, 1100).meetingNotes;
      const first = applyMeetingEntryAdd(started, caller, payload, 1200);
      if (!first.ok) throw new Error(first.error);
      expect(first.meetingNotes.entries[0].source).toBe(source);
      expect(applyMeetingEntryAdd(first.meetingNotes, caller, payload, 3700)).toMatchObject({ deduplicated: true });
      expect(applyMeetingEntryAdd(first.meetingNotes, caller, payload, 3701)).toMatchObject({ deduplicated: false });
    },
  );

  it('imports file transcripts when stopped and labels them in both export formats', () => {
    const notes = createDefaultRoomMeetingNotes();
    const file = applyMeetingEntryAdd(notes, caller, { text: 'Confirm the deadline', source: 'file' }, 1000);
    if (!file.ok) throw new Error(file.error);
    expect(cloneRoomMeetingNotes(file.meetingNotes).entries[0].source).toBe('file');
    expect(formatMeetingMinutesMarkdown(file.meetingNotes)).toContain('**Minh**: Confirm the deadline (📁 File ghi âm)');
    expect(formatMeetingMinutesText(file.meetingNotes)).toContain('Minh: Confirm the deadline (📁 File ghi âm)');
    const repeated = applyMeetingEntryAdd(file.meetingNotes, caller, { text: 'Confirm the deadline', source: 'file' }, 1100);
    expect(repeated).toMatchObject({ deduplicated: false });
  });
});
