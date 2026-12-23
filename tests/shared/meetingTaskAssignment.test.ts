import { describe, expect, it } from 'vitest';
import {
  applyMeetingEntryAdd,
  applyMeetingGenerate,
  applyMeetingMinutesUpdate,
  applyMeetingStart,
  applyMeetingStop,
  createDefaultRoomMeetingNotes,
} from '../../src/shared/meetingMinutesEngine.js';
import { daysUntil, formatIsoDateVi, hasExplicitDate, resolveDueDateIso } from '../../src/shared/meetingDueDate.js';
import type { MeetingMinutesUpdatePayload, Participant, RoomMeetingNotesState } from '../../src/shared/types.js';

const minh = { userId: 'u-minh', nickname: 'Minh' };
const people = ['Minh', 'Lan', 'Thanh Hùng'].map((nickname) => ({ nickname })) as Participant[];
const T0 = new Date(2026, 11, 23, 9).getTime(); // Wednesday

function meeting() {
  let notes = applyMeetingStart(createDefaultRoomMeetingNotes('Phòng họp'), minh, { lang: 'vi-VN' }, T0).meetingNotes;
  let now = T0;
  const take = (result: { ok: boolean; meetingNotes?: RoomMeetingNotesState; error?: string }) => {
    if (!result.ok || !result.meetingNotes) throw new Error(result.error);
    notes = result.meetingNotes;
  };
  return {
    say: (text: string, speaker = minh) =>
      take(applyMeetingEntryAdd(notes, speaker, { text, source: 'speech' }, (now += 10_000), people)),
    update: (patch: MeetingMinutesUpdatePayload) => take(applyMeetingMinutesUpdate(notes, minh, patch, (now += 1000))),
    generate: () => take(applyMeetingGenerate(notes, minh, people, (now += 1000))),
    stop: () => take(applyMeetingStop(notes, minh, people, { autoGenerate: true }, (now += 1000))),
    get minutes() { return notes.minutes; },
    get tasks() { return notes.minutes.tasks; },
    get table() { return notes.minutes.tasks.map(({ assignee, title, dueDate }) => [assignee, title, dueDate]); },
  };
}

describe('Assigning tasks by voice', () => {
  it('adds a task the moment it is said, before the minutes are generated', () => {
    const m = meeting();
    m.say('Giao cho Lan kiểm tra giao diện trước thứ 6');
    expect(m.table).toEqual([['Lan', expect.stringMatching(/^kiểm tra giao diện$/i), 'thứ 6']]);
    m.stop();
    expect(m.tasks).toHaveLength(1);
  });

  it('splits several assignments spoken in one breath without punctuation', () => {
    const m = meeting();
    m.say('giao cho Lan làm slide trước thứ 6 giao cho Thanh Hùng kiểm tra máy chủ ngày mai');
    expect(m.table).toEqual([
      ['Lan', expect.stringMatching(/^làm slide$/i), 'thứ 6'],
      ['Thanh Hùng', expect.stringMatching(/^kiểm tra máy chủ$/i), 'ngày mai'],
    ]);
  });

  it('keeps two-word names whole and does not mistake a verb for a name', () => {
    const m = meeting();
    m.say('Giao cho Thanh Hùng viết báo cáo');
    m.say('giao cho bạn kiểm tra âm thanh');
    expect(m.tasks[0].assignee).toBe('Thanh Hùng');
    expect(m.tasks.map(({ assignee }) => assignee)).not.toContain('Kiểm');
  });

  it('does not hear a name inside ordinary words', () => {
    const m = meeting();
    m.say('phải hoàn thành báo cáo trước thứ 6');
    m.say('ngày mai phải gửi báo giá', { userId: 'u-mai', nickname: 'Mai' });
    m.say('hoàn thành xong rồi thì Thanh Hùng sẽ gửi báo cáo ngày mai');
    expect(m.tasks.map(({ assignee }) => assignee)).not.toContain('Mai');
    expect(m.tasks[0].assignee).toBe('Chưa phân công');
    expect(m.tasks.at(-1)).toMatchObject({ assignee: 'Thanh Hùng', dueDate: 'ngày mai' });
  });

  it('ignores work that is already done, refused or only asked about', () => {
    const m = meeting();
    m.say('giao cho Lan rồi');
    m.say('không giao cho Lan làm slide nữa');
    m.say('có giao cho Lan làm slide không?');
    m.say('hôm nay không cần giao cho Lan làm slide');
    m.say('không cần phải hoàn thành báo cáo');
    expect(m.tasks).toEqual([]);
  });

  it('keeps questions that are the work itself, and polite requests', () => {
    const m = meeting();
    m.say('giao cho Lan kiểm tra xem máy chủ có chạy không');
    m.say('chốt vậy được không giao cho Thanh Hùng làm slide được không');
    expect(m.table.map(([who, what]) => [who, what.toLowerCase()])).toEqual([
      ['Lan', 'kiểm tra xem máy chủ có chạy không'],
      ['Thanh Hùng', 'làm slide'],
    ]);
  });
});

