import type {
  MeetingActionAck,
  MeetingEditableSection,
  MeetingEntryAddPayload,
  MeetingMinutesDocument,
  MeetingMinutesUpdatePayload,
  MeetingSpeechLang,
  MeetingStartPayload,
  MeetingStopPayload,
  MeetingTaskItem,
  MeetingTaskStatus,
  MeetingTranscriptEntry,
  MeetingTranscriptSource,
  RoomMeetingNotesState,
} from './types.js';

export const MAX_MEETING_ENTRIES = 500;
export const MAX_MEETING_ENTRY_CHARS = 600;
export const MAX_MEETING_TASKS = 100;
export const SPEECH_DEDUPE_WINDOW_MS = 2500;

const MAX_TITLE_CHARS = 140;
const MAX_SUMMARY_CHARS = 3000;
const MAX_DISCUSSION_ITEMS = 40;
const MAX_DECISION_ITEMS = 30;
const MAX_POINT_CHARS = 400;
const MAX_TASK_TITLE_CHARS = 240;
const MAX_TASK_ASSIGNEE_CHARS = 64;
const MAX_TASK_DUE_CHARS = 64;
const MAX_TASK_ORIGIN_CHARS = 320;
const MAX_DISMISSED_TASKS = 300;
const EDITABLE_SECTIONS: MeetingEditableSection[] = ['summary', 'discussionPoints', 'decisions'];

const DEFAULT_VI_TITLE = 'Biên bản họp & Phân giao nhiệm vụ';
const DEFAULT_UNASSIGNED_VI = 'Chưa phân công';
const DEFAULT_UNASSIGNED_EN = 'Unassigned';

function randomAlphaNum(len = 8): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const gCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(len);
    gCrypto.getRandomValues(bytes);
    for (let i = 0; i < len; i += 1) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  }
  for (let i = 0; i < len; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function createSafeId(prefix: string): string {
  const gCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    return `${prefix}-${gCrypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${randomAlphaNum(8)}`;
}

function cleanSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeSpeakerName(raw?: string): string {
  const cleaned = cleanSingleLine(raw, 32);
  return cleaned || 'Thành viên';
}

export function stripVietnameseDiacritics(input: string): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

interface FoldedTextMap {
  nfc: string;
  folded: string;
  /** Maps each index in `folded` (plus `folded.length`) to its UTF-16 index in `nfc`. */
  map: number[];
}

function foldWithIndexMap(input: string): FoldedTextMap {
  const nfc = input.normalize('NFC');
  let folded = '';
  const map: number[] = [];
  for (let i = 0; i < nfc.length; i += 1) {
    const piece = stripVietnameseDiacritics(nfc[i]).toLowerCase();
    for (let k = 0; k < piece.length; k += 1) {
      folded += piece[k];
      map.push(i);
    }
  }
  map.push(nfc.length);
  return { nfc, folded, map };
}

function sliceOriginalByFoldedRange(ftm: FoldedTextMap, start: number, end: number): string {
  const clampedStart = Math.max(0, Math.min(start, ftm.folded.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, ftm.folded.length));
  const origStart = ftm.map[clampedStart] ?? 0;
  const origEnd = ftm.map[clampedEnd] ?? ftm.nfc.length;
  return ftm.nfc.slice(origStart, origEnd);
}

function normalizeDedupeSpeechText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?…]+$/u, '')
    .trim()
    .toLowerCase();
}

