import type {
  MeetingActionAck,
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
      }))
    : [];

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
    if (e && typeof e.speakerName === 'string') {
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
    .replace(/\s+(?:nhé|nha|nhá|nhỉ|ạ|hen|nghen|luôn)(?:\s+mọi\s+người)?$/iu, '')
    .replace(/[\s,.\-:;]+$/g, '')
    .trim();
}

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
      regex: /\btruoc\s+(?:ngay\s+)?([^.,;!?]{2,28})/i,
      groupIdx: 1,
      rejectGroupRegex: /^(?:khi|luc|do|day|nay|tien|mat)\b/i,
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
    const fullEnd = fullStart + execRes[0].length;
    const relGroupIdx = execRes[0].lastIndexOf(rawGroupFolded);
    const groupStart = relGroupIdx >= 0 ? fullStart + relGroupIdx : fullStart;
    const groupEnd = groupStart + rawGroupFolded.length;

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

function stripLeadingSubjectAuxVerb(actionClause: string): string {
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
    if (nested) return nested;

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
  if (core) return core;

  // 4b. General obligation without explicit subject ("cần phải ...", "phải hoàn thành ...", "nhớ hoàn thành ...")
  const obligationMatch =
    /\b((?:can phai|phai hoan thanh|nho hoan thanh|can hoan thanh)\s+)(.+)/i.exec(ftm.folded);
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

  return null;
}