describe('Everyday ways of assigning work', () => {
  const crew = ['Thành', 'Lan', 'Hùng', 'Minh Anh', 'Hoa'].map((nickname) => ({ nickname }));
  const heard = (text: string) => {
    const notes = applyMeetingStart(createDefaultRoomMeetingNotes('Phòng họp'), crew[0], { lang: 'vi-VN' }, T0).meetingNotes;
    const result = applyMeetingEntryAdd(notes, { userId: 'u1', ...crew[0] }, { text, source: 'speech' }, T0, crew);
    if (!result.ok) throw new Error(result.error);
    return result.meetingNotes.minutes.tasks.map(({ assignee, title, dueDate }) =>
      [assignee, title, resolveDueDateIso(dueDate, T0) ?? dueDate].filter(Boolean).join(' | '));
  };

  it.each<[string, string[]]>([
    // Several people in one breath; speech recognition writes no commas.
    ['Thành làm phần thiết kế Hùng làm phần nội dung Lan kiểm tra lại toàn bộ',
      ['Thành | Làm phần thiết kế', 'Hùng | Làm phần nội dung', 'Lan | Kiểm tra lại toàn bộ']],
    ['ok vậy chốt là Lan làm slide Hùng đặt phòng nhé', ['Lan | Làm slide', 'Hùng | Đặt phòng']],
    ['Lan và Hùng làm slide Minh Anh kiểm tra lại', ['Lan, Hùng | Làm slide', 'Minh Anh | Kiểm tra lại']],
    ['Hùng thì làm website còn Lan thì viết bài', ['Hùng | Làm website', 'Lan | Viết bài']],
    ['giao cho Lan 2 việc là đặt phòng và mua hoa trước thứ 6',
      ['Lan | Đặt phòng | 2026-12-25', 'Lan | Mua hoa | 2026-12-25']],
    // The work first, then who takes it.
    ['việc viết bài giao cho Minh Anh hạn là mùng 5 tháng 1', ['Minh Anh | Viết bài | 2027-01-05']],
    ['phần quay phim thì Minh Anh lo nhé hạn 30 tháng 12', ['Minh Anh | Quay phim | 2026-12-30']],
    ['phần thiết kế giao cho Lan phần nội dung giao cho Hùng còn phần âm thanh để Thành lo',
      ['Lan | Thiết kế', 'Hùng | Phụ trách phần nội dung', 'Thành | Phụ trách phần âm thanh']],
    // Other phrasings.
    ['Hùng lo phần âm thanh nhé', ['Hùng | Lo phần âm thanh']],
    ['Lan với Hùng cùng làm kịch bản', ['Lan, Hùng | Làm kịch bản']],
    ['Lan đặt phòng nhé', ['Lan | Đặt phòng']],
    ['nhắc Hùng đóng tiền điện trước ngày 28', ['Hùng | Đóng tiền điện | 2026-12-28']],
    ['mọi người nộp ảnh trước tối nay', ['Mọi người | Nộp ảnh | 2026-12-23']],
    ['team thiết kế gửi banner trước thứ 5', ['Team thiết kế | Gửi banner | 2026-12-24']],
    ['Lan: kiểm tra UI trước thứ 6', ['Lan | Kiểm tra UI | 2026-12-25']],
    ['Lan needs to update the budget by tomorrow', ['Lan | Update the budget | 2026-12-24']],
    ['giao cho hung mua hoa roi giao cho lan dat phong truoc ngay 25', ['Hùng | Mua hoa', 'Lan | Dat phong | 2026-12-25']],
    // Nobody named.
    ['hoàn thành dự án trước ngày 30', ['Chưa phân công | Hoàn thành dự án | 2026-12-30']],
    ['cần có người kiểm tra lại âm thanh trước thứ 6', ['Chưa phân công | Kiểm tra lại âm thanh | 2026-12-25']],
    ['cần phải mua hoa trước thứ 6', ['Chưa phân công | Mua hoa | 2026-12-25']],
  ])('"%s"', (text, tasks) => expect(heard(text)).toEqual(tasks));

  it.each<[string, string]>([
    ['Lan kiểm tra bài Hùng viết trước thứ 6', 'Lan | Kiểm tra bài Hùng viết | 2026-12-25'],
    ['Lan gọi Hùng kiểm tra âm thanh ngày mai', 'Lan | Gọi Hùng kiểm tra âm thanh | 2026-12-24'],
    ['Lan gửi file Hùng làm hôm qua cho khách trước thứ 6', 'Lan | Gửi file Hùng làm hôm qua cho khách | 2026-12-25'],
  ])('gives the work to whoever is named first: "%s"', (text, task) => expect(heard(text)).toEqual([task]));

  it.each([
    'Lan làm rất tốt', 'Hùng nói Lan làm bài đó hay lắm', 'nếu Lan làm phần này thì tốt quá', 'Hoa làm việc ở Hà Nội',
    'phần âm thanh Hùng làm chưa tốt', 'phần thiết kế Lan làm xong rồi', 'không cần Lan kiểm tra nữa', 'việc này để mai tính',
    'Hùng lo lắng quá', 'Lan đổi bài nhé', 'mình sẽ về trước 9 giờ', 'tối mai mình đi xem phim', 'ai sẽ làm slide',
    'mọi người nghe nhạc vui vẻ nhé', 'kiểm tra micro trước khi hát nhé', 'Lưu ý: kiểm tra lại số liệu',
  ])('leaves ordinary talk alone: "%s"', (text) => expect(heard(text)).toEqual([]));
});