function normalizeComparisonKey(text: string): string {
  return stripVietnameseDiacritics(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function capitalizeFirst(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function titleCaseName(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, '');
  if (!cleaned) return '';
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function createDefaultMeetingMinutes(roomName?: string): MeetingMinutesDocument {
  const cleanRoom = cleanSingleLine(roomName, 80);
  const title = cleanRoom
    ? cleanRoom.toLowerCase().startsWith('biên bản')
      ? cleanRoom.slice(0, MAX_TITLE_CHARS)
      : `Biên bản họp — ${cleanRoom}`.slice(0, MAX_TITLE_CHARS)
    : DEFAULT_VI_TITLE;

  return {
    title,
    summary: '',
    discussionPoints: [],
    decisions: [],
    tasks: [],
    generatedAt: null,
    updatedAt: null,
  };
}

export function createDefaultRoomMeetingNotes(roomName?: string): RoomMeetingNotesState {
  return {
    isRecording: false,
    lang: 'vi-VN',
    startedAt: null,
    startedBy: null,
    stoppedAt: null,
    stoppedBy: null,
    entries: [],
    minutes: createDefaultMeetingMinutes(roomName),
  };
}

export function normalizeMeetingTranscriptSource(raw: unknown): MeetingTranscriptSource {
  switch (raw) {
    case 'manual':
    case 'livestream':
    case 'file':
    case 'offline-mic':
      return raw;
    default:
      return 'speech';
  }
}

function isLiveTranscriptSource(source: MeetingTranscriptSource): boolean {
  return source === 'speech' || source === 'livestream' || source === 'offline-mic';
}

export function getMeetingSourceBadgeLabelVi(source: MeetingTranscriptSource): string {
  return {
    speech: '🎙 Giọng nói',
    'offline-mic': '🎙 Mic Offline',
    livestream: '📺 Live Stream',
    file: '📁 File ghi âm',
    manual: '✍️ Ghi chú',
  }[source];
}

function formatTranscriptSourceSuffix(source: MeetingTranscriptSource): string {
  return source === 'speech' || source === 'manual' ? '' : ` (${getMeetingSourceBadgeLabelVi(source)})`;
}

export function cloneRoomMeetingNotes(
  state?: RoomMeetingNotesState | null,
  roomName?: string
): RoomMeetingNotesState {
  if (!state || typeof state !== 'object') {
    return createDefaultRoomMeetingNotes(roomName);
  }
  const fallbackMinutes = createDefaultMeetingMinutes(roomName);
  const srcMinutes = state.minutes;

  const entries: MeetingTranscriptEntry[] = Array.isArray(state.entries)
    ? state.entries.map((e) => ({
        id: typeof e.id === 'string' && e.id ? e.id : createSafeId('entry'),
        speakerId: typeof e.speakerId === 'string' ? e.speakerId : '',
        speakerName: sanitizeSpeakerName(e.speakerName),
        text: cleanSingleLine(e.text, MAX_MEETING_ENTRY_CHARS),
        createdAt: typeof e.createdAt === 'number' && Number.isFinite(e.createdAt) ? e.createdAt : 0,
        source: normalizeMeetingTranscriptSource(e.source),
      }))
    : [];

  const tasks: MeetingTaskItem[] = Array.isArray(srcMinutes?.tasks)
    ? srcMinutes.tasks.map((t) => ({
        id: typeof t.id === 'string' && t.id ? t.id : createSafeId('task'),
        title: cleanSingleLine(t.title, MAX_TASK_TITLE_CHARS),
        assignee: cleanSingleLine(t.assignee, MAX_TASK_ASSIGNEE_CHARS) || DEFAULT_UNASSIGNED_VI,
        dueDate: cleanSingleLine(t.dueDate, MAX_TASK_DUE_CHARS),
        status:
          t.status === 'in-progress' || t.status === 'done' ? t.status : ('todo' as MeetingTaskStatus),
        ...(typeof t.sourceEntryId === 'string' && t.sourceEntryId
          ? { sourceEntryId: t.sourceEntryId }
          : {}),
        ...(typeof t.originKey === 'string' && t.originKey ? { originKey: t.originKey } : {}),
      }))
    : [];
  const editedSections = EDITABLE_SECTIONS.filter((section) => srcMinutes?.editedSections?.includes(section));
  const dismissedTasks = Object.entries(srcMinutes?.dismissedTasks ?? {})
    .filter(([key, at]) => key && typeof at === 'number' && Number.isFinite(at))
    .slice(-MAX_DISMISSED_TASKS);

  const minutes: MeetingMinutesDocument = {
    title: cleanSingleLine(srcMinutes?.title, MAX_TITLE_CHARS) || fallbackMinutes.title,
    summary:
      typeof srcMinutes?.summary === 'string'
        ? srcMinutes.summary.slice(0, MAX_SUMMARY_CHARS)
        : '',
    discussionPoints: Array.isArray(srcMinutes?.discussionPoints)
      ? srcMinutes.discussionPoints
          .filter((p): p is string => typeof p === 'string')
          .map((p) => cleanSingleLine(p, MAX_POINT_CHARS))
          .filter(Boolean)
      : [],
    decisions: Array.isArray(srcMinutes?.decisions)
      ? srcMinutes.decisions
          .filter((d): d is string => typeof d === 'string')
          .map((d) => cleanSingleLine(d, MAX_POINT_CHARS))
          .filter(Boolean)
      : [],
    tasks,
    generatedAt:
      typeof srcMinutes?.generatedAt === 'number' && Number.isFinite(srcMinutes.generatedAt)
        ? srcMinutes.generatedAt
        : null,
    updatedAt:
      typeof srcMinutes?.updatedAt === 'number' && Number.isFinite(srcMinutes.updatedAt)
        ? srcMinutes.updatedAt
        : null,
    ...(typeof srcMinutes?.updatedBy === 'string' && srcMinutes.updatedBy
      ? { updatedBy: srcMinutes.updatedBy }
      : {}),
    ...(editedSections.length > 0 ? { editedSections } : {}),
    ...(dismissedTasks.length > 0 ? { dismissedTasks: Object.fromEntries(dismissedTasks) } : {}),
  };

  return {
    isRecording: Boolean(state.isRecording),
    lang: state.lang === 'en-US' ? 'en-US' : 'vi-VN',
    startedAt:
      typeof state.startedAt === 'number' && Number.isFinite(state.startedAt)
        ? state.startedAt
        : null,
    startedBy: typeof state.startedBy === 'string' && state.startedBy ? state.startedBy : null,
    stoppedAt:
      typeof state.stoppedAt === 'number' && Number.isFinite(state.stoppedAt)
        ? state.stoppedAt
        : null,
    stoppedBy: typeof state.stoppedBy === 'string' && state.stoppedBy ? state.stoppedBy : null,
    entries,
    minutes,
  };
}

// ============================================================================
// Heuristic VI/EN Minutes & Task Assignment Extractor
// ============================================================================

const TRIVIAL_FILLER_CLAUSES = new Set([
  'alo',
  'a lo',
  'alo alo',
  'alo 1 2 3',
  'alo 123',
  'test mic',
  'thu mic',
  'kiem tra mic',
  'nghe ro khong',
  'co nghe ro khong',
  'moi nguoi nghe ro khong',
  'nghe duoc khong',
  'u',
  'uh',
  'uhm',
  'um',
  'a',
  'ah',
  'o',
  'oh',
  'ok',
  'okay',
  'oke',
  'oki',
  'ok nhe',
  'ok nha',
  'da',
  'vang',
  'da vang',
  'vang a',
  'da a',
  'yes',
  'yeah',
  'yep',
  'hi',
  'hello',
  'xin chao',
  'chao moi nguoi',
]);

/** Words that form compounds after "giao" / "nhờ" and must never be mistaken for a person's name. */
const NON_PERSON_AFTER_GIAO = new Set([
  'dien',
  'dich',
  'tiep',
  'thong',
  'thuc',
  'nhan',
  'hang',
  'luu',
  'ban',
  'thua',
  'khoan',
  'keo',
  'uoc',
  'phoi',
  'tranh',
  'vien',
  'nhiem',
  'viec',
  'phan',
  'bai',
  'cai',
  'nay',
  'do',
  'cho',
  'lai',
]);

const GENERIC_ROLE_TOKENS = new Set([
  'host',
  'guest',
  'member',
  'dj',
  'admin',
  'user',
  'ban',
  'anh',
  'chi',
  'em',
  'team',
  'nhom',
]);

const ACTION_START_FOLDED_REGEX =
  /^(?:se|phu trach|dam nhan|chiu trach nhiem|lam|xu ly|chuan bi|kiem tra|kiem thu|gui|hoan thanh|thiet ke|viet|sua|tao|cap nhat|trien khai|review|deploy|test|build|fix|check|update|prepare|finish|handle|write|to\s+\w+)\b/;

/** Verbs that open an assigned action. Kept accented so the name "Việt" is never read as "viết". */
const ACTION_VERBS = [
  'phụ trách', 'đảm nhận', 'chịu trách nhiệm', 'làm', 'xử lý', 'xử lí', 'chuẩn bị', 'kiểm tra', 'kiểm thử',
  'kiểm kê', 'gửi', 'hoàn thành', 'hoàn thiện', 'thiết kế', 'viết', 'sửa', 'tạo', 'cập nhật', 'triển khai',
  'gọi', 'liên hệ', 'nộp', 'soạn', 'lập', 'lên kế hoạch', 'lên lịch', 'đọc', 'đặt', 'mua', 'in ấn', 'đăng',
  'tìm', 'tổng hợp', 'theo dõi', 'báo cáo', 'báo giá', 'báo lại', 'hỗ trợ', 'phối hợp', 'quản lý', 'nghiên cứu',
  'khảo sát', 'rà soát', 'tổ chức', 'đánh giá', 'bổ sung', 'chỉnh', 'dịch', 'vẽ', 'quay', 'chụp', 'dựng',
  'thanh toán', 'cài', 'cấu hình', 'hướng dẫn', 'đào tạo', 'phân tích', 'đề xuất', 'mời', 'nhắn', 'nhắc',
  'giải quyết', 'trình bày', 'duyệt', 'chạy', 'trao đổi', 'bàn giao', 'giao hàng', 'lấy', 'mang', 'nhập liệu',
  'tính', 'ghi', 'dọn', 'gặp', 'ký', 'review', 'deploy', 'test', 'build', 'fix', 'check', 'update', 'prepare',
  'finish', 'handle', 'write', 'send', 'call', 'design', 'upload',
  'lo phần', 'lo việc', 'lo khâu', 'lo mảng', 'lo vụ', 'lo chuyện', 'lo liệu', 'lo cho',
  'sắp xếp', 'thu tiền', 'thu thập', 'lắp đặt', 'sao lưu', 'chuyển khoản', 'book', 'order', 'post',
];
/** Without accents these read as other words ("đo" → "do", "in", "trả" → "tra"). */
const ACCENTED_ONLY_VERBS = [
  'đóng', 'in', 'thuê', 'đón', 'trả', 'tuyển', 'lắp', 'xin', 'chọn', 'lọc', 'hẹn', 'thêm', 'xoá', 'xóa', 'đổi',
  'treo', 'dán', 'chuyển', 'xuất', 'đo', 'nhập',
];
const ACTION_VERB_REGEX = new RegExp(`^(${[...ACTION_VERBS, ...ACCENTED_ONLY_VERBS].join('|')})(?=\\s|$)`, 'iu');
const ACTION_VERB_FOLDED_REGEX = new RegExp(
  `^(${ACTION_VERBS.map((verb) => stripVietnameseDiacritics(verb)).join('|')})(?=\\s|$)`,
  'i'
);

function hasDiacritics(text: string): boolean {
  const nfc = text.normalize('NFC');
  return nfc !== stripVietnameseDiacritics(nfc);
}

/** The verb `text` opens with, or ''. Accents only count when the speaker's text carries any. */
function leadingActionVerb(text: string): string {
  const nfc = text.normalize('NFC');
  const regex = hasDiacritics(nfc) ? ACTION_VERB_REGEX : ACTION_VERB_FOLDED_REGEX;
  return regex.exec(nfc)?.[1] ?? '';
}

/** `[À-Ỹ]` alone will not do: that range also holds "đ", "ý" and every other lower-case accented letter. */
function startsWithCapital(token: string): boolean {
  return /^\p{Lu}/u.test(token.normalize('NFC'));
}

/** One capitalised Vietnamese syllable ("Anh", "Hùng"), which rules out "UI", "Excel" or "Facebook". */
function looksLikeNameSyllable(token: string): boolean {
  return startsWithCapital(token) && /^[A-ZÀ-Ỹ][a-zà-ỹ]*$/u.test(token.normalize('NFC')) &&
    /^(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnpqrstvx])?[aeiouy]{1,3}(?:ch|ng|nh|[cmnpt])?$/.test(
      stripVietnameseDiacritics(token).toLowerCase()
    );
}

/** "… chưa", "… không"; but in "kiểm tra xem web có chạy không" the question is the work itself. */
function endsAsQuestion(action: string): boolean {
  const text = action.normalize('NFC').toLowerCase().trim();
  return hasDiacritics(text)
    ? /\s(?:chưa|không|hả)(?:\s+(?:nhé|nha|ạ|đó|đấy|mà|anh|chị|em|bạn))*$/u.test(text) && !/\s(?:xem|liệu|có|đã)\s/u.test(text)
    : /\s(?:chua|khong)(?:\s+(?:nhe|nha|a|do|day))*$/.test(text) && !/\s(?:xem|lieu|co|da)\s/.test(text);
}

const PERSONAL_PLAN =
  /^(?:về|đi|đến|ở|nghe|hát|ngủ|ăn|uống|xem(?!\s+(?:lại|xét|qua))|chơi|nghỉ|là|được|bị|thích|biết|quay lại|vào|ra|thấy|nghĩ)(?=\s|$)/u;

/** "làm rất tốt", "viết hay quá", "làm việc ở Hà Nội": talk about someone's work, not work to do. */
function isRemarkOnWork(text: string): boolean {
  const verb = leadingActionVerb(text);
  if (!verb) return false;
  const rest = text.slice(verb.length).trim();
  return /^(?:rất|khá|quá|hơi)\s/u.test(rest) ||
    /^(?:tốt|hay|đẹp|giỏi|ổn|nhanh|chậm|dở|kém)(?:\s+(?:đó|đấy|nhỉ))*$/u.test(rest) ||
    /(?:^|\s)(?:tốt|hay|đẹp|giỏi|ổn|nhanh|chậm|dở|kém)\s+(?:lắm|quá|ghê|thật)(?:\s+(?:đó|đấy|nhỉ))*$/u.test(rest) ||
    (verb === 'làm' && /^việc\s+(?:ở|tại|với|cùng|cho|trong|từ|được)\s/u.test(rest));
}

/** Work already done, declined, or merely asked about is not an assignment. */
function isNotAnAssignment(action: string): boolean {
  const text = action.normalize('NFC').toLowerCase().trim();
  if (endsAsQuestion(text) || isRemarkOnWork(text)) return true;
  // "mình sẽ về trước 9 giờ" is a plan, not work; "mình sẽ đi mua hoa" is work.
  const outing = PERSONAL_PLAN.exec(text);
  if (outing && !leadingActionVerb(text.slice(outing[0].length).trim())) return true;
  return hasDiacritics(text)
    ? /^(?:(?:làm|gửi|viết)\s+)?(?:không|chưa|chẳng|đừng|đã|đang|vừa)\s/u.test(text) ||
        /\srồi(?:\s+(?:nhé|nha|ạ|đó|đấy|mà|anh|chị|em|bạn))*$/u.test(text)
    : /^(?:khong|chua|chang)\s/.test(text) || /\sroi(?:\s+(?:nhe|nha|a|do|day))*$/.test(text);
}

/** The words before "giao cho …" that refuse it ("không cần") or ask about it ("có"). */
function findDelegationDoubt(head: string): { index: number; refused: boolean } | null {
  const text = head.normalize('NFC').toLowerCase();
  // "chốt vậy được không | giao cho Lan …": that "không" closes the previous question.
  const match = hasDiacritics(text)
    ? /(?:^|(?<!(?:được|xong|ổn|hết))\s)(không|chưa|đừng|khỏi|chẳng|có)(?:\s+(?:cần|phải|nên|được|muốn|định))*\s*$/u.exec(text)
    : /(?:^|(?<!(?:duoc|xong|on|het))\s)(khong|chua|dung|khoi|chang|co|don't|do not|never)(?:\s+(?:can|phai|nen|duoc|muon|dinh))*\s*$/.exec(text);
  return match && { index: match.index + match[0].search(/\S/), refused: !/^c[oó]$/.test(match[1]) };
}

function isFillerClause(clause: string): boolean {
  const folded = normalizeComparisonKey(clause);
  const compactChars = folded.replace(/\s+/g, '');
  if (compactChars.length < 3) return true;
  if (TRIVIAL_FILLER_CLAUSES.has(folded)) return true;
  if (/^(?:alo|ok|okay|oke|u|a|o|da|vang|uhm|um)(?:\s+(?:alo|ok|okay|nhe|nha|a|vang|da|moi nguoi))*$/.test(folded)) {
    return true;
  }
  if (/^(?:(?:alo|a lo|hi|hello|xin chao)\s+)*(?:moi nguoi\s+|ca nha\s+)?(?:co\s+)?nghe\s+(?:ro|duoc|thay)\s+khong(?:\s+a|\s+nhi|\s+moi nguoi|\s+ca nha)*$/.test(folded)) {
    return true;
  }
  return false;
}

interface CandidateAlias {
  aliasFolded: string;
  canonicalName: string;
}

interface ParticipantMatcher {
  canonicalNames: string[];
  exactMap: Map<string, string>;
  tokenMap: Map<string, string>;
  sortedAliases: CandidateAlias[];
}

/** A file or live stream carries many voices under one label, so "mình sẽ…" there names nobody. */
function isPersonalSource(source: MeetingTranscriptSource): boolean {
  return source !== 'file' && source !== 'livestream';
}

function buildParticipantMatcher(
  participants: Array<{ nickname: string }>,
  entries: MeetingTranscriptEntry[]
): ParticipantMatcher {
  const canonicalNames: string[] = [];
  const exactMap = new Map<string, string>();
  const tokenCandidates = new Map<string, Set<string>>();

  const registerName = (rawName: string) => {
    const clean = cleanSingleLine(rawName, 64);
    if (!clean) return;
    const folded = normalizeComparisonKey(clean);
    if (!folded) return;
    if (!exactMap.has(folded)) {
      exactMap.set(folded, clean);
      canonicalNames.push(clean);
    }
    const canonical = exactMap.get(folded)!;
    const tokens = folded.split(/\s+/).filter((t) => t.length >= 2 && !GENERIC_ROLE_TOKENS.has(t));
    for (const tok of tokens) {
      let set = tokenCandidates.get(tok);
      if (!set) {
        set = new Set();
        tokenCandidates.set(tok, set);
      }
      set.add(canonical);
    }
  };

  for (const p of participants) {
    if (p && typeof p.nickname === 'string') {
      registerName(p.nickname);
    }
  }
  for (const e of entries) {
    if (e && typeof e.speakerName === 'string' && isPersonalSource(e.source)) {
      registerName(e.speakerName);
    }
  }

  const tokenMap = new Map<string, string>();
  for (const [tok, owners] of tokenCandidates.entries()) {
    if (exactMap.has(tok)) {
      tokenMap.set(tok, exactMap.get(tok)!);
    } else if (owners.size === 1) {
      tokenMap.set(tok, Array.from(owners)[0]);
    }
  }

  const aliasMap = new Map<string, string>();
  for (const [foldedFull, canonical] of exactMap.entries()) {
    aliasMap.set(foldedFull, canonical);
  }
  for (const [tok, canonical] of tokenMap.entries()) {
    if (!aliasMap.has(tok)) {
      aliasMap.set(tok, canonical);
    }
  }

  const sortedAliases: CandidateAlias[] = Array.from(aliasMap.entries())
    .map(([aliasFolded, canonicalName]) => ({ aliasFolded, canonicalName }))
    .sort((a, b) => b.aliasFolded.length - a.aliasFolded.length);

  return {
    canonicalNames,
    exactMap,
    tokenMap,
    sortedAliases,
  };
}

function resolveSpokenAssignee(rawSpoken: string, matcher: ParticipantMatcher): string {
  const cleaned = rawSpoken.trim().replace(/^@+/, '').replace(/[,:;]+$/, '').trim();
  if (!cleaned) return '';
  const foldedFull = normalizeComparisonKey(cleaned);
  if (matcher.exactMap.has(foldedFull)) {
    return matcher.exactMap.get(foldedFull)!;
  }
  if (matcher.tokenMap.has(foldedFull)) {
    return matcher.tokenMap.get(foldedFull)!;
  }
  // Strip optional Vietnamese honorific if followed by actual name
  const strippedHonorific = cleaned.replace(/^(?:anh|chị|chi|bạn|ban|em|chú|chu|cô|co)\s+/iu, '').trim();
  const foldedStripped = normalizeComparisonKey(strippedHonorific);
  if (foldedStripped) {
    if (matcher.exactMap.has(foldedStripped)) {
      return matcher.exactMap.get(foldedStripped)!;
    }
    if (matcher.tokenMap.has(foldedStripped)) {
      return matcher.tokenMap.get(foldedStripped)!;
    }
    return titleCaseName(strippedHonorific);
  }
  return titleCaseName(cleaned);
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanTrailingParticles(input: string): string {
  return input
    .trim()
    .replace(/[\s,.\-:;]+$/g, '')
    .replace(/(?:^|\s+)(?:nhé|nha|nhá|nhỉ|ạ|hen|nghen|luôn|cho)(?:\s+mọi\s+người)?$/iu, '')
    .replace(/[\s,.\-:;]+$/g, '')
    .trim();
}

const DUE_CLOCK = String.raw`\d{1,2}\s*(?:gio|h|:)(?:\s*(?:\d{2}|ruoi))?(?:\s*phut)?`;
const DUE_PART = '(?:sang|trua|chieu|toi|dem)';
const DUE_NUMERIC = String.raw`\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?`;
const DUE_DAY = [
  'hom nay', 'hom sau', 'ngay (?:mai|kia|mot)', 'mai', `${DUE_PART} nay`,
  String.raw`thu\s*(?:hai|ba|tu|nam|sau|bay|[2-7])`, 'chu nhat',
  '(?:dau|giua|cuoi) (?:tuan|thang|nam|quy)(?: (?:nay|sau|toi))?', '(?:tuan|thang|quy|nam) (?:nay|sau|toi)',
  String.raw`\d{4}-\d{2}-\d{2}`, `(?:ngay )?${DUE_NUMERIC}`,
  String.raw`(?:(?:ngay|mung|mong) )?\d{1,2} thang \d{1,2}(?: nam \d{4})?`, String.raw`(?:ngay|mung|mong) \d{1,2}`,
].join('|');
const DUE_PHRASE = `(?:(?:${DUE_CLOCK}\\s+)?(?:${DUE_PART}\\s+)?(?:${DUE_DAY})(?:\\s+(?:tuan|thang) (?:nay|sau|toi))?` +
  `(?:\\s*[(,]?\\s*(?:ngay )?${DUE_NUMERIC}\\)?)?|${DUE_CLOCK}(?:\\s+${DUE_PART})?)(?![a-z0-9])`;
const DUE_PHRASE_AT_START = new RegExp(`^\\s*${DUE_PHRASE}`, 'i');
/** After "bài Hùng viết …" these mean the verb has no object, so the words describe the thing. */
const VERB_WITHOUT_OBJECT =
  /^\s*(?:$|(?:trước|hạn|deadline|vào|trong|ngày|hôm|sáng|chiều|tối|thứ|tuần|tháng|lúc|khi|ở|tại|cho|từ|với|để|bằng|theo|rồi|xong|by|before|truoc|han|ngay|hom|thu|tuan)(?=\s|$))/iu;

interface DueDateExtraction {
  dueDate: string;
  cleanedText: string;
}

function extractDueDateWithSpan(input: string): DueDateExtraction {
  const trimmed = input.trim();
  if (!trimmed) return { dueDate: '', cleanedText: '' };

  const ftm = foldWithIndexMap(trimmed);
  const { folded } = ftm;

  // Ordered from most explicit deadline markers to standalone date/day mentions
  const patterns: Array<{
    regex: RegExp;
    groupIdx: number;
    rejectGroupRegex?: RegExp;
    canStripWholeMatch: boolean;
  }> = [
    {
      regex:
        /\b(han chot|han cuoi|han nop|han hoan thanh|han|deadline|cham nhat)\b\s*(?:la\b|:|-)?\s*([^.,;!?]{2,28})/i,
      groupIdx: 2,
      canStripWholeMatch: true,
    },
    {
      regex: /\btruoc\s+(?:ngay\s+(?=\d{1,2}(?:\s*[/-]|\s+thang)))?([^.,;!?]{2,28})/i,
      groupIdx: 1,
      rejectGroupRegex: /^(?:khi|luc|do|day|nay|tien|mat)\b/i,
      canStripWholeMatch: true,
    },
    {
      regex: new RegExp(`\\b(?:vao|trong|luc)\\s+(${DUE_PHRASE})`, 'i'),
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex: /\b(?:ngay\s+)?(\d{1,2}\s+thang\s+\d{1,2}(?:\s+nam\s+\d{4})?)\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex:
        /\b(?:vao|trong)\s+((?:sang|chieu|toi|cuoi)?\s*(?:hom nay|ngay mai|mai|thu\s*(?:hai|ba|tu|nam|sau|bay|[2-7])(?:\s+tuan\s+(?:nay|sau|toi))?|chu nhat(?:\s+tuan\s+(?:nay|sau|toi))?)|cuoi tuan(?:\s+nay)?|tuan\s+(?:nay|sau|toi)|ngay\s+\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex:
        /\b(?:by|before|due(?:\s+on|\s+by)?)\s+((?:end of (?:day|week|month)|next week|this week|today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(?:morning|afternoon|evening))?|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{4}-\d{2}-\d{2})\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex:
        /\b(?:ngay\s+)?(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{4}-\d{2}-\d{2})\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex:
        /\b((?:sang|chieu|toi)\s+(?:nay|mai)|hom nay|ngay mai|(?:sang|chieu|toi)\s+thu\s*(?:hai|ba|tu|nam|sau|bay|[2-7])|(?<!(?:lan|buoc|phan|uu tien|thu)\s)thu\s*(?:hai|ba|tu|nam|sau|bay|[2-7])(?:\s+tuan\s+(?:nay|sau|toi))?|chu nhat(?:\s+tuan\s+(?:nay|sau|toi))?|cuoi tuan(?:\s+nay)?|tuan\s+(?:nay|sau|toi))\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
    {
      regex:
        /\b(today|tomorrow|tonight|end of (?:day|week)|next week|(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i,
      groupIdx: 1,
      canStripWholeMatch: true,
    },
  ];

  for (const pat of patterns) {
    const execRes = pat.regex.exec(folded);
    if (!execRes) continue;
    // Guard bare "han" against accented non-deadline words like "hân" or "hàn"
    if (pat.groupIdx === 2 && (execRes[1] ?? '').toLowerCase() === 'han') {
      const cueOrig = sliceOriginalByFoldedRange(
        ftm,
        execRes.index,
        execRes.index + execRes[1].length
      ).toLowerCase();
      const hasDiacritics = ftm.nfc !== stripVietnameseDiacritics(ftm.nfc);
      if (hasDiacritics && cueOrig !== 'hạn') {
        continue;
      }
    }
    const rawGroupFolded = execRes[pat.groupIdx] ?? '';
    if (!rawGroupFolded.trim()) continue;
    if (pat.rejectGroupRegex && pat.rejectGroupRegex.test(rawGroupFolded.trim())) {
      continue;
    }

    const fullStart = execRes.index;
    let fullEnd = fullStart + execRes[0].length;
    const relGroupIdx = execRes[0].lastIndexOf(rawGroupFolded);
    const groupStart = relGroupIdx >= 0 ? fullStart + relGroupIdx : fullStart;
    let groupEnd = groupStart + rawGroupFolded.length;
    // Speech has no punctuation, so stop at the end of a recognisable date instead of at a comma.
    const exactPhrase = DUE_PHRASE_AT_START.exec(folded.slice(groupStart));
    if (exactPhrase && groupStart + exactPhrase[0].length !== groupEnd) {
      groupEnd = groupStart + exactPhrase[0].length;
      fullEnd = groupEnd;
    }

    let dueOrig = cleanTrailingParticles(sliceOriginalByFoldedRange(ftm, groupStart, groupEnd));
    dueOrig = dueOrig.replace(/^on\s+/i, '').trim();
    if (!dueOrig || /^thứ\s+tự$/iu.test(dueOrig)) continue;

    let cleanedText = ftm.nfc;
    if (pat.canStripWholeMatch) {
      const before = ftm.nfc.slice(0, ftm.map[fullStart] ?? 0).trim();
      const after = cleanTrailingParticles(ftm.nfc.slice(ftm.map[fullEnd] ?? ftm.nfc.length));
      // Strip if the deadline phrase sits near the end of the task sentence
      if (!after && before.length >= 4) {
        cleanedText = cleanTrailingParticles(before);
      } else if (!before && after.length >= 4) {
        cleanedText = after;
      }
    }

    return {
      dueDate: dueOrig.slice(0, MAX_TASK_DUE_CHARS),
      cleanedText: cleanedText || ftm.nfc,
    };
  }

  return { dueDate: '', cleanedText: cleanTrailingParticles(ftm.nfc) };
}

/** Extracts a Vietnamese or English deadline/due-date phrase from a clause, or '' if none. */
export function extractDueDateMention(input: string): string {
  return extractDueDateWithSpan(input).dueDate;
}

function normalizeExtractedTaskTitle(rawAction: string): { title: string; dueDate: string } {
  let working = rawAction
    .trim()
    .replace(/^[,:\-–—\s]+/, '')
    .replace(/^(?:là|la|việc|viec|phần|phan\s+việc|to\s+be)\s+/iu, '')
    .trim();

  const { dueDate, cleanedText } = extractDueDateWithSpan(working);
  working = cleanTrailingParticles(cleanedText);
  // Strip leading English infinitive "to " when left over from "assign to X to <action>"
  working = working.replace(/^to\s+(?=[a-zA-Z]{2,})/i, '').trim();

  if (working.replace(/[^A-Za-zÀ-Ỹà-ỹ0-9]/g, '').length < 2) {
    return { title: '', dueDate };
  }

  return {
    title: capitalizeFirst(working).slice(0, MAX_TASK_TITLE_CHARS),
    dueDate,
  };
}

function stripLeadingConversationalPrefix(clause: string): string {
  let out = clause.trim();
  // Iteratively strip conversational acknowledgements & decision framing so embedded tasks still match
  for (let i = 0; i < 3; i += 1) {
    const next = out
      .replace(
        /^(?:ok|okay|oke|ừ|à|ờ|dạ|vâng|vậy|thì|rồi|vậy\s+thì|thế\s+thì|như\s+vậy|tóm\s+lại|chốt\s+lại|chốt\s+là|chốt|thống\s+nhất\s+là|thống\s+nhất|quyết\s+định\s+là|quyết\s+định|đồng\s+ý\s+là|đồng\s+ý|agreed(?:\s+that)?|decided(?:\s+that)?|so|well)[,:\s]+/iu,
        ''
      )
      .trim();
    if (next === out || !next) break;
    out = next;
  }
  return out;
}

function stripLeadingSubjectAuxVerb(rawActionClause: string): string {
  const actionClause = rawActionClause
    .normalize('NFC')
    .trim()
    .replace(/^(?:(?:sẽ|phải|cần|nhớ|hãy|giúp|cố gắng)\s+)+(?=\S)/iu, '');
  const ftm = foldWithIndexMap(actionClause);
  // Strip auxiliary framing verbs ("sẽ", "will") while keeping content verbs ("thiết kế", "gửi", "prepare")
  const auxMatch = /^(?:se\s+|nhan\s+(?=(?:lam|phu trach|xu ly|viet|thiet ke|kiem tra|gui|chuan bi)\b)|will\s+|is\s+going\s+to\s+|is\s+responsible\s+for\s+)/i.exec(
    ftm.folded
  );
  if (auxMatch) {
    return sliceOriginalByFoldedRange(ftm, auxMatch[0].length, ftm.folded.length).trim();
  }
  return actionClause.trim();
}

interface ExtractedTaskCandidate {
  title: string;
  assignee: string;
  dueDate: string;
}

function extractTaskFromClause(
  rawClause: string,
  speakerName: string,
  matcher: ParticipantMatcher,
  defaultUnassigned: string
): ExtractedTaskCandidate | null {
  const clause = stripLeadingConversationalPrefix(rawClause);
  if (!clause) return null;

  const ftm = foldWithIndexMap(clause);

  // 4a. Check explicit task prefix first ("Nhiệm vụ: ...", "Todo: ...", "Task: ...", "Action: ...")
  //     and then allow the inner body to resolve Pattern 1 / Pattern 2 assignees if present!
  const prefixMatch =
    /^((?:nhiem vu|cong viec|viec can lam|can lam|dau viec|todo|task|action(?:\s+item)?)\s*[:\-–]\s*)(.+)/i.exec(
      ftm.folded
    );
  if (prefixMatch) {
    const bodyStart = prefixMatch.index + prefixMatch[1].length;
    const bodyOrig = sliceOriginalByFoldedRange(ftm, bodyStart, ftm.folded.length).trim();
    const nested = extractCoreTaskPatterns(bodyOrig, speakerName, matcher);
    if (nested) return { ...nested, assignee: nested.assignee || defaultUnassigned };

    const mentionedParticipant = findMentionedParticipant(bodyOrig, matcher);
    const { title, dueDate } = normalizeExtractedTaskTitle(bodyOrig);
    if (!title) return null;
    return {
      title,
      assignee: mentionedParticipant || defaultUnassigned,
      dueDate,
    };
  }

  const core = extractCoreTaskPatterns(clause, speakerName, matcher);
  if (core) return { ...core, assignee: core.assignee || defaultUnassigned };

  // 4b. General obligation without explicit subject ("cần phải ...", "phải hoàn thành ...", "nhớ hoàn thành ...")
  const obligationMatch =
    /(?<!khong (?:can )?)\b((?:can phai|can co (?:nguoi|ai do|mot ban)|phai hoan thanh|nho hoan thanh|can hoan thanh)\s+)(.+)/i.exec(ftm.folded);
  if (obligationMatch) {
    const actionStart = obligationMatch.index + obligationMatch[1].length;
    const actionOrig = sliceOriginalByFoldedRange(ftm, actionStart, ftm.folded.length).trim();
    const mentioned = findMentionedParticipant(clause, matcher);
    const { title, dueDate } = normalizeExtractedTaskTitle(actionOrig);
    if (!title) return null;
    return {
      title,
      assignee: mentioned || defaultUnassigned,
      dueDate,
    };
  }

  // 4c. "hoàn thành dự án trước tháng sau": work with a stated deadline that nobody was named for
  if (/(?:^|\s)(?:truoc|han|deadline|by|before)\s/.test(ftm.folded) && leadingActionVerb(clause) && !isNotAnAssignment(clause)) {
    const { title, dueDate } = normalizeExtractedTaskTitle(clause);
    if (title && dueDate) return { title, assignee: defaultUnassigned, dueDate };
  }

  return null;
}

/** Words that turn a name into something else: "hoàn thành", "ngày mai", "chúng mình". */
const NOT_A_NAME_AFTER: Record<string, RegExp> = {
  thanh: /(?:^|\s)(?:hoan|am)$/,
  mai: /(?:^|\s)(?:ngay|sang|trua|chieu|toi|dem|som)$/,
  minh: /(?:^|\s)(?:chung|tui|tu)$/,
};
const NAME_FOLLOWS = /(?:^|\s)(?:anh|chi|em|ban|co|chu|va|voi|cung|con|cho|giao|nho)$|,$/;

/**
 * The folded text with look-alikes of this name blanked out. Folding accents lets "Hung" stand for
 * "Hùng", but it also makes "thành", "lần" or "mình" look like Thanh, Lan and Minh.
 */
function foldedWithRealNames(ftm: FoldedTextMap, { aliasFolded, canonicalName }: CandidateAlias): string {
  let { folded } = ftm;
  const canonical = ` ${canonicalName.normalize('NFC').toLowerCase()} `;
  const accented = hasDiacritics(ftm.nfc);
  for (let at = folded.indexOf(aliasFolded); at >= 0; at = folded.indexOf(aliasFolded, at + 1)) {
    const end = at + aliasFolded.length;
    if (/[a-z0-9]/.test(folded[at - 1] ?? '') || /[a-z0-9]/.test(folded[end] ?? '')) continue;
    const spoken = sliceOriginalByFoldedRange(ftm, at, end);
    const lower = spoken.toLowerCase();
    const before = folded.slice(0, at).trimEnd();
    const misspelt = accented && !canonical.includes(` ${lower} `);
    const ordinaryWord = spoken === lower &&
      (NOT_A_NAME_AFTER[aliasFolded]?.test(before) || (misspelt && before && !NAME_FOLLOWS.test(before)));
    if (lower === 'mình' || ordinaryWord) {
      folded = folded.slice(0, at) + '_'.repeat(aliasFolded.length) + folded.slice(end);
    }
  }
  return folded;
}

function findMentionedParticipant(text: string, matcher: ParticipantMatcher): string | null {
  const ftm = foldWithIndexMap(text);
  for (const candidate of matcher.sortedAliases) {
    const re = new RegExp(`(^|\\s)(${escapeRegex(candidate.aliasFolded)})(?=$|\\s)`, 'i');
    const m = re.exec(foldedWithRealNames(ftm, candidate));
    if (!m) continue;
    // "mua hoa", "thanh toán": in passing, a lower-case word is a name only where one is expected.
    const start = m.index + m[1].length;
    const spoken = sliceOriginalByFoldedRange(ftm, start, start + m[2].length);
    if (spoken !== spoken.toLowerCase() || NAME_FOLLOWS.test(ftm.folded.slice(0, start).trimEnd())) {
      return candidate.canonicalName;
    }
  }
  return null;
}

const DELEGATION_CUE_REGEX =
  /\b(giao\s+(?:(?:viec|nhiem vu|cong viec|phan viec)\s+)?cho|phan\s+cong\s+(?:(?:viec|nhiem vu|cong viec)\s+)?cho|phan\s+cong|giao|nho|assign(?:ed)?\s+to|delegate(?:d)?\s+to)\s+(?:(anh|chi|ban|em|co|chu|cau)\s+)?/gi;
const HONORIFICS = new Set(['anh', 'chị', 'bạn', 'em', 'cô', 'chú', 'cậu']);
const GROUP_ASSIGNEE_REGEX =
  /^((?:mọi người|tất cả(?: mọi người)?|cả (?:nhóm|team|đội|phòng|nhà|lớp)|toàn (?:đội|nhóm|team|bộ)|moi nguoi|tat ca(?: moi nguoi)?|ca (?:nhom|team|doi|phong)|everyone|everybody))[,:]?\s+(.+)/iu;
const DEPARTMENT_REGEX = /^(?:nhóm|team|đội|phòng|bộ phận|khối|nhom|doi|phong|bo phan)\s+/iu;
const NOT_A_NAME_AFTER_CHO = new Set(['đó', 'này', 'việc', 'nhiệm', 'lại', 'cái', 'bài', 'phần', 'bên', 'ai', 'khách', 'người', 'do', 'nay', 'viec']);

const LABEL_IS_NOT_A_NAME = /^(?:sáng|trưa|chiều|tối|đêm|thứ|ngày|tuần|tháng|chú ý|ghi chú|lưu ý|nhắc|cần|bước|mục|phần|ưu tiên|kết luận)(?=\s|$)/iu;

interface Delegation {
  /** Empty when the speaker addressed someone without naming them ("giao cho bạn kiểm tra…"). */
  assignee: string;
  action: string;
}

/** Known participant whose name opens `text`, plus what follows it. */
function matchKnownNameAtStart(text: string, matcher: ParticipantMatcher): { name: string; rest: string } | null {
  const ftm = foldWithIndexMap(text);
  for (const candidate of matcher.sortedAliases) {
    if (!ftm.folded.startsWith(candidate.aliasFolded)) continue;
    const separator = /^(?:[,:-]?\s+|[,:-]?$)/.exec(ftm.folded.slice(candidate.aliasFolded.length));
    if (!separator) continue;
    // "mình" is a pronoun, not the person called Minh.
    if (sliceOriginalByFoldedRange(ftm, 0, candidate.aliasFolded.length).toLowerCase() === 'mình') continue;
    const rest = sliceOriginalByFoldedRange(ftm, candidate.aliasFolded.length + separator[0].length, ftm.folded.length);
    // "Lan" must not swallow "Lan Anh", who may simply not be in the room.
    const [next = ''] = rest.split(/\s+/);
    if (looksLikeNameSyllable(next) && !leadingActionVerb(rest) && /\s/.test(rest.trim())) continue;
    return { name: candidate.canonicalName, rest };
  }
  return null;
}

/** Name of someone outside the room: "Tuấn", "Thanh Hùng", or an uncapitalised "thanh hùng" before a verb. */
function matchSpokenNameAtStart(text: string): { name: string; rest: string } | null {
  const tokens = text.trim().split(/\s+/);
  const first = (tokens[0] ?? '').replace(/[,:]$/, '');
  if (tokens.length < 2 || !/^[\p{L}0-9_-]{2,25}$/u.test(first)) return null;
  const restFrom = (index: number) => tokens.slice(index).join(' ');
  let end = 1;
  if (first === tokens[0]) {
    if (looksLikeNameSyllable(first)) {
      while (end < 4 && end < tokens.length - 1 && looksLikeNameSyllable(tokens[end]) && !leadingActionVerb(restFrom(end))) {
        end += 1;
      }
    } else if (first === first.toLowerCase() && !leadingActionVerb(restFrom(1))) {
      const fillers = /^(?:cho|phần|việc|cái|phải|sẽ|cần|nhớ|hãy|ngay|luôn|bản|bài|công|những|các|một|đi|và|với|cùng|to)$/iu;
      for (let next = 2; next <= 3 && next < tokens.length; next += 1) {
        if (fillers.test(tokens[next - 1])) break;
        if (leadingActionVerb(restFrom(next))) {
          end = next;
          break;
        }
      }
    }
  }
  return { name: [...tokens.slice(0, end - 1), tokens[end - 1].replace(/[,:]$/, '')].join(' '), rest: restFrom(end) };
}

/** Reads who gets the work and what it is from the words after a cue such as "giao cho". */
function parseDelegation(
  text: string,
  cue: { word: string; honorific: string },
  speakerName: string,
  matcher: ParticipantMatcher
): Delegation | null {
  const group = GROUP_ASSIGNEE_REGEX.exec(text);
  if (group) return { assignee: capitalizeFirst(group[1].toLowerCase()), action: group[2] };

  if (DEPARTMENT_REGEX.test(text)) {
    const tokens = text.split(/\s+/);
    for (let i = 1; i < Math.min(tokens.length, 6); i += 1) {
      const action = tokens.slice(i).join(' ');
      const verb = leadingActionVerb(action);
      // "team thiết kế gửi banner": the first verb is the team's name.
      if (verb && !leadingActionVerb(action.slice(verb.length).trim())) return { assignee: capitalizeFirst(tokens.slice(0, i).join(' ')), action };
    }
    return { assignee: '', action: text };
  }

  const verb = leadingActionVerb(text);
  // "giao cho bạn kiểm tra…": the honorific was the whole address, so nobody is named.
  if (cue.honorific && verb && (verb.includes(' ') || verb[0] === verb[0].toLowerCase())) {
    return { assignee: '', action: text };
  }
  const self = /^(mình|tôi|tớ)\s+(.+)/iu.exec(text.normalize('NFC'));
  if (self) return { assignee: speakerName, action: self[2] };

  const names: string[] = [];
  let rest = text;
  for (;;) {
    const known = matchKnownNameAtStart(rest, matcher);
    let next = known;
    if (!known) {
      next = matchSpokenNameAtStart(rest);
      if (!next) break;
      const token = next.name.split(' ')[0];
      const explicit = /cho$|to$/.test(cue.word);
      const blocked = explicit
        ? NOT_A_NAME_AFTER_CHO.has(token.toLowerCase())
        : NON_PERSON_AFTER_GIAO.has(normalizeComparisonKey(token));
      const capitalised = startsWithCapital(token);
      const followedByWork = Boolean(leadingActionVerb(next.rest)) ||
        (explicit && /^(?:phần|việc|cái|to)\s/iu.test(next.rest));
      if (blocked || !(cue.honorific || capitalised || followedByWork)) break;
      if (names.length > 0 && !capitalised) break;
      next = { name: resolveSpokenAssignee(next.name, matcher), rest: next.rest };
    }
    if (!next || names.length >= 4) break;
    if (!names.includes(next.name)) names.push(next.name);
    rest = next.rest;
    // "giao cho Lan và Hùng …": keep collecting while another person follows.
    const joined = /^(?:và|với|cùng|and|&)\s+(?:(?:anh|chị|bạn|em|cô|chú)\s+)?(?=\S)/iu.exec(rest);
    if (!joined) break;
    const after = rest.slice(joined[0].length);
    if (!matchKnownNameAtStart(after, matcher) && !looksLikeNameSyllable(after.split(/\s+/)[0])) break;
    rest = after;
  }
  return names.length > 0 && rest.trim() ? { assignee: names.join(', '), action: rest } : null;
}

/** The first delegation cue in `clause` that really names someone; "giao diện" and the like are skipped. */
function findDelegation(
  clause: string,
  speakerName: string,
  matcher: ParticipantMatcher,
  fromIndex = 0
): (Delegation & { index: number }) | null {
  const ftm = foldWithIndexMap(clause);
  const accented = hasDiacritics(clause);
  DELEGATION_CUE_REGEX.lastIndex = 0;
  for (const match of ftm.folded.matchAll(DELEGATION_CUE_REGEX)) {
    if (match.index < fromIndex) continue;
    let end = match.index + match[0].length;
    let honorific = match[2] ?? '';
    if (honorific && accented) {
      const spoken = sliceOriginalByFoldedRange(ftm, end - match[0].length + match[0].lastIndexOf(honorific), end)
        .trim()
        .toLowerCase();
      if (!HONORIFICS.has(spoken)) {
        end -= match[0].length - match[0].lastIndexOf(honorific);
        honorific = '';
      }
    }
    const found = parseDelegation(
      sliceOriginalByFoldedRange(ftm, end, ftm.folded.length).trim(),
      { word: match[1].replace(/\s+/g, ' ').toLowerCase(), honorific },
      speakerName,
      matcher
    );
    if (found) return { ...found, index: ftm.map[match.index] ?? 0 };
  }
  return null;
}

/** "giao phần thiết kế cho Lan": the work comes before the person. */
function parseObjectFirstDelegation(
  clause: string,
  matcher: ParticipantMatcher
): (Delegation & { index: number }) | null {
  const match =
    /(?:^|\s)giao\s+(?:cái\s+)?(\S.{2,99}?)\s+cho\s+(?:(?:anh|chị|bạn|em|cô|chú)\s+)?(\S.*)$/iu.exec(clause.normalize('NFC'));
  if (!match) return null;
  const firstWord = normalizeComparisonKey(match[1].split(/\s+/)[0]);
  if (NON_PERSON_AFTER_GIAO.has(firstWord) && !['viec', 'phan', 'nhiem', 'bai', 'cai'].includes(firstWord)) return null;
  const known = matchKnownNameAtStart(match[2], matcher);
  let name = known?.name ?? '';
  let rest = known?.rest ?? '';
  if (!known) {
    const tokens = match[2].split(/\s+/);
    let end = 0;
    while (end < 4 && end < tokens.length && looksLikeNameSyllable(tokens[end])) end += 1;
    if (end === 0) return null;
    name = tokens.slice(0, end).join(' ');
    rest = tokens.slice(end).join(' ');
  }
  const { dueDate, cleanedText } = extractDueDateWithSpan(rest);
  const tail = dueDate ? textBeforeDueDate(rest, dueDate) : cleanedText;
  const action = leadingActionVerb(tail) ? `${tail} ${match[1]}` : match[1];
  return { assignee: name, action: dueDate ? `${action} trước ${dueDate}` : action, index: match.index };
}

const WORK_NOUN = '(?:việc|công việc|nhiệm vụ|phần|khâu|mảng)';
const WORK_FIRST_START = new RegExp(`^(?:(?:còn|và|rồi)\\s+)?(?:cái\\s+)?(${WORK_NOUN})\\s+(?=\\S)`, 'iu');
const WORK_BEFORE_NAME = new RegExp(`(?:^|\\s)${WORK_NOUN}\\s+\\S`, 'iu');
/** "… còn phần âm thanh để Hùng lo" in the middle of a turn. */
const NEXT_WORK_FIRST = new RegExp(`\\s(?=(?:còn|và|rồi)\\s+(?:cái\\s+)?${WORK_NOUN}\\s)`, 'giu');
const TAKES_IT_ON = /^(?:sẽ\s+)?(?:lo|làm|phụ trách|đảm nhận|xử lý|xử lí|nhận|chịu trách nhiệm)(?=\s|$)/iu;

/**
 * "phần quay phim thì Minh Anh lo nhé", "việc viết bài giao cho Lan hạn thứ 6": the work comes first,
 * then who takes it. `after` is what remains for the next assignment.
 */
function parseWorkFirst(clause: string, matcher: ParticipantMatcher): (Delegation & { after: string }) | null {
  const nfc = clause.normalize('NFC').trim();
  const start = WORK_FIRST_START.exec(nfc);
  if (!start) return null;
  const tokens = nfc.slice(start[0].length).split(/\s+/);
  for (let i = 1; i < Math.min(tokens.length, 16); i += 1) {
    const tail = tokens.slice(i).join(' ');
    const cue = /^(thì\s+)?(?:(giao|nhờ|phân công|để)(?:\s+(?:lại|luôn))?(?:\s+cho)?\s+)?(?:(?:anh|chị|bạn|em|cô|chú)\s+)?(?=\S)/iu.exec(tail);
    const known = cue && matchKnownNameAtStart(tail.slice(cue[0].length), matcher);
    if (!cue || !known) continue;
    let rest = known.rest;
    const takes = TAKES_IT_ON.exec(rest);
    // "phần âm thanh …" is not about somebody called Thành.
    if (!cue[2] && (!takes || !(cue[1] || startsWithCapital(tail.slice(cue[0].length)) || !hasDiacritics(nfc)))) continue;
    if (takes && !isNotAnAssignment(rest)) rest = rest.slice(takes[0].length).trim();
    else if (takes || cue[2].toLowerCase() === 'để') return null;
    if (findDelegationDoubt(tokens.slice(0, i).join(' '))) return null;

    rest = rest.replace(/^(?:(?:nhé|nha|ạ|đi|luôn|giúp)(?=\s|$)\s*)+/iu, '');
    let after = '';
    for (const next of rest.matchAll(new RegExp(`(?:^|\\s)(?=(?:(?:còn|và|rồi)\\s+)?(?:cái\\s+)?${WORK_NOUN}\\s)`, 'giu'))) {
      if (!parseWorkFirst(rest.slice(next.index), matcher)) continue;
      after = rest.slice(next.index).trim();
      rest = rest.slice(0, next.index).trim();
      break;
    }
    const noun = start[1].toLowerCase();
    const work = tokens.slice(0, i).join(' ');
    const { dueDate, cleanedText } = extractDueDateWithSpan(rest);
    const extra = dueDate ? textBeforeDueDate(rest, dueDate) : cleanedText;
    if (extra && !leadingActionVerb(extra)) return null;
    // "phần quay phim" already says what to do; "phần nội dung" does not.
    const action = !extra && leadingActionVerb(work) ? work : `${extra || 'phụ trách'} ${noun} ${work}`;
    return { assignee: known.name, action: dueDate ? `${action} trước ${dueDate}` : action, after };
  }
  return null;
}

function textBeforeDueDate(text: string, dueDate: string): string {
  return text.slice(0, text.indexOf(dueDate)).replace(/\s*(?:trước|vào|trong|hạn(?:\s+chót)?(?:\s+là)?|ngày)\s*$/iu, '').trim();
}

/** Words that open a sentence with a capital letter without being anyone's name. */
const NOT_A_NAME_AT_START = new Set([
  'mai', 'sáng', 'trưa', 'chiều', 'tối', 'đêm', 'anh', 'chị', 'em', 'bạn', 'mình', 'tôi', 'tớ', 'ai', 'khách', 'bên',
  'ban', 'sau', 'phải', 'cần', 'nhớ', 'hãy', 'xong', 'rồi', 'còn', 'và', 'thì', 'cả', 'nếu', 'khi', 'để', 'cho', 'nhờ',
  'giao', 'con', 'ông', 'bà', 'họ', 'cứ', 'nên', 'đang', 'đã', 'sẽ', 'không', 'chưa', 'phần', 'việc', 'team', 'nhóm',
]);
const CERTAIN_DUTY = /^(?:thì\s+)?(?:(?:phải|cần|nhớ|có nhiệm vụ|có trách nhiệm)\s+(?=\S)|phụ trách|đảm nhận|chịu trách nhiệm)/iu;

function isKnownName(name: string, matcher: ParticipantMatcher): boolean {
  const key = normalizeComparisonKey(name);
  return matcher.exactMap.has(key) || matcher.tokenMap.has(key);
}

/**
 * People given work in `clause` who are not in the room: "Hùng phải đặt phòng", "Lan làm slide Hùng đặt
 * phòng". A lone "Sơn Tùng viết bài này" is talk about a song, so one name needs a duty, a deadline or
 * an earlier "giao cho"; two people with two jobs are a list.
 */
function findAbsentDoers(clause: string, matcher: ParticipantMatcher): string[] {
  const tokens = clause.normalize('NFC').split(/\s+/);
  const likely: string[] = [];
  const certain: string[] = [];
  let doers = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!looksLikeNameSyllable(tokens[i]) || (i === 0 && NOT_A_NAME_AT_START.has(tokens[i].toLowerCase()))) continue;
    let end = i + 1;
    while (end < i + 4 && end < tokens.length && looksLikeNameSyllable(tokens[end])) end += 1;
    const name = tokens.slice(i, end).join(' ');
    const rest = tokens.slice(end).join(' ');
    const work = stripLeadingSubjectAuxVerb(rest.replace(/^(?:thì|cùng)\s+/iu, ''));
    i = end - 1;
    const takesPart = WORK_BEFORE_NAME.test(tokens.slice(0, end - 1).join(' ')) && TAKES_IT_ON.test(rest);
    if (leadingActionVerb(name) || !(leadingActionVerb(work) || takesPart) || isNotAnAssignment(work)) continue;
    doers += 1;
    if (isKnownName(name, matcher)) continue;
    likely.push(name);
    if (takesPart || CERTAIN_DUTY.test(rest)) certain.push(name);
  }
  if (likely.length === 0) return [];
  const isList = doers > 1 || /(?:^|\s)(?:giao|phân công|nhờ)\s/iu.test(clause) || Boolean(extractDueDateMention(clause));
  return isList ? likely : certain;
}

/** Treats `names` like people in the room, except those the room already has. */
function withAbsentees(matcher: ParticipantMatcher, names: string[]): ParticipantMatcher {
  const added = names.filter((name) => name.split(' ').every(looksLikeNameSyllable) && !isKnownName(name, matcher));
  if (added.length === 0) return matcher;
  return buildParticipantMatcher([...matcher.canonicalNames, ...added].map((nickname) => ({ nickname })), []);
}

/** "và Hùng làm slide" → "làm slide", for the words after the first of several names. */
function skipCoSubjects(rest: string, matcher: ParticipantMatcher): string {
  const joined = /^(?:và|với|cùng|and)\s+(?:(?:anh|chị|bạn|em)\s+)?(?=\S)/iu.exec(rest);
  const next = joined && matchKnownNameAtStart(rest.slice(joined[0].length), matcher);
  return next ? skipCoSubjects(next.rest, matcher) : rest;
}

function isNameOrJoiner(word: string, matcher: ParticipantMatcher): boolean {
  return /^(?:va|voi|cung|and)$/.test(word) || matcher.tokenMap.has(word) || matcher.exactMap.has(word) ||
    GENERIC_ROLE_TOKENS.has(word);
}

const STRONG_SUBJECT_VERB = '(?:se|phu trach|dam nhan|chiu trach nhiem|phai|can phai|will)';
/** After these a name is an object or an owner ("gọi Lan", "bài Hùng viết"), not the start of a new task. */
const NAME_IS_NOT_SUBJECT_AFTER = new RegExp(
  '(?:^|\\s)(?:goi|hoi|bao|nhac|gap|moi|cua|voi|cung|giup|tro|doi|cho|nho|va|gui|keu|de|la|ten|theo|tu|den|toi|do|' +
  'phan|ban|cai|viec|gi|ma|anh|chi|em|co|chu|sau|truoc|khi|neu|cau|nghi|xem|nghe|thay|' +
  'and|to|for|with|from|of|by|ask|tell|remind|if|when|that)$'
);

/** "giao cho Lan 3 việc là đặt phòng, mua hoa và in vé" is three tasks. */
function expandTaskList(piece: string, speakerName: string, matcher: ParticipantMatcher): string[] {
  const found = findDelegation(piece, speakerName, matcher);
  const list = found?.assignee &&
    /^(?:\d{1,2}|hai|ba|bốn|năm|mấy|các|những|vài)\s+(?:đầu\s+|công\s+)?(?:việc|nhiệm vụ)(?:\s+(?:sau đây|sau|này|gồm|là))*\s*:?\s*(\S.*)$/iu.exec(found.action);
  if (!found || !list || findDelegationDoubt(piece.slice(0, found.index))) return [piece];
  const { dueDate, cleanedText } = extractDueDateWithSpan(list[1]);
  const items: string[] = [];
  for (const item of cleanedText.split(/\s*,\s*(?:và\s+)?|\s+và\s+/iu).filter(Boolean)) {
    if (items.length === 0 || leadingActionVerb(item)) items.push(item);
    else items[items.length - 1] += `, ${item}`;
  }
  if (items.length < 2) return [piece];
  const who = found.assignee.split(', ').join(' và ');
  return items.map((item) => `giao cho ${who} ${item}${dueDate ? ` trước ${dueDate}` : ''}`);
}

/**
 * Splits "giao cho Lan … giao cho Minh …" or "Lan phụ trách … còn Hùng phụ trách …" into one piece per
 * assignment. Speech recognition returns no punctuation, so a whole turn arrives as a single clause.
 */
function splitAssignments(clause: string, speakerName: string, matcher: ParticipantMatcher): string[] {
  const nfc = clause.normalize('NFC');
  const workFirst = parseWorkFirst(nfc, matcher);
  if (workFirst) {
    const { after } = workFirst;
    if (!after) return [nfc];
    return [nfc.slice(0, nfc.length - after.length).trim(), ...splitAssignments(after, speakerName, matcher)];
  }
  for (const next of nfc.matchAll(NEXT_WORK_FIRST)) {
    if (!parseWorkFirst(nfc.slice(next.index), matcher)) continue;
    return [nfc.slice(0, next.index), nfc.slice(next.index).trim()]
      .flatMap((part) => splitAssignments(part, speakerName, matcher));
  }
  const ftm = foldWithIndexMap(nfc);
  const cuts = new Set<number>();
  /** Cuts at "…, Hùng mua hoa": said on its own that is no assignment, but in a list of them it is. */
  const listed = new Set<number>();
  const opening = matchKnownNameAtStart(stripLeadingConversationalPrefix(nfc), matcher);
  const opensWithAssignment = Boolean(
    (opening && leadingActionVerb(stripLeadingSubjectAuxVerb(skipCoSubjects(opening.rest, matcher)))) || findDelegation(nfc, speakerName, matcher)
  );

  for (let from = 1; ; ) {
    const next = findDelegation(nfc, speakerName, matcher, from);
    if (!next) break;
    const start = findDelegationDoubt(nfc.slice(0, next.index))?.index ?? next.index;
    if (start > 0) cuts.add(start);
    const foldedIndex = ftm.map.indexOf(next.index);
    from = Math.max(from, foldedIndex) + 1;
  }
  for (const alias of matcher.sortedAliases) {
    const { aliasFolded } = alias;
    const subject = new RegExp(
      `(?:^|\\s)((?:con|va|roi|dong thoi|and|while)\\s+)?(?:(?:anh|chi|ban|em)\\s+)?${escapeRegex(aliasFolded)}\\s+(${STRONG_SUBJECT_VERB}\\s)?`,
      'g'
    );
    for (const match of foldedWithRealNames(ftm, alias).matchAll(subject)) {
      const start = match.index + (match[0].startsWith(' ') ? 1 : 0);
      const head = ftm.folded.slice(0, start).trimEnd();
      if (!head || /\b(?:cho|giao|nho|phan cong|to|anh|chi|ban|em|va|voi|cung|and)$|@$/.test(head)) continue;
      const rest = nfc.slice(ftm.map[match.index + match[0].length] ?? nfc.length).replace(/^(?:thì|cùng)\s+/iu, '');
      const verb = leadingActionVerb(rest);
      const connected = Boolean(match[1]) || head.endsWith(',') ||
        // "Thành làm slide Hùng đặt phòng": speech has no comma between the two.
        (opensWithAssignment && !NAME_IS_NOT_SUBJECT_AFTER.test(head) &&
          !VERB_WITHOUT_OBJECT.test(cleanTrailingParticles(rest.slice(verb.length))));
      if (!match[2] && !(connected && verb)) continue;
      // "Lan và Hùng phụ trách …" and "giao cho Lan và Hùng …" are one shared task, not two.
      const words = head.split(/[\s,]+/).filter(Boolean);
      while (words.length > 0 && isNameOrJoiner(words[words.length - 1], matcher)) words.pop();
      if (words.length > 0 && !/^(?:cho|giao|nho|cong|to)$/.test(words[words.length - 1])) {
        cuts.add(ftm.map[start]);
        if (opensWithAssignment && !match[2]) listed.add(ftm.map[start]).add(0);
      }
    }
  }

  const bounds = [0, ...[...cuts].sort((a, b) => a - b), nfc.length];
  const pieces: string[] = [];
  let deadlineFirst = '';
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    let piece = nfc
      .slice(bounds[i], bounds[i + 1])
      .trim()
      .replace(/^(?:và|còn|rồi|đồng thời|sau đó|and|while|then|va|roi)\s+/iu, '');
    if (i + 2 < bounds.length) {
      piece = piece.replace(/(?:^|[\s,]+)(?:và|còn|rồi|đồng thời|sau đó|and|while|then|va|roi)?$/iu, '');
      // "trước thứ 6 | Lan phải nộp …": a leading deadline belongs to what follows.
      const due = extractDueDateMention(piece);
      if (due && piece.length - due.length <= 10) {
        deadlineFirst = `${piece} `;
        continue;
      }
    }
    const doer = listed.has(bounds[i]) && matchKnownNameAtStart(stripLeadingConversationalPrefix(piece), matcher);
    const work = doer ? stripLeadingSubjectAuxVerb(doer.rest.replace(/^(?:thì|cùng)\s+/iu, '')) : '';
    if (doer && leadingActionVerb(work) && !isNotAnAssignment(work)) piece = `giao cho ${doer.name} ${work}`;
    if (piece) pieces.push(...expandTaskList(deadlineFirst + piece, speakerName, matcher));
    deadlineFirst = '';
  }
  return pieces;
}

function extractCoreTaskPatterns(
  clause: string,
  speakerName: string,
  matcher: ParticipantMatcher
): ExtractedTaskCandidate | null {
  const ftm = foldWithIndexMap(clause);

  // Pattern 1a: @<Name> <action>
  const atMatch = /(?:^|\s)@([A-ZÀ-Ỹa-zà-ỹ0-9_-]{2,25})\s*[,:\-]?\s+(.+)/u.exec(clause);
  if (atMatch) {
    const assignee = resolveSpokenAssignee(atMatch[1], matcher);
    const actionBody = stripLeadingSubjectAuxVerb(atMatch[2]);
    const { title, dueDate } = normalizeExtractedTaskTitle(actionBody);
    if (assignee && title) {
      return { title, assignee, dueDate };
    }
  }

  // Pattern 1a': "Lan: kiểm tra UI", the way people type it
  const labelled = /^(\S[^:]{0,40}?)\s*(?::|\s-)\s+(\S.*)$/u.exec(clause);
  if (labelled && leadingActionVerb(stripLeadingSubjectAuxVerb(labelled[2]))) {
    const label = labelled[1].replace(/^(?:anh|chị|bạn|em|cô|chú)\s+(?=\S)/iu, '');
    const known = matcher.exactMap.get(normalizeComparisonKey(label)) ?? matcher.tokenMap.get(normalizeComparisonKey(label));
    const words = label.split(/\s+/);
    const isName = words.length <= 4 && words.every(looksLikeNameSyllable) && !leadingActionVerb(label) &&
      !LABEL_IS_NOT_A_NAME.test(label);
    const assignee = known ?? (isName ? label : '');
    const action = stripLeadingSubjectAuxVerb(labelled[2]);
    const { title, dueDate } = isNotAnAssignment(action) ? { title: '', dueDate: '' } : normalizeExtractedTaskTitle(action);
    if (assignee && title) return { title, assignee, dueDate };
  }

  const workFirst = parseWorkFirst(clause, matcher);
  if (workFirst) {
    const { title, dueDate } = normalizeExtractedTaskTitle(workFirst.action);
    if (title) return { title, assignee: workFirst.assignee, dueDate };
  }

  // Pattern 1c: "mọi người nộp ảnh trước tối nay", "team thiết kế phải gửi banner"
  if (GROUP_ASSIGNEE_REGEX.test(clause) || DEPARTMENT_REGEX.test(clause)) {
    const group = parseDelegation(clause, { word: 'cho', honorific: '' }, speakerName, matcher);
    const obliged = /^(?:phải|cần|nhớ|hãy)\s/iu.test(group?.action ?? '');
    const action = stripLeadingSubjectAuxVerb(group?.action ?? '');
    if (group?.assignee && leadingActionVerb(action) && !isNotAnAssignment(action)) {
      const { title, dueDate } = normalizeExtractedTaskTitle(action);
      if (title && (dueDate || obliged)) return { title, assignee: group.assignee, dueDate };
    }
  }

  // Pattern 1b: Explicit Vietnamese & English delegation ("giao cho …", "nhờ …", "assign to …")
  const delegation = findDelegation(clause, speakerName, matcher) ?? parseObjectFirstDelegation(clause, matcher);
  if (delegation) {
    const doubt = findDelegationDoubt(clause.slice(0, delegation.index));
    if (doubt?.refused) return null;
    // "… được không?" is a polite way to assign; "có giao cho Lan … không?" is not.
    const action = stripLeadingSubjectAuxVerb(delegation.action)
      .replace(/\s+(?:được|ok|okay|ổn)\s+(?:không|chứ)(?:\s+(?:nhé|nha|ạ|anh|chị|em))*$/iu, '');
    if (endsAsQuestion(action)) return null;
    const { title, dueDate } = normalizeExtractedTaskTitle(action);
    // "giao cho Lan rồi" only says that it happened.
    if (title && !/^(?:rồi|xong|chưa)(?:\s|$)/iu.test(title)) {
      return { title, assignee: delegation.assignee, dueDate: dueDate || extractDueDateMention(clause) };
    }
  }

  // Pattern 2: Named subject responsibility (<KnownParticipantName> + responsibility/action verb)
  const subjectVerbFoldedPattern =
    '(?:se|phu trach|dam nhan|chiu trach nhiem|lam|xu ly|chuan bi|kiem tra|kiem thu|gui|hoan thanh|thiet ke|viet|sua|tao|cap nhat|trien khai|lo(?= (?:phan|viec|khau|mang|vu|chuyen|lieu|cho) )|nhan(?= (?:phan(?! thuong)|viec|khau) )|review|deploy|test|will|takes care of|handles|is responsible for|prepares|finishes)';

  // "Lan kiểm tra bài Hùng viết": whoever is named first does the work.
  let subject: (ExtractedTaskCandidate & { at: number }) | null = null;
  const notNeeded = (nameStart: number) =>
    /^(?:nếu|giả sử|if)\s/iu.test(clause) || /(?:^|\s)(?:không|khỏi|đừng|khong|khoi)\s+(?:cần|phải|nên|để|cho|can|phai|nen|de)\s+(?:(?:anh|chị|bạn|em|cô|chú)\s+)?$/iu
      .test(sliceOriginalByFoldedRange(ftm, 0, nameStart));
  for (const candidate of matcher.sortedAliases) {
    const subjRe = new RegExp(
      `(^|\\b(?:anh|chi|ban|em)\\s+|\\b)(${escapeRegex(candidate.aliasFolded)})(\\s+(?:(?:thi|cung nhau|cung)\\s+)?)(${subjectVerbFoldedPattern})(\\s+)(.+)`,
      'i'
    );
    const m = subjRe.exec(foldedWithRealNames(ftm, candidate));
    if (!m) continue;

    const at = m.index + m[1].length;
    if ((subject && subject.at <= at) || notNeeded(at)) continue;
    const matchedVerbFolded = m[4].toLowerCase();
    const tailFolded = m[6];
    const verbStartInFolded = m.index + m[1].length + m[2].length + m[3].length;
    const tailStartInFolded = verbStartInFolded + m[4].length + m[5].length;

    // Keep content verbs ("thiết kế", "gửi", "kiểm tra") in the task title; strip auxiliary framing ("sẽ", "will")
    const isAuxiliaryOnly =
      matchedVerbFolded === 'se' ||
      matchedVerbFolded === 'will' ||
      matchedVerbFolded === 'is responsible for' ||
      matchedVerbFolded === 'takes care of' ||
      ((matchedVerbFolded === 'phu trach' ||
        matchedVerbFolded === 'dam nhan' ||
        matchedVerbFolded === 'chiu trach nhiem') &&
        ACTION_START_FOLDED_REGEX.test(tailFolded));

    const sliceStart = isAuxiliaryOnly ? tailStartInFolded : verbStartInFolded;
    const actionOrig = stripLeadingSubjectAuxVerb(
      sliceOriginalByFoldedRange(ftm, sliceStart, ftm.folded.length)
    );
    if (isNotAnAssignment(actionOrig)) continue;
    const { title, dueDate } = normalizeExtractedTaskTitle(actionOrig);
    if (title) {
      const assignee = withCoSubjects(ftm.folded.slice(0, at), candidate.canonicalName, matcher);
      subject = { title, assignee, dueDate, at };
    }
  }

  // Pattern 2b: "Lan phải nộp …", "Lan ơi em gửi …", or a named person + action + deadline
  for (const candidate of matcher.sortedAliases) {
    const m = new RegExp(
      `(?:^|\\s)(${escapeRegex(candidate.aliasFolded)}),?\\s+(oi[,\\s]+(?:(?:em|anh|chi|ban|cau)\\s+)?|` +
      `(?:can phai|phai|can|nho|hay|co nhiem vu|co trach nhiem|please|needs? to|has to|have to|should|must)\\s+)?(?=\\S)`
    ).exec(foldedWithRealNames(ftm, candidate));
    if (!m) continue;
    const nameStart = m.index + m[0].indexOf(m[1]);
    if ((subject && subject.at <= nameStart) || notNeeded(nameStart)) continue;
    const action = stripLeadingSubjectAuxVerb(
      sliceOriginalByFoldedRange(ftm, m.index + m[0].length, ftm.folded.length)
    );
    const clauseDue = extractDueDateMention(clause);
    const told = /(?:^|\s)(?:nhắc|bảo|kêu|yêu cầu|đề nghị|remind|ask|tell)\s+(?:(?:anh|chị|bạn|em|cô|chú)\s+)?$/iu
      .test(sliceOriginalByFoldedRange(ftm, 0, nameStart)) ||
      // "Lan đặt phòng nhé" tells Lan to; "Lan đổi bài nhé" is only about the music.
      (/\s(?:nhé|nha|nhá)$/iu.test(clause) && !/^\S+\s+(?:bài|nhạc)(?=\s|$)/iu.test(action));
    if (!leadingActionVerb(action) || isNotAnAssignment(action) || !(m[2] || told || clauseDue)) continue;
    const { title, dueDate } = normalizeExtractedTaskTitle(action);
    if (title) {
      const assignee = withCoSubjects(ftm.folded.slice(0, nameStart), candidate.canonicalName, matcher);
      subject = { title, assignee, dueDate: dueDate || clauseDue, at: nameStart };
    }
  }
  if (subject) return { title: subject.title, assignee: subject.assignee, dueDate: subject.dueDate };

  // Pattern 3: First-person commitment ("mình sẽ ...", "tôi phụ trách ...", "em nhận ...", "I'll handle ...")
  // 3a. English contractions "I'll <verb> ..."
  const enContractionMatch =
    /\b((?:i'll|i’ll)\s+)((?:take care of|handle|finish|prepare|review|write|fix|update|send|check|deploy|test|work on|complete|build|create)\s+.+)/i.exec(
      ftm.folded
    );
  if (enContractionMatch) {
    const startIdx = enContractionMatch.index + enContractionMatch[1].length;
    const actionOrig = sliceOriginalByFoldedRange(ftm, startIdx, ftm.folded.length);
    const { title, dueDate } = normalizeExtractedTaskTitle(actionOrig);
    if (title) {
      return {
        title,
        assignee: speakerName && (resolveSpokenAssignee(speakerName, matcher) || speakerName),
        dueDate,
      };
    }
  }

  // 3b. Vietnamese & English first-person pronoun + verb
  const firstPersonRe =
    /\b(minh|toi|em|to|anh|chi|i)(\s+)(se|nhan|phu trach|dam nhan|chiu trach nhiem|lam|xu ly|chuan bi|kiem tra|kiem thu|gui|hoan thanh|thiet ke|viet|sua|tao|cap nhat|lo(?= (?:phan|viec|khau|mang|vu|chuyen|lieu|cho) )|review|deploy|test|will|can\s+(?:take care of|handle|prepare|finish|review)|take care of|handle|finish|prepare)(\s+)(.+)/i;
  const fpMatch = firstPersonRe.exec(ftm.folded);
  if (fpMatch) {
    const pronounFolded = fpMatch[1].toLowerCase();
    const pronounOrig = sliceOriginalByFoldedRange(
      ftm,
      fpMatch.index,
      fpMatch.index + fpMatch[1].length
    ).toLowerCase();
    const matchedVerbFolded = fpMatch[3].toLowerCase();
    const clauseHasDiacritics = ftm.nfc !== stripVietnameseDiacritics(ftm.nfc);
    const isEnglishOnlyVerb =
      matchedVerbFolded === 'will' ||
      matchedVerbFolded.startsWith('can ') ||
      matchedVerbFolded === 'take care of' ||
      matchedVerbFolded === 'handle' ||
      matchedVerbFolded === 'finish' ||
      matchedVerbFolded === 'prepare';

    // Disambiguate Vietnamese "tớ"/"tôi" from English "to" and Vietnamese "tối"/"tới"/"tổ"
    const validPronoun =
      pronounFolded === 'to'
        ? pronounOrig === 'tớ' || (!clauseHasDiacritics && !isEnglishOnlyVerb && matchedVerbFolded === 'se')
        : pronounFolded === 'toi'
          ? !clauseHasDiacritics || pronounOrig === 'tôi'
          : pronounFolded === 'minh'
            ? !clauseHasDiacritics || pronounOrig === 'mình'
            : true;

    if (validPronoun) {
      const tailFolded = fpMatch[5];
      const verbStart = fpMatch.index + fpMatch[1].length + fpMatch[2].length;
      const tailStart = verbStart + fpMatch[3].length + fpMatch[4].length;

      const isAux =
        matchedVerbFolded === 'se' ||
        matchedVerbFolded === 'nhan' ||
        matchedVerbFolded === 'will' ||
        ((matchedVerbFolded === 'phu trach' ||
          matchedVerbFolded === 'dam nhan' ||
          matchedVerbFolded === 'chiu trach nhiem') &&
          ACTION_START_FOLDED_REGEX.test(tailFolded));

      let sliceStart = isAux ? tailStart : verbStart;
      if (matchedVerbFolded.startsWith('can ')) {
        sliceStart = verbStart + 4; // keep "take care of / handle / ..." after "can "
      }

      const actionOrig = stripLeadingSubjectAuxVerb(
        sliceOriginalByFoldedRange(ftm, sliceStart, ftm.folded.length)
      );
      const { title, dueDate } = isNotAnAssignment(actionOrig)
        ? { title: '', dueDate: '' }
        : normalizeExtractedTaskTitle(actionOrig);
      if (title) {
        return {
          title,
          assignee: speakerName && (resolveSpokenAssignee(speakerName, matcher) || speakerName),
          dueDate,
        };
      }
    }
  }

  return null;
}

/** Adds the people named right before the matched one: "Lan và Hùng phụ trách …". */
function withCoSubjects(foldedHead: string, name: string, matcher: ParticipantMatcher): string {
  const names = [name];
  let head = foldedHead.replace(/(?:anh|chi|ban|em)\s+$/, '');
  for (;;) {
    const joined = /^(.*?)\s*(?:,|\s(?:va|voi|cung|and))\s*$/.exec(head);
    if (!joined) break;
    const owner = matcher.sortedAliases.find(({ aliasFolded }) =>
      joined[1] === aliasFolded || joined[1].endsWith(` ${aliasFolded}`));
    if (!owner || names.includes(owner.canonicalName)) break;
    names.unshift(owner.canonicalName);
    head = joined[1].slice(0, -owner.aliasFolded.length).replace(/(?:anh|chi|ban|em)\s+$/, '');
  }
  return names.join(', ');
}

function isDecisionClause(clause: string): boolean {
  // Match accented "chốt" explicitly (to avoid matching accented "chợt"), or unaccented "chot" when text has no diacritics
  if (/\bchốt\b/iu.test(clause)) return true;
  const hasAnyDiacritic = clause !== stripVietnameseDiacritics(clause);
  const folded = normalizeComparisonKey(clause);
  if (!hasAnyDiacritic && /\bchot\b/.test(folded)) return true;
  return /\b(?:thong nhat|quyet dinh|dong y|phe duyet|chon phuong an|agreed|we agree|decided|approved|finalized)\b/.test(
    folded
  );
}

export interface GenerateMeetingMinutesOptions {
  lang?: MeetingSpeechLang;
  roomTitle?: string;
  /** Minutes being regenerated: hand-made tasks and edited sections are carried over. */
  previous?: MeetingMinutesDocument;
  nowMs?: number;
  updatedBy?: string;
}

function splitClauses(text: string): string[] {
  return text
    .split(/(?:[!?;\n]|\.(?!\d))+/)
    .map((c) => c.replace(/^[\s\-•*]+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Adds the assignments heard in `entries` to `minutes.tasks`. Existing tasks always stay, with their
 * edits; a deleted one only returns when it is said again after the deletion.
 */
function mergeTasksFromEntries(
  entries: MeetingTranscriptEntry[],
  minutes: Pick<MeetingMinutesDocument, 'tasks' | 'dismissedTasks'>,
  roomMatcher: ParticipantMatcher,
  defaultUnassigned: string
): MeetingTaskItem[] {
  const tasks = minutes.tasks.map((task) => ({ ...task }));
  // Whoever already has a task can be given the next one by name alone.
  let known = withAbsentees(roomMatcher, tasks.flatMap(({ assignee }) => assignee.split(', ')));
  const claimed = new Set<string>();
  const taskKey = (assignee: string, title: string) =>
    `${normalizeComparisonKey(assignee)}::${normalizeComparisonKey(title)}`;

  for (const entry of entries) {
    if (!entry || typeof entry.text !== 'string') continue;
    const speaker = isPersonalSource(entry.source) ? sanitizeSpeakerName(entry.speakerName) : '';
    for (const clause of splitClauses(entry.text)) {
      if (isFillerClause(clause)) continue;
      const matcher = withAbsentees(known, findAbsentDoers(clause, known));
      for (const piece of splitAssignments(clause, speaker, matcher)) {
        const found = extractTaskFromClause(piece, speaker, matcher, defaultUnassigned);
        if (!found) continue;
        const assignee = found.assignee.slice(0, MAX_TASK_ASSIGNEE_CHARS);
        const originKey = taskKey(assignee, found.title);
        const titleKey = originKey.slice(originKey.indexOf('::'));
        const same =
          tasks.find((task) => task.originKey === originKey) ??
          tasks.find((task) => taskKey(task.assignee, task.title) === originKey) ??
          // The name can resolve differently once that person joins ("Lan" → "Lan Anh").
          tasks.find((task) =>
            task.sourceEntryId === entry.id && !claimed.has(task.id) && task.originKey?.endsWith(titleKey));
        if (same) {
          claimed.add(same.id);
          if (same.originKey && same.originKey !== originKey &&
            same.originKey === taskKey(same.assignee, titleKey)) {
            same.assignee = assignee;
          }
          same.originKey ??= originKey;
          if (!same.dueDate && same.sourceEntryId !== entry.id) same.dueDate = found.dueDate;
          continue;
        }
        if ((minutes.dismissedTasks?.[originKey] ?? -1) >= entry.createdAt) continue;
        if (tasks.length >= MAX_MEETING_TASKS) return tasks;
        const task: MeetingTaskItem = {
          id: createSafeId('task'),
          title: found.title,
          assignee,
          dueDate: found.dueDate,
          status: 'todo',
          sourceEntryId: entry.id,
          originKey,
        };
        claimed.add(task.id);
        tasks.push(task);
        known = withAbsentees(known, assignee.split(', '));
      }
    }
  }
  return tasks;
}

/** Keeps the lines someone edited and adds only what was said after the last generation. */
function mergeEditedPoints(kept: string[], fresh: string[], limit: number): string[] {
  const seen = new Set(kept.map(normalizeComparisonKey));
  return [...kept, ...fresh.filter((point) => !seen.has(normalizeComparisonKey(point)))].slice(0, limit);
}

export function generateMeetingMinutesFromTranscript(
  entries: MeetingTranscriptEntry[],
  participants: Array<{ nickname: string }> = [],
  options: GenerateMeetingMinutesOptions = {}
): MeetingMinutesDocument {
  const lang: MeetingSpeechLang = options.lang === 'en-US' ? 'en-US' : 'vi-VN';
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const defaultUnassigned = lang === 'en-US' ? DEFAULT_UNASSIGNED_EN : DEFAULT_UNASSIGNED_VI;
  const title = cleanSingleLine(options.roomTitle, MAX_TITLE_CHARS) || DEFAULT_VI_TITLE;

  const matcher = buildParticipantMatcher(participants, entries);

  const previous = options.previous;
  const isEdited = (section: MeetingEditableSection) => Boolean(previous?.editedSections?.includes(section));
  const isNewSinceEdit = (section: MeetingEditableSection, entry: MeetingTranscriptEntry) =>
    !isEdited(section) || entry.createdAt > (previous?.generatedAt ?? -1);

  const speakersInOrder: string[] = [];
  const seenSpeakers = new Set<string>();
  const discussionPoints: string[] = [];
  const seenDiscussionKeys = new Set<string>();
  const decisions: string[] = [];
  const seenDecisionKeys = new Set<string>();

  for (const entry of entries) {
    if (!entry || typeof entry.text !== 'string') continue;
    const speaker = sanitizeSpeakerName(entry.speakerName);
    const speakerKey = normalizeComparisonKey(speaker);
    if (speakerKey && !seenSpeakers.has(speakerKey)) {
      seenSpeakers.add(speakerKey);
      speakersInOrder.push(speaker);
    }

    for (const clause of splitClauses(entry.text)) {
      if (isFillerClause(clause)) continue;

      // 1. Discussion points (up to 12 deduplicated items)
      if (discussionPoints.length < 12 && isNewSinceEdit('discussionPoints', entry)) {
        const formattedPoint = `${speaker}: ${clause}`.slice(0, MAX_POINT_CHARS);
        const pointKey = `${speakerKey}::${normalizeComparisonKey(clause)}`;
        if (!seenDiscussionKeys.has(pointKey)) {
          seenDiscussionKeys.add(pointKey);
          discussionPoints.push(formattedPoint);
        }
      }

      // 2. Decisions
      if (decisions.length < MAX_DECISION_ITEMS && isNewSinceEdit('decisions', entry) && isDecisionClause(clause)) {
        const cleanDecision = capitalizeFirst(cleanTrailingParticles(clause)).slice(0, MAX_POINT_CHARS);
        const decKey = normalizeComparisonKey(cleanDecision);
        if (decKey && !seenDecisionKeys.has(decKey)) {
          seenDecisionKeys.add(decKey);
          decisions.push(cleanDecision);
        }
      }
    }
  }

  const tasks = mergeTasksFromEntries(entries, previous ?? { tasks: [] }, matcher, defaultUnassigned);
  const finalDiscussion = previous && isEdited('discussionPoints')
    ? mergeEditedPoints(previous.discussionPoints, discussionPoints, MAX_DISCUSSION_ITEMS)
    : discussionPoints;
  const finalDecisions = previous && isEdited('decisions')
    ? mergeEditedPoints(previous.decisions, decisions, MAX_DECISION_ITEMS)
    : decisions;

  const summary = previous && isEdited('summary') ? previous.summary : buildMinutesSummary({
    lang,
    entryCount: entries.length,
    speakers: speakersInOrder,
    decisionCount: finalDecisions.length,
    tasks,
  });

  return {
    title,
    summary,
    discussionPoints: finalDiscussion,
    decisions: finalDecisions,
    tasks,
    generatedAt: nowMs,
    updatedAt: nowMs,
    ...(options.updatedBy ? { updatedBy: sanitizeSpeakerName(options.updatedBy) } : {}),
    ...(previous?.editedSections ? { editedSections: previous.editedSections } : {}),
    ...(previous?.dismissedTasks ? { dismissedTasks: previous.dismissedTasks } : {}),
  };
}

export function isUnassigned(assignee: string): boolean {
  return !assignee.trim() || assignee === DEFAULT_UNASSIGNED_VI || assignee === DEFAULT_UNASSIGNED_EN;
}

function buildMinutesSummary(params: {
  lang: MeetingSpeechLang;
  entryCount: number;
  speakers: string[];
  decisionCount: number;
  tasks: MeetingTaskItem[];
}): string {
  const { lang, entryCount, speakers, decisionCount, tasks } = params;
  if (entryCount === 0) {
    return lang === 'en-US'
      ? 'No discussion entries have been recorded in this meeting session yet.'
      : 'Chưa có nội dung trao đổi nào được ghi nhận trong phiên họp.';
  }

  const speakerLabel =
    speakers.length > 0
      ? speakers.join(', ')
      : lang === 'en-US'
        ? 'room participants'
        : 'các thành viên trong phòng';
  const uniqueAssignees = Array.from(
    new Set(tasks.map((t) => t.assignee).filter((name) => name && !isUnassigned(name)))
  );

  if (lang === 'en-US') {
    const s1 = `The meeting involved ${speakerLabel} across ${entryCount} discussion ${entryCount === 1 ? 'turn' : 'turns'}.`;
    const s2 =
      decisionCount > 0 || tasks.length > 0
        ? `The group reached ${decisionCount} agreed ${decisionCount === 1 ? 'decision' : 'decisions'} and assigned ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}.`
        : 'Participants discussed key topics without finalizing specific decisions or assigned tasks yet.';
    const s3 =
      uniqueAssignees.length > 0 ? ` Tasks cover: ${uniqueAssignees.join(', ')}.` : '';
    return `${s1} ${s2}${s3}`.slice(0, MAX_SUMMARY_CHARS);
  }

  const s1 = `Cuộc họp có sự tham gia của ${speakerLabel} với ${entryCount} lượt trao đổi được ghi nhận.`;
  const s2 =
    decisionCount > 0 || tasks.length > 0
      ? `Nhóm đã thống nhất ${decisionCount} quyết định và phân giao ${tasks.length} nhiệm vụ cần thực hiện.`
      : 'Các thành viên đã trao đổi nội dung chính nhưng chưa chốt quyết định hay nhiệm vụ phân giao cụ thể.';
  const s3 =
    uniqueAssignees.length > 0
      ? ` Người phụ trách gồm: ${uniqueAssignees.join(', ')}.`
      : '';
  return `${s1} ${s2}${s3}`.slice(0, MAX_SUMMARY_CHARS);
}

// ============================================================================
// Authoritative Room Meeting Reducers (Shared by Socket.IO & P2P Coordinator)
// ============================================================================

export function applyMeetingStart(
  current: RoomMeetingNotesState | undefined | null,
  caller: { userId?: string; nickname: string },
  payload?: MeetingStartPayload,
  nowMs = Date.now()
): { ok: true; transitioned: boolean; meetingNotes: RoomMeetingNotesState } {
  const base = cloneRoomMeetingNotes(current);
  const wasRecording = base.isRecording;
  const nextLang: MeetingSpeechLang =
    payload?.lang === 'en-US'
      ? 'en-US'
      : payload?.lang === 'vi-VN'
        ? 'vi-VN'
        : base.lang || 'vi-VN';

  const next: RoomMeetingNotesState = {
    ...base,
    isRecording: true,
    lang: nextLang,
    startedAt: wasRecording && base.startedAt ? base.startedAt : nowMs,
    startedBy: sanitizeSpeakerName(caller.nickname),
    stoppedAt: null,
    stoppedBy: null,
  };

  return {
    ok: true,
    transitioned: !wasRecording,
    meetingNotes: cloneRoomMeetingNotes(next),
  };
}

export function applyMeetingEntryAdd(
  current: RoomMeetingNotesState | undefined | null,
  caller: { userId: string; nickname: string },
  payload: unknown,
  nowMs = Date.now(),
  participants: Array<{ nickname: string }> = []
):
  | {
      ok: true;
      deduplicated: boolean;
      entry: MeetingTranscriptEntry;
      meetingNotes: RoomMeetingNotesState;
    }
  | { ok: false; error: string } {
  const base = cloneRoomMeetingNotes(current);
  const raw = payload && typeof payload === 'object' ? (payload as Partial<MeetingEntryAddPayload>) : {};
  const cleanedText = cleanSingleLine(raw.text, MAX_MEETING_ENTRY_CHARS);
  if (!cleanedText) {
    return { ok: false, error: 'Nội dung ghi chú trống.' };
  }

  const source = normalizeMeetingTranscriptSource(raw.source);
  if (isLiveTranscriptSource(source) && !base.isRecording) {
    return { ok: false, error: 'Phiên ghi biên bản chưa bắt đầu.' };
  }

  const timestamp =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? Math.floor(raw.createdAt)
      : nowMs;

  const speakerId = typeof caller.userId === 'string' && caller.userId.trim() ? caller.userId.trim() : 'anon';
  const speakerName =
    typeof raw.speakerName === 'string' && raw.speakerName.trim()
      ? sanitizeSpeakerName(raw.speakerName)
      : sanitizeSpeakerName(caller.nickname);

  if (isLiveTranscriptSource(source)) {
    const incomingNorm = normalizeDedupeSpeechText(cleanedText);
    for (let i = base.entries.length - 1; i >= 0; i -= 1) {
      const prev = base.entries[i];
      if (prev.speakerId === speakerId && isLiveTranscriptSource(prev.source)) {
        if (
          normalizeDedupeSpeechText(prev.text) === incomingNorm &&
          Math.abs(timestamp - prev.createdAt) <= SPEECH_DEDUPE_WINDOW_MS
        ) {
          return {
            ok: true,
            deduplicated: true,
            entry: { ...prev },
            meetingNotes: cloneRoomMeetingNotes(base),
          };
        }
        break;
      }
    }
  }

  const entry: MeetingTranscriptEntry = {
    id: createSafeId('entry'),
    speakerId,
    speakerName,
    text: cleanedText,
    createdAt: timestamp,
    source,
  };

  const nextEntries = [...base.entries, entry].slice(-MAX_MEETING_ENTRIES);
  // Assignments show up as they are spoken; the rest of the minutes waits for "generate".
  const tasks = mergeTasksFromEntries(
    [entry],
    base.minutes,
    buildParticipantMatcher(participants, nextEntries),
    base.lang === 'en-US' ? DEFAULT_UNASSIGNED_EN : DEFAULT_UNASSIGNED_VI
  );
  const next: RoomMeetingNotesState = {
    ...base,
    entries: nextEntries,
    minutes: { ...base.minutes, tasks },
  };

  return {
    ok: true,
    deduplicated: false,
    entry: { ...entry },
    meetingNotes: cloneRoomMeetingNotes(next),
  };
}

export function applyMeetingStop(
  current: RoomMeetingNotesState | undefined | null,
  caller: { userId?: string; nickname: string },
  participants: Array<{ nickname: string }>,
  payload?: MeetingStopPayload,
  nowMs = Date.now()
): { ok: true; transitioned: boolean; meetingNotes: RoomMeetingNotesState } {
  const base = cloneRoomMeetingNotes(current);
  const wasRecording = base.isRecording;
  const actor = sanitizeSpeakerName(caller.nickname);

  let nextMinutes = base.minutes;
  if (payload?.autoGenerate !== false && base.entries.length > 0) {
    nextMinutes = generateMeetingMinutesFromTranscript(base.entries, participants, {
      lang: base.lang,
      roomTitle: base.minutes.title,
      previous: base.minutes,
      nowMs,
      updatedBy: actor,
    });
  }

  const next: RoomMeetingNotesState = {
    ...base,
    isRecording: false,
    stoppedAt: nowMs,
    stoppedBy: actor,
    minutes: nextMinutes,
  };

  return {
    ok: true,
    transitioned: wasRecording,
    meetingNotes: cloneRoomMeetingNotes(next),
  };
}

export function applyMeetingGenerate(
  current: RoomMeetingNotesState | undefined | null,
  caller: { nickname: string },
  participants: Array<{ nickname: string }>,
  nowMs = Date.now()
): { ok: true; meetingNotes: RoomMeetingNotesState } | { ok: false; error: string } {
  const base = cloneRoomMeetingNotes(current);
  if (base.entries.length === 0) {
    return { ok: false, error: 'Chưa có nội dung trao đổi nào để lập biên bản.' };
  }

  const actor = sanitizeSpeakerName(caller.nickname);
  const nextMinutes = generateMeetingMinutesFromTranscript(base.entries, participants, {
    lang: base.lang,
    roomTitle: base.minutes.title,
    previous: base.minutes,
    nowMs,
    updatedBy: actor,
  });

  const next: RoomMeetingNotesState = {
    ...base,
    minutes: nextMinutes,
  };

  return {
    ok: true,
    meetingNotes: cloneRoomMeetingNotes(next),
  };
}

export function applyMeetingMinutesUpdate(
  current: RoomMeetingNotesState | undefined | null,
  caller: { nickname: string },
  patch: unknown,
  nowMs = Date.now()
): { ok: true; meetingNotes: RoomMeetingNotesState } | { ok: false; error: string } {
  if (!patch || typeof patch !== 'object') {
    return { ok: false, error: 'Dữ liệu cập nhật biên bản không hợp lệ.' };
  }

  const base = cloneRoomMeetingNotes(current);
  const raw = patch as Partial<MeetingMinutesUpdatePayload>;
  const nextMinutes: MeetingMinutesDocument = {
    ...base.minutes,
  };

  if (typeof raw.title === 'string') {
    const cleanTitle = cleanSingleLine(raw.title, MAX_TITLE_CHARS);
    nextMinutes.title = cleanTitle || base.minutes.title || DEFAULT_VI_TITLE;
  }

  if (typeof raw.summary === 'string') {
    nextMinutes.summary = raw.summary.replace(/\r\n/g, '\n').trim().slice(0, MAX_SUMMARY_CHARS);
  }

  if (Array.isArray(raw.discussionPoints)) {
    nextMinutes.discussionPoints = raw.discussionPoints
      .filter((item): item is string => typeof item === 'string')
      .map((item) => cleanSingleLine(item, MAX_POINT_CHARS))
      .filter(Boolean)
      .slice(0, MAX_DISCUSSION_ITEMS);
  }

  if (Array.isArray(raw.decisions)) {
    nextMinutes.decisions = raw.decisions
      .filter((item): item is string => typeof item === 'string')
      .map((item) => cleanSingleLine(item, MAX_POINT_CHARS))
      .filter(Boolean)
      .slice(0, MAX_DECISION_ITEMS);
  }

  if (Array.isArray(raw.tasks)) {
    const sanitizedTasks: MeetingTaskItem[] = [];
    for (const rawTask of raw.tasks) {
      if (!rawTask || typeof rawTask !== 'object') continue;
      if (sanitizedTasks.length >= MAX_MEETING_TASKS) break;
      const t = rawTask as Partial<MeetingTaskItem>;
      const title = cleanSingleLine(t.title, MAX_TASK_TITLE_CHARS);
      if (!title) continue;
      const id =
        typeof t.id === 'string' && t.id.trim()
          ? t.id.trim().slice(0, 64)
          : createSafeId('task');
      const assignee =
        cleanSingleLine(t.assignee, MAX_TASK_ASSIGNEE_CHARS) || DEFAULT_UNASSIGNED_VI;
      const dueDate = cleanSingleLine(t.dueDate, MAX_TASK_DUE_CHARS);
      const status: MeetingTaskStatus =
        t.status === 'in-progress' || t.status === 'done' ? t.status : 'todo';
      const sourceEntryId =
        typeof t.sourceEntryId === 'string' && t.sourceEntryId.trim()
          ? t.sourceEntryId.trim().slice(0, 64)
          : undefined;
      const originKey = cleanSingleLine(t.originKey, MAX_TASK_ORIGIN_CHARS);

      sanitizedTasks.push({
        id,
        title,
        assignee,
        dueDate,
        status,
        ...(sourceEntryId ? { sourceEntryId } : {}),
        ...(originKey ? { originKey } : {}),
      });
    }
    if (Array.isArray(raw.touchedTaskIds)) {
      const touched = new Set(raw.touchedTaskIds.filter((id): id is string => typeof id === 'string'));
      const incoming = new Map(sanitizedTasks.filter(({ id }) => touched.has(id)).map((task) => [task.id, task]));
      const dismissed: Record<string, number> = { ...base.minutes.dismissedTasks };
      const merged: MeetingTaskItem[] = [];
      for (const task of base.minutes.tasks) {
        const replacement = incoming.get(task.id);
        incoming.delete(task.id);
        if (replacement) merged.push(replacement);
        else if (!touched.has(task.id)) merged.push(task);
        else if (task.originKey) dismissed[task.originKey] = nowMs;
      }
      nextMinutes.tasks = [...merged, ...incoming.values()].slice(0, MAX_MEETING_TASKS);
      nextMinutes.dismissedTasks = dismissed;
    } else {
      nextMinutes.tasks = sanitizedTasks;
    }
  }

  const edited = new Set(base.minutes.editedSections);
  for (const section of EDITABLE_SECTIONS) {
    if (nextMinutes[section].length === 0) edited.delete(section);
    else if (JSON.stringify(nextMinutes[section]) !== JSON.stringify(base.minutes[section])) edited.add(section);
  }
  nextMinutes.editedSections = [...edited];

  nextMinutes.updatedAt = nowMs;
  nextMinutes.updatedBy = sanitizeSpeakerName(caller.nickname);

  const next: RoomMeetingNotesState = {
    ...base,
    minutes: nextMinutes,
  };

  return {
    ok: true,
    meetingNotes: cloneRoomMeetingNotes(next),
  };
}

export function applyMeetingClear(
  current: RoomMeetingNotesState | undefined | null,
  _caller: { nickname: string },
  roomName?: string
): { ok: true; meetingNotes: RoomMeetingNotesState } {
  const fresh = createDefaultRoomMeetingNotes(roomName);
  fresh.lang = current?.lang === 'en-US' ? 'en-US' : 'vi-VN';
  return {
    ok: true,
    meetingNotes: fresh,
  };
}

// ============================================================================
// Markdown & Plain-Text Exporters
// ============================================================================

function formatTimeHhMmSs(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatDateTimeHuman(epochMs: number | null): string {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return '—';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy} ${formatTimeHhMmSs(epochMs)}`;
}

function formatTaskStatusLabel(status: MeetingTaskStatus): string {
  if (status === 'done') return 'Hoàn thành';
  if (status === 'in-progress') return 'Đang thực hiện';
  return 'Chưa bắt đầu';
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export interface MeetingExportOptions {
  roomId?: string;
  roomName?: string;
  includeTranscript?: boolean;
}

export function formatMeetingMinutesMarkdown(
  state: RoomMeetingNotesState,
  options: MeetingExportOptions = {}
): string {
  const safe = cloneRoomMeetingNotes(state, options.roomName);
  const { minutes, entries } = safe;
  const heading = minutes.title || DEFAULT_VI_TITLE;
  const speakers = Array.from(new Set(entries.map((e) => e.speakerName).filter(Boolean)));
  const refTimestamp =
    minutes.updatedAt ?? minutes.generatedAt ?? safe.stoppedAt ?? safe.startedAt;

  const lines: string[] = [`# ${heading}`, ''];

  if (options.roomName || options.roomId) {
    const roomLabel =
      options.roomName && options.roomId
        ? `${options.roomName} (\`${options.roomId}\`)`
        : options.roomName || `\`${options.roomId}\``;
    lines.push(`- **Phòng họp:** ${roomLabel}`);
  }
  lines.push(`- **Thời gian cập nhật:** ${formatDateTimeHuman(refTimestamp)}`);
  lines.push(
    `- **Người tham gia phát biểu:** ${speakers.length > 0 ? speakers.join(', ') : 'Chưa ghi nhận'}`
  );
  if (minutes.updatedBy) {
    lines.push(`- **Người lập / cập nhật:** ${minutes.updatedBy}`);
  }
  lines.push('');

  lines.push('## 1. Tóm tắt cuộc họp');
  lines.push(minutes.summary || '_Chưa có tóm tắt cuộc họp._');
  lines.push('');

  lines.push('## 2. Nội dung trao đổi chính');
  if (minutes.discussionPoints.length > 0) {
    for (const pt of minutes.discussionPoints) {
      lines.push(`- ${pt}`);
    }
  } else {
    lines.push('_Chưa có nội dung trao đổi chính._');
  }
  lines.push('');

  lines.push('## 3. Quyết định & Thống nhất');
  if (minutes.decisions.length > 0) {
    for (const dec of minutes.decisions) {
      lines.push(`- ${dec}`);
    }
  } else {
    lines.push('_Chưa có quyết định nào được chốt._');
  }
  lines.push('');

  lines.push('## 4. Bảng phân giao nhiệm vụ');
  lines.push('| STT | Nhiệm vụ | Người phụ trách | Hạn hoàn thành | Trạng thái |');
  lines.push('| --- | --- | --- | --- | --- |');
  if (minutes.tasks.length > 0) {
    minutes.tasks.forEach((task, idx) => {
      const colTitle = escapeMarkdownCell(task.title);
      const colAssignee = escapeMarkdownCell(task.assignee || DEFAULT_UNASSIGNED_VI);
      const colDue = escapeMarkdownCell(task.dueDate || '—');
      const colStatus = escapeMarkdownCell(formatTaskStatusLabel(task.status));
      lines.push(`| ${idx + 1} | ${colTitle} | ${colAssignee} | ${colDue} | ${colStatus} |`);
    });
  } else {
    lines.push('| — | Chưa có nhiệm vụ phân giao | — | — | — |');
  }

  if (options.includeTranscript !== false && entries.length > 0) {
    lines.push('');
    lines.push('## 5. Nhật ký trao đổi Voice Chat');
    for (const entry of entries) {
      lines.push(
        `- [${formatTimeHhMmSs(entry.createdAt)}] **${escapeMarkdownCell(entry.speakerName)}**: ${entry.text}${formatTranscriptSourceSuffix(entry.source)}`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export function formatMeetingMinutesText(
  state: RoomMeetingNotesState,
  options: MeetingExportOptions = {}
): string {
  const safe = cloneRoomMeetingNotes(state, options.roomName);
  const { minutes, entries } = safe;
  const heading = minutes.title || DEFAULT_VI_TITLE;
  const speakers = Array.from(new Set(entries.map((e) => e.speakerName).filter(Boolean)));
  const refTimestamp =
    minutes.updatedAt ?? minutes.generatedAt ?? safe.stoppedAt ?? safe.startedAt;

  const lines: string[] = [
    heading.toUpperCase(),
    '='.repeat(Math.min(72, Math.max(24, heading.length))),
  ];

  if (options.roomName || options.roomId) {
    const roomLabel =
      options.roomName && options.roomId
        ? `${options.roomName} (${options.roomId})`
        : options.roomName || options.roomId;
    lines.push(`Phòng họp: ${roomLabel}`);
  }
  lines.push(`Thời gian cập nhật: ${formatDateTimeHuman(refTimestamp)}`);
  lines.push(
    `Người tham gia phát biểu: ${speakers.length > 0 ? speakers.join(', ') : 'Chưa ghi nhận'}`
  );
  if (minutes.updatedBy) {
    lines.push(`Người lập / cập nhật: ${minutes.updatedBy}`);
  }
  lines.push('');

  lines.push('1. TÓM TẮT CUỘC HỌP');
  lines.push(minutes.summary || '(Chưa có tóm tắt cuộc họp)');
  lines.push('');

  lines.push('2. NỘI DUNG TRAO ĐỔI CHÍNH');
  if (minutes.discussionPoints.length > 0) {
    for (const pt of minutes.discussionPoints) {
      lines.push(`- ${pt}`);
    }
  } else {
    lines.push('(Chưa có nội dung trao đổi chính)');
  }
  lines.push('');

  lines.push('3. QUYẾT ĐỊNH & THỐNG NHẤT');
  if (minutes.decisions.length > 0) {
    for (const dec of minutes.decisions) {
      lines.push(`- ${dec}`);
    }
  } else {
    lines.push('(Chưa có quyết định nào được chốt)');
  }
  lines.push('');

  lines.push('4. BẢNG PHÂN GIAO NHIỆM VỤ');
  if (minutes.tasks.length > 0) {
    minutes.tasks.forEach((task, idx) => {
      const dueStr = task.dueDate || '—';
      const statusStr = formatTaskStatusLabel(task.status);
      lines.push(
        `${idx + 1}. ${task.title} | Phụ trách: ${task.assignee || DEFAULT_UNASSIGNED_VI} | Hạn: ${dueStr} | Trạng thái: ${statusStr}`
      );
    });
  } else {
    lines.push('(Chưa có nhiệm vụ phân giao)');
  }

  if (options.includeTranscript !== false && entries.length > 0) {
    lines.push('');
    lines.push('5. NHẬT KÝ TRAO ĐỔI VOICE CHAT');
    for (const entry of entries) {
      lines.push(`[${formatTimeHhMmSs(entry.createdAt)}] ${entry.speakerName}: ${entry.text}${formatTranscriptSourceSuffix(entry.source)}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function buildMeetingActionAck(
  result:
    | {
        ok: true;
        meetingNotes: RoomMeetingNotesState;
        entry?: MeetingTranscriptEntry;
        deduplicated?: boolean;
      }
    | { ok: false; error: string }
): MeetingActionAck {
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    meetingNotes: result.meetingNotes,
    ...(result.entry ? { entry: result.entry } : {}),
    ...(result.deduplicated !== undefined ? { deduplicated: result.deduplicated } : {}),
  };
}