function findMentionedParticipant(text: string, matcher: ParticipantMatcher): string | null {
  const ftm = foldWithIndexMap(text);
  for (const candidate of matcher.sortedAliases) {
    const re = new RegExp(`(^|\\s)(${escapeRegex(candidate.aliasFolded)})(?=$|\\s)`, 'i');
    const m = re.exec(ftm.folded);
    if (m) {
      const nameStart = m.index + m[1].length;
      const origName = sliceOriginalByFoldedRange(
        ftm,
        nameStart,
        nameStart + m[2].length
      ).toLowerCase();
      if (origName === 'mình') continue;
      return candidate.canonicalName;
    }
  }
  return null;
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

  // Pattern 1b: Explicit Vietnamese & English delegation
  // Check known multi-word or single-word participants first after delegation cues
  const delegationCueMatch =
    /\b(giao\s+cho|phan\s+cong\s+cho|phan\s+cong|giao|nho|assign(?:ed)?\s+to|delegate(?:d)?\s+to)\s+(?:(anh|chi|ban|em)\s+)?/i.exec(
      ftm.folded
    );
  if (delegationCueMatch) {
    const cueWord = delegationCueMatch[1].replace(/\s+/g, ' ').toLowerCase();
    const hasHonorific = Boolean(delegationCueMatch[2]);
    const afterCueIdx = delegationCueMatch.index + delegationCueMatch[0].length;
    const afterCueFolded = ftm.folded.slice(afterCueIdx);

    // First try matching a known participant alias (handles multi-word nicknames like "Minh Host" or "Lan Anh")
    for (const candidate of matcher.sortedAliases) {
      const aliasRe = new RegExp(`^${escapeRegex(candidate.aliasFolded)}(?:[,:\\-]?\\s+)(.+)`, 'i');
      const m = aliasRe.exec(afterCueFolded);
      if (m) {
        const restStart = afterCueIdx + afterCueFolded.indexOf(m[1]);
        const restOrig = stripLeadingSubjectAuxVerb(
          sliceOriginalByFoldedRange(ftm, restStart, ftm.folded.length)
        );
        const { title, dueDate } = normalizeExtractedTaskTitle(restOrig);
        if (title) {
          return {
            title,
            assignee: candidate.canonicalName,
            dueDate,
          };
        }
      }
    }

    // Otherwise capture single-word spoken name token [2..25 chars]
    const afterCueOrig = sliceOriginalByFoldedRange(ftm, afterCueIdx, ftm.folded.length);
    const singleTokenMatch = /^([A-ZÀ-Ỹa-zà-ỹ0-9_-]{2,25})(?:[,:\-]?\s+)(.+)/u.exec(afterCueOrig);
    if (singleTokenMatch) {
      const rawNameToken = singleTokenMatch[1];
      const foldedNameToken = normalizeComparisonKey(rawNameToken);
      const rawActionOrig = singleTokenMatch[2];
      const foldedAction = normalizeComparisonKey(rawActionOrig);
      const isExplicitPreposition =
        cueWord === 'giao cho' ||
        cueWord === 'phan cong cho' ||
        cueWord === 'phan cong' ||
        cueWord.startsWith('assign') ||
        cueWord.startsWith('delegate');
      const isBlockedCompound = NON_PERSON_AFTER_GIAO.has(foldedNameToken);
      const isCapitalized = /^[A-ZÀ-Ỹ]/u.test(rawNameToken);
      const looksLikePersonDelegation =
        !isBlockedCompound &&
        (isExplicitPreposition ||
          hasHonorific ||
          isCapitalized ||
          ACTION_START_FOLDED_REGEX.test(foldedAction));

      if (looksLikePersonDelegation) {
        const assignee = resolveSpokenAssignee(rawNameToken, matcher);
        const cleanedAction = stripLeadingSubjectAuxVerb(rawActionOrig);
        const { title, dueDate } = normalizeExtractedTaskTitle(cleanedAction);
        if (assignee && title) {
          return { title, assignee, dueDate };
        }
      }
    }
  }

  // Pattern 2: Named subject responsibility (<KnownParticipantName> + responsibility/action verb)
  const subjectVerbFoldedPattern =
    '(?:se|phu trach|dam nhan|chiu trach nhiem|lam|xu ly|chuan bi|kiem tra|kiem thu|gui|hoan thanh|thiet ke|viet|sua|tao|cap nhat|trien khai|review|deploy|test|will|takes care of|handles|is responsible for|prepares|finishes)';

  for (const candidate of matcher.sortedAliases) {
    const subjRe = new RegExp(
      `(^|\\b(?:anh|chi|ban|em)\\s+|\\b)(${escapeRegex(candidate.aliasFolded)})(\\s+)(${subjectVerbFoldedPattern})(\\s+)(.+)`,
      'i'
    );
    const m = subjRe.exec(ftm.folded);
    if (!m) continue;

    const nameStartInFolded = m.index + m[1].length;
    const origSubject = sliceOriginalByFoldedRange(
      ftm,
      nameStartInFolded,
      nameStartInFolded + m[2].length
    ).toLowerCase();
    // Never confuse Vietnamese first-person pronoun "mình" with proper name "Minh"
    if (origSubject === 'mình') continue;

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
    const { title, dueDate } = normalizeExtractedTaskTitle(actionOrig);
    if (title) {
      return {
        title,
        assignee: candidate.canonicalName,
        dueDate,
      };
    }
  }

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
        assignee: resolveSpokenAssignee(speakerName, matcher) || speakerName,
        dueDate,
      };
    }
  }

  // 3b. Vietnamese & English first-person pronoun + verb
  const firstPersonRe =
    /\b(minh|toi|em|to|anh|chi|i)(\s+)(se|nhan|phu trach|dam nhan|chiu trach nhiem|lam|xu ly|chuan bi|kiem tra|kiem thu|gui|hoan thanh|thiet ke|viet|sua|tao|cap nhat|review|deploy|test|will|can\s+(?:take care of|handle|prepare|finish|review)|take care of|handle|finish|prepare)(\s+)(.+)/i;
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
      const { title, dueDate } = normalizeExtractedTaskTitle(actionOrig);
      if (title) {
        return {
          title,
          assignee: resolveSpokenAssignee(speakerName, matcher) || speakerName,
          dueDate,
        };
      }
    }
  }

  return null;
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
  existingTasks?: MeetingTaskItem[];
  nowMs?: number;
  updatedBy?: string;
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

  // Index existing tasks by normalized assignee + title to preserve status & ID across re-generations
  const existingTaskLookup = new Map<string, MeetingTaskItem>();
  if (Array.isArray(options.existingTasks)) {
    for (const prevTask of options.existingTasks) {
      if (!prevTask || typeof prevTask.title !== 'string') continue;
      const key = `${normalizeComparisonKey(prevTask.assignee)}::${normalizeComparisonKey(prevTask.title)}`;
      existingTaskLookup.set(key, prevTask);
    }
  }

  const speakersInOrder: string[] = [];
  const seenSpeakers = new Set<string>();
  const discussionPoints: string[] = [];
  const seenDiscussionKeys = new Set<string>();
  const decisions: string[] = [];
  const seenDecisionKeys = new Set<string>();
  const tasks: MeetingTaskItem[] = [];
  const taskIndexByKey = new Map<string, number>();

  for (const entry of entries) {
    if (!entry || typeof entry.text !== 'string') continue;
    const speaker = sanitizeSpeakerName(entry.speakerName);
    const speakerKey = normalizeComparisonKey(speaker);
    if (speakerKey && !seenSpeakers.has(speakerKey)) {
      seenSpeakers.add(speakerKey);
      speakersInOrder.push(speaker);
    }

    const rawClauses = entry.text
      .split(/[.!?;\n]+/)
      .map((c) => c.replace(/^[\s\-•*]+/, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    for (const clause of rawClauses) {
      if (isFillerClause(clause)) continue;

      // 1. Discussion points (up to 12 deduplicated items)
      if (discussionPoints.length < 12) {
        const formattedPoint = `${speaker}: ${clause}`.slice(0, MAX_POINT_CHARS);
        const pointKey = `${speakerKey}::${normalizeComparisonKey(clause)}`;
        if (!seenDiscussionKeys.has(pointKey)) {
          seenDiscussionKeys.add(pointKey);
          discussionPoints.push(formattedPoint);
        }
      }

      // 2. Decisions
      if (decisions.length < MAX_DECISION_ITEMS && isDecisionClause(clause)) {
        const cleanDecision = capitalizeFirst(cleanTrailingParticles(clause)).slice(0, MAX_POINT_CHARS);
        const decKey = normalizeComparisonKey(cleanDecision);
        if (decKey && !seenDecisionKeys.has(decKey)) {
          seenDecisionKeys.add(decKey);
          decisions.push(cleanDecision);
        }
      }

      // 3. Action items & task assignments
      if (tasks.length < MAX_MEETING_TASKS) {
        const extracted = extractTaskFromClause(clause, speaker, matcher, defaultUnassigned);
        if (extracted) {
          const taskKey = `${normalizeComparisonKey(extracted.assignee)}::${normalizeComparisonKey(extracted.title)}`;
          const existingIdx = taskIndexByKey.get(taskKey);
          if (existingIdx !== undefined) {
            if (!tasks[existingIdx].dueDate && extracted.dueDate) {
              tasks[existingIdx].dueDate = extracted.dueDate;
            }
          } else {
            const preserved = existingTaskLookup.get(taskKey);
            const preservedStatus: MeetingTaskStatus =
              preserved?.status === 'done' || preserved?.status === 'in-progress'
                ? preserved.status
                : 'todo';
            const taskItem: MeetingTaskItem = {
              id: preserved?.id || createSafeId('task'),
              title: extracted.title,
              assignee: extracted.assignee.slice(0, MAX_TASK_ASSIGNEE_CHARS) || defaultUnassigned,
              dueDate: extracted.dueDate || preserved?.dueDate || '',
              status: preservedStatus,
              sourceEntryId: entry.id,
            };
            taskIndexByKey.set(taskKey, tasks.length);
            tasks.push(taskItem);
          }
        }
      }
    }
  }

  const summary = buildMinutesSummary({
    lang,
    entryCount: entries.length,
    speakers: speakersInOrder,
    decisionCount: decisions.length,
    tasks,
  });

  return {
    title,
    summary,
    discussionPoints,
    decisions,
    tasks,
    generatedAt: nowMs,
    updatedAt: nowMs,
    ...(options.updatedBy ? { updatedBy: sanitizeSpeakerName(options.updatedBy) } : {}),
  };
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
  const uniqueAssignees = Array.from(new Set(tasks.map((t) => t.assignee).filter(Boolean)));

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
  nowMs = Date.now()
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
  const next: RoomMeetingNotesState = {
    ...base,
    entries: nextEntries,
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
      existingTasks: base.minutes.tasks,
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
    existingTasks: base.minutes.tasks,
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

      sanitizedTasks.push({
        id,
        title,
        assignee,
        dueDate,
        status,
        ...(sourceEntryId ? { sourceEntryId } : {}),
      });
    }
    nextMinutes.tasks = sanitizedTasks;
  }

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