describe('People who are not in the room', () => {
  const alone = [{ nickname: 'Thành' }];
  function solo(...lines: string[]) {
    let notes = applyMeetingStart(createDefaultRoomMeetingNotes('Phòng họp'), alone[0], { lang: 'vi-VN' }, T0).meetingNotes;
    lines.forEach((text, i) => {
      const result = applyMeetingEntryAdd(notes, { userId: 'u1', ...alone[0] }, { text, source: 'speech' }, T0 + i * 9000, alone);
      if (result.ok) notes = result.meetingNotes;
    });
    const live = notes.minutes.tasks.map(({ assignee, title }) => `${assignee} | ${title}`);
    const stopped = applyMeetingStop(notes, alone[0], alone, { autoGenerate: true }, T0 + 99_000).meetingNotes;
    expect(stopped.minutes.tasks.map(({ assignee, title }) => `${assignee} | ${title}`)).toEqual(live);
    return live;
  }

  it('gets each of them their own task', () => {
    expect(solo('giao cho Lan làm slide trước thứ 6 Hùng đặt phòng còn phần âm thanh để Minh Anh lo hạn 30 tháng 12'))
      .toEqual(['Lan | Làm slide', 'Hùng | Đặt phòng', 'Minh Anh | Phụ trách phần âm thanh']);
    expect(solo('Lan làm slide Hùng đặt phòng')).toEqual(['Lan | Làm slide', 'Hùng | Đặt phòng']);
    expect(solo('Hùng phải gửi báo giá')).toEqual(['Hùng | Gửi báo giá']);
    expect(solo('phần quay phim thì Minh Anh lo nhé')).toEqual(['Minh Anh | Quay phim']);
  });

  it('remembers somebody who was given a task before', () => {
    expect(solo('giao cho Lan làm slide', 'Lan kiểm tra lại âm thanh nữa')).toEqual(['Lan | Làm slide', 'Lan | Kiểm tra lại âm thanh nữa']);
  });

  it('does not give work to singers or to the first word of a sentence', () => {
    expect(solo('Sơn Tùng viết bài này', 'Mai gửi báo cáo', 'Khách gửi lại hợp đồng', 'Sơn Tùng làm nhạc hay quá')).toEqual([]);
  });
});

describe('Editing tasks', () => {
  const manual = { id: 'manual-1', title: 'Đặt phòng họp', assignee: 'Lan', dueDate: '25/12/2026', status: 'todo' as const };

  it('keeps hand-added tasks, edits and typed text when the minutes are generated again', () => {
    const m = meeting();
    m.say('Giao cho Lan làm slide trước thứ 6');
    const spoken = { ...m.tasks[0], title: 'Làm slide bản cuối', assignee: 'Minh', status: 'in-progress' as const };
    m.update({ tasks: [spoken, manual], touchedTaskIds: [spoken.id, manual.id], summary: 'Tôi tự viết tóm tắt' });
    m.generate();
    m.stop();
    expect(m.tasks).toHaveLength(2);
    expect(m.tasks[0]).toMatchObject({ title: 'Làm slide bản cuối', assignee: 'Minh', status: 'in-progress' });
    expect(m.tasks[1]).toMatchObject(manual);
    expect(m.minutes.summary).toBe('Tôi tự viết tóm tắt');
  });

  it('does not bring back a deleted task until it is assigned again', () => {
    const m = meeting();
    m.say('Giao cho Lan làm slide trước thứ 6');
    m.update({ tasks: [], touchedTaskIds: [m.tasks[0].id] });
    m.generate();
    expect(m.tasks).toEqual([]);
    m.say('Giao cho Lan làm slide trước thứ 6');
    expect(m.tasks).toHaveLength(1);
  });

  it('merges two people editing different tasks, and still accepts whole lists from older clients', () => {
    const m = meeting();
    const other = { ...manual, id: 'manual-2', title: 'Gửi thư mời' };
    m.update({ tasks: [manual, other], touchedTaskIds: [manual.id, other.id] });
    const seenByBoth = m.tasks;
    m.update({ tasks: [{ ...seenByBoth[0], status: 'done' }, seenByBoth[1]], touchedTaskIds: [manual.id] });
    m.update({ tasks: [seenByBoth[0], { ...seenByBoth[1], assignee: 'Minh' }], touchedTaskIds: [other.id] });
    expect(m.tasks.map(({ status, assignee }) => [status, assignee])).toEqual([['done', 'Lan'], ['todo', 'Minh']]);
    m.update({ tasks: [m.tasks[1]] });
    expect(m.tasks.map(({ id }) => id)).toEqual([other.id]);
  });
});

describe('Deadlines', () => {
  it.each([
    ['hôm nay', '2026-12-23'], ['ngày mai', '2026-12-24'], ['thứ 6', '2026-12-25'],
    ['thứ hai tuần sau', '2026-12-28'], ['cuối tuần', '2026-12-27'], ['cuối tháng', '2026-12-31'],
    ['Thứ 6 (25/12)', '2026-12-25'], ['ngày 28', '2026-12-28'], ['mùng 5', '2027-01-05'], ['25', '2026-12-25'], ['5/1', '2027-01-05'], ['2027-02-01', '2027-02-01'],
    ['31/2', null], ['sớm nhất có thể', null], ['', null],
  ])('reads "%s" as %s', (text, iso) => expect(resolveDueDateIso(text, T0)).toBe(iso));

  it('leaves relative wording alone when nobody knows when it was said', () => {
    expect(resolveDueDateIso('ngày mai', null)).toBeNull();
    expect(resolveDueDateIso('25/12/2026', null)).toBe('2026-12-25');
    expect([hasExplicitDate('thứ 6 (25/12)'), hasExplicitDate('thứ 6')]).toEqual([true, false]);
  });

  it('counts whole days and prints the Vietnamese date order', () => {
    expect([daysUntil('2026-12-25', T0), daysUntil('2026-12-23', T0), daysUntil('2026-12-20', T0)]).toEqual([2, 0, -3]);
    expect(formatIsoDateVi('2026-12-05')).toBe('05/12/2026');
  });
});
