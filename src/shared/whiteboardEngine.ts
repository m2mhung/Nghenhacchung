import { MAX_MEETING_ENTRY_CHARS } from './meetingMinutesEngine.js';
import type {
  ParticipantRole,
  RoomWhiteboardState,
  WhiteboardActionAck,
  WhiteboardBackground,
  WhiteboardClearPagePayload,
  WhiteboardCursorBroadcastPayload,
  WhiteboardCursorPayload,
  WhiteboardElement,
  WhiteboardElementDeletePayload,
  WhiteboardElementUpsertPayload,
  WhiteboardPage,
  WhiteboardPageAddPayload,
  WhiteboardPageDeletePayload,
  WhiteboardPageSelectPayload,
  WhiteboardPoint,
  WhiteboardSetConfigPayload,
  WhiteboardShapeElement,
  WhiteboardStickyCategory,
  WhiteboardStickyElement,
  WhiteboardStickyResolvePayload,
  WhiteboardStickyVotePayload,
  WhiteboardStrokeElement,
  WhiteboardTextElement,
  WhiteboardUndoPayload,
} from './types.js';

export const WHITEBOARD_VIRTUAL_WIDTH = 3200;
export const WHITEBOARD_VIRTUAL_HEIGHT = 2000;
export const WHITEBOARD_COORD_MIN = -800;
export const WHITEBOARD_COORD_MAX = 4000;
export const MAX_WHITEBOARD_PAGES = 10;
export const MAX_ELEMENTS_PER_PAGE = 500;
export const MAX_POINTS_PER_STROKE = 600;
export const MAX_STICKY_TEXT_CHARS = 500;
export const MAX_STICKY_ANSWER_CHARS = 400;
export const MAX_TEXT_ELEMENT_CHARS = 300;
export const MAX_PAGE_TITLE_CHARS = 60;
export const MAX_STICKY_VOTES = 200;

export const LOCKED_WHITEBOARD_PERMISSION_ERROR =
  'Bảng trắng đang khoá — chỉ Chủ phòng, DJ hoặc người chia sẻ mới được vẽ và chỉnh sửa.';
export const WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR =
  'Chỉ Chủ phòng, DJ hoặc người đang chia sẻ mới được đổi quyền tham gia vẽ trên bảng trắng.';
export const WHITEBOARD_STOP_SHARE_PERMISSION_ERROR =
  'Chỉ Chủ phòng, DJ hoặc người đang chia sẻ mới được dừng chia sẻ bảng trắng.';
export const WHITEBOARD_OWNERSHIP_PERMISSION_ERROR =
  'Bạn chỉ có thể sửa hoặc xoá mục do chính mình tạo.';

export interface WhiteboardCaller {
  userId: string;
  nickname: string;
  role: ParticipantRole;
}

const VALID_BACKGROUNDS = new Set<WhiteboardBackground>([
  'dark-grid',
  'light-grid',
  'plain-dark',
  'plain-light',
]);

const VALID_SHAPES = new Set<WhiteboardShapeElement['shape']>([
  'line',
  'arrow',
  'rect',
  'ellipse',
]);

const VALID_STICKY_CATEGORIES = new Set<WhiteboardStickyCategory>([
  'idea',
  'question',
  'opinion',
]);

const SAFE_NAMED_CSS_COLORS = new Set([
  'black',
  'white',
  'red',
  'green',
  'blue',
  'yellow',
  'orange',
  'purple',
  'pink',
  'cyan',
  'magenta',
  'gray',
  'grey',
  'amber',
  'emerald',
  'sky',
  'indigo',
  'violet',
  'rose',
  'teal',
  'lime',
  'slate',
  'transparent',
]);

const HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_REGEX = /^(?:rgba?|hsla?)\(\s*[-+0-9.%\s,/]+\)$/i;
const SAFE_ID_REGEX = /^[A-Za-z0-9_:-]{1,80}$/;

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

function sanitizeId(raw: unknown, fallbackPrefix: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (SAFE_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
    const cleaned = trimmed.replace(/[^A-Za-z0-9_:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
    if (cleaned.length >= 2) {
      return cleaned;
    }
  }
  return createSafeId(fallbackPrefix);
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampCoord(value: number): number {
  const clamped = clampNumber(value, WHITEBOARD_COORD_MIN, WHITEBOARD_COORD_MAX);
  return normalizeZero(Math.round(clamped * 10) / 10);
}

function clampPressure(value: number): number {
  const clamped = clampNumber(value, 0.05, 1);
  return normalizeZero(Math.round(clamped * 100) / 100);
}

function cleanSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanMultilineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeAuthorName(raw: unknown): string {
  return cleanSingleLine(raw, 32) || 'Thành viên';
}

export function isValidWhiteboardColor(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32) return false;
  if (HEX_COLOR_REGEX.test(trimmed)) return true;
  if (FUNC_COLOR_REGEX.test(trimmed)) return true;
  if (SAFE_NAMED_CSS_COLORS.has(trimmed.toLowerCase())) return true;
  return false;
}

export function sanitizeWhiteboardColor(raw: unknown, fallback = '#f8fafc'): string {
  if (!isValidWhiteboardColor(raw)) return fallback;
  return raw.trim();
}

function sanitizeOptionalFill(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return null;
  if (!isValidWhiteboardColor(trimmed)) return null;
  return trimmed;
}

function resolveTimestamp(nowMs?: number): number {
  return typeof nowMs === 'number' && Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
}

export function createDefaultWhiteboardPage(index = 1, nowMs?: number): WhiteboardPage {
  const safeIndex =
    typeof index === 'number' && Number.isFinite(index) && index >= 1 ? Math.floor(index) : 1;
  return {
    id: `page-${safeIndex}`,
    title: `Trang ${safeIndex}`,
    elements: [],
    createdAt: resolveTimestamp(nowMs),
  };
}

export function createDefaultRoomWhiteboard(nowMs?: number): RoomWhiteboardState {
  const ts = resolveTimestamp(nowMs);
  const firstPage = createDefaultWhiteboardPage(1, ts);
  return {
    activePageId: firstPage.id,
    pages: [firstPage],
    background: 'dark-grid',
    isShared: false,
    sharedBy: null,
    sharedByUserId: null,
    sharedAt: null,
    locked: false,
    presenterName: null,
    updatedAt: ts,
  };
}

export function simplifyStrokePoints(
  points: WhiteboardPoint[],
  minDist = 1.2,
  maxPoints = MAX_POINTS_PER_STROKE
): WhiteboardPoint[] {
  if (!Array.isArray(points) || points.length === 0) {
    return [];
  }

  const safeMinDist = typeof minDist === 'number' && Number.isFinite(minDist) && minDist >= 0 ? minDist : 1.2;
  const safeMaxPoints =
    typeof maxPoints === 'number' && Number.isFinite(maxPoints) && maxPoints >= 1
      ? Math.floor(maxPoints)
      : MAX_POINTS_PER_STROKE;

  const sanitized: WhiteboardPoint[] = [];
  for (const rawPt of points) {
    if (!rawPt || typeof rawPt !== 'object') continue;
    if (typeof rawPt.x !== 'number' || !Number.isFinite(rawPt.x)) continue;
    if (typeof rawPt.y !== 'number' || !Number.isFinite(rawPt.y)) continue;

    const pt: WhiteboardPoint = {
      x: clampCoord(rawPt.x),
      y: clampCoord(rawPt.y),
    };
    if (typeof rawPt.p === 'number' && Number.isFinite(rawPt.p)) {
      pt.p = clampPressure(rawPt.p);
    }
    sanitized.push(pt);
  }

  if (sanitized.length === 0) {
    return [];
  }
  if (sanitized.length === 1 || safeMaxPoints === 1) {
    return [{ ...sanitized[0] }];
  }

  const kept: WhiteboardPoint[] = [{ ...sanitized[0] }];
  for (let i = 1; i < sanitized.length - 1; i += 1) {
    const candidate = sanitized[i];
    const prev = kept[kept.length - 1];
    const dist = Math.hypot(candidate.x - prev.x, candidate.y - prev.y);
    if (dist >= safeMinDist) {
      kept.push({ ...candidate });
    }
  }

  const last = sanitized[sanitized.length - 1];
  const tail = kept[kept.length - 1];
  const tailDist = Math.hypot(last.x - tail.x, last.y - tail.y);
  if (kept.length === 1) {
    if (last.x !== tail.x || last.y !== tail.y) {
      kept.push({ ...last });
    } else if (last.p !== undefined) {
      kept[0] = { ...tail, p: last.p };
    }
  } else if (tailDist < safeMinDist) {
    // Replace penultimate close point with exact stroke endpoint so index 0 and last point are preserved
    kept[kept.length - 1] = { ...last };
  } else {
    kept.push({ ...last });
  }

  if (kept.length <= safeMaxPoints) {
    return kept;
  }

  const downsampled: WhiteboardPoint[] = [{ ...kept[0] }];
  const interiorCount = safeMaxPoints - 2;
  for (let i = 1; i <= interiorCount; i += 1) {
    const srcIdx = Math.round((i * (kept.length - 1)) / (safeMaxPoints - 1));
    downsampled.push({ ...kept[srcIdx] });
  }
  downsampled.push({ ...kept[kept.length - 1] });
  return downsampled;
}

function cloneWhiteboardElement(el: WhiteboardElement): WhiteboardElement {
  const base = {
    id: typeof el.id === 'string' && el.id ? el.id : createSafeId('wb'),
    authorId: typeof el.authorId === 'string' ? el.authorId : '',
    authorName: sanitizeAuthorName(el.authorName),
    createdAt: typeof el.createdAt === 'number' && Number.isFinite(el.createdAt) ? el.createdAt : 0,
    updatedAt: typeof el.updatedAt === 'number' && Number.isFinite(el.updatedAt) ? el.updatedAt : 0,
  };

  switch (el.kind) {
    case 'stroke':
      return {
        ...base,
        kind: 'stroke',
        mode: el.mode === 'highlighter' ? 'highlighter' : 'pen',
        points: Array.isArray(el.points)
          ? el.points
              .filter(
                (pt) =>
                  Boolean(pt) &&
                  typeof pt.x === 'number' &&
                  Number.isFinite(pt.x) &&
                  typeof pt.y === 'number' &&
                  Number.isFinite(pt.y)
              )
              .slice(0, MAX_POINTS_PER_STROKE)
              .map((pt) =>
                typeof pt.p === 'number' && Number.isFinite(pt.p)
                  ? { x: clampCoord(pt.x), y: clampCoord(pt.y), p: clampPressure(pt.p) }
                  : { x: clampCoord(pt.x), y: clampCoord(pt.y) }
              )
          : [],
        color: sanitizeWhiteboardColor(el.color, '#f8fafc'),
        width:
          typeof el.width === 'number' && Number.isFinite(el.width)
            ? normalizeZero(Math.round(clampNumber(el.width, 1, 48) * 10) / 10)
            : 3,
        opacity:
          typeof el.opacity === 'number' && Number.isFinite(el.opacity)
            ? normalizeZero(Math.round(clampNumber(el.opacity, 0.15, 1) * 100) / 100)
            : 1,
      };

    case 'shape':
      return {
        ...base,
        kind: 'shape',
        shape: VALID_SHAPES.has(el.shape) ? el.shape : 'rect',
        x1: typeof el.x1 === 'number' && Number.isFinite(el.x1) ? clampCoord(el.x1) : 0,
        y1: typeof el.y1 === 'number' && Number.isFinite(el.y1) ? clampCoord(el.y1) : 0,
        x2: typeof el.x2 === 'number' && Number.isFinite(el.x2) ? clampCoord(el.x2) : 0,
        y2: typeof el.y2 === 'number' && Number.isFinite(el.y2) ? clampCoord(el.y2) : 0,
        color: sanitizeWhiteboardColor(el.color, '#f8fafc'),
        width:
          typeof el.width === 'number' && Number.isFinite(el.width)
            ? normalizeZero(Math.round(clampNumber(el.width, 1, 32) * 10) / 10)
            : 3,
        fill: sanitizeOptionalFill(el.fill),
      };

    case 'text':
      return {
        ...base,
        kind: 'text',
        x: typeof el.x === 'number' && Number.isFinite(el.x) ? clampCoord(el.x) : 0,
        y: typeof el.y === 'number' && Number.isFinite(el.y) ? clampCoord(el.y) : 0,
        text: cleanMultilineText(el.text, MAX_TEXT_ELEMENT_CHARS),
        color: sanitizeWhiteboardColor(el.color, '#f8fafc'),
        fontSize:
          typeof el.fontSize === 'number' && Number.isFinite(el.fontSize)
            ? Math.round(clampNumber(el.fontSize, 12, 72))
            : 20,
      };

    case 'sticky': {
      const votes: string[] = [];
      if (Array.isArray(el.votes)) {
        const seen = new Set<string>();
        for (const v of el.votes) {
          if (typeof v === 'string' && v.trim() && !seen.has(v.trim())) {
            seen.add(v.trim());
            votes.push(v.trim().slice(0, 64));
            if (votes.length >= MAX_STICKY_VOTES) break;
          }
        }
      }
      const cleanAns = cleanMultilineText(el.answer, MAX_STICKY_ANSWER_CHARS);
      const cleanAnsweredBy = cleanSingleLine(el.answeredBy, 32);
      const sticky: WhiteboardStickyElement = {
        ...base,
        kind: 'sticky',
        category: VALID_STICKY_CATEGORIES.has(el.category) ? el.category : 'idea',
        x: typeof el.x === 'number' && Number.isFinite(el.x) ? clampCoord(el.x) : 0,
        y: typeof el.y === 'number' && Number.isFinite(el.y) ? clampCoord(el.y) : 0,
        width:
          typeof el.width === 'number' && Number.isFinite(el.width)
            ? Math.round(clampNumber(el.width, 160, 480))
            : 240,
        height:
          typeof el.height === 'number' && Number.isFinite(el.height)
            ? Math.round(clampNumber(el.height, 110, 420))
            : 160,
        text: cleanMultilineText(el.text, MAX_STICKY_TEXT_CHARS),
        ...(isValidWhiteboardColor(el.color) ? { color: el.color.trim() } : {}),
        votes,
        resolved: Boolean(el.resolved),
        ...(cleanAns ? { answer: cleanAns } : {}),
        ...(cleanAnsweredBy ? { answeredBy: cleanAnsweredBy } : {}),
      };
      return sticky;
    }
  }
}

export function cloneRoomWhiteboard(
  state?: RoomWhiteboardState | null,
  nowMs?: number
): RoomWhiteboardState {
  const ts = resolveTimestamp(nowMs);
  if (!state || typeof state !== 'object') {
    return createDefaultRoomWhiteboard(ts);
  }

  const clonedPages: WhiteboardPage[] = [];
  if (Array.isArray(state.pages)) {
    const seenPageIds = new Set<string>();
    for (let i = 0; i < state.pages.length && clonedPages.length < MAX_WHITEBOARD_PAGES; i += 1) {
      const rawPage = state.pages[i];
      if (!rawPage || typeof rawPage !== 'object') continue;
      const pageNum = clonedPages.length + 1;
      let pageId =
        typeof rawPage.id === 'string' && SAFE_ID_REGEX.test(rawPage.id.trim())
          ? rawPage.id.trim()
          : `page-${pageNum}`;
      if (seenPageIds.has(pageId)) {
        pageId = createSafeId('page');
      }
      seenPageIds.add(pageId);

      const title = cleanSingleLine(rawPage.title, MAX_PAGE_TITLE_CHARS) || `Trang ${pageNum}`;
      const elements: WhiteboardElement[] = [];
      if (Array.isArray(rawPage.elements)) {
        for (const rawEl of rawPage.elements) {
          if (!rawEl || typeof rawEl !== 'object') continue;
          const kind = (rawEl as { kind?: unknown }).kind;
          if (kind !== 'stroke' && kind !== 'shape' && kind !== 'text' && kind !== 'sticky') {
            continue;
          }
          const clonedEl = cloneWhiteboardElement(rawEl);
          if (clonedEl.kind === 'stroke' && clonedEl.points.length === 0) continue;
          if ((clonedEl.kind === 'text' || clonedEl.kind === 'sticky') && !clonedEl.text) continue;
          elements.push(clonedEl);
          if (elements.length >= MAX_ELEMENTS_PER_PAGE) break;
        }
      }

      clonedPages.push({
        id: pageId,
        title,
        elements,
        createdAt:
          typeof rawPage.createdAt === 'number' && Number.isFinite(rawPage.createdAt)
            ? rawPage.createdAt
            : ts,
      });
    }
  }

  if (clonedPages.length === 0) {
    clonedPages.push(createDefaultWhiteboardPage(1, ts));
  }

  const activePageId =
    typeof state.activePageId === 'string' && clonedPages.some((p) => p.id === state.activePageId)
      ? state.activePageId
      : clonedPages[0].id;

  const background: WhiteboardBackground = VALID_BACKGROUNDS.has(state.background)
    ? state.background
    : 'dark-grid';

  const isShared = Boolean(state.isShared);
  const sharedBy =
    isShared && typeof state.sharedBy === 'string' && cleanSingleLine(state.sharedBy, 32)
      ? cleanSingleLine(state.sharedBy, 32)
      : null;
  const sharedByUserId =
    isShared &&
    typeof state.sharedByUserId === 'string' &&
    state.sharedByUserId.trim().slice(0, 64)
      ? state.sharedByUserId.trim().slice(0, 64)
      : null;
  const sharedAt =
    isShared && typeof state.sharedAt === 'number' && Number.isFinite(state.sharedAt)
      ? Math.floor(state.sharedAt)
      : null;

  const presenterName =
    typeof state.presenterName === 'string' && cleanSingleLine(state.presenterName, 48)
      ? cleanSingleLine(state.presenterName, 48)
      : null;

  const updatedBy = cleanSingleLine(state.updatedBy, 32);

  return {
    activePageId,
    pages: clonedPages,
    background,
    isShared,
    sharedBy,
    sharedByUserId,
    sharedAt,
    locked: Boolean(state.locked),
    presenterName,
    updatedAt:
      typeof state.updatedAt === 'number' && Number.isFinite(state.updatedAt)
        ? state.updatedAt
        : ts,
    ...(updatedBy ? { updatedBy } : {}),
  };
}

export function canEditWhiteboard(
  state: RoomWhiteboardState,
  role: ParticipantRole,
  callerUserId?: string
): { ok: true } | { ok: false; error: string } {
  if (!state.locked) {
    return { ok: true };
  }
  if (role === 'host' || role === 'dj') {
    return { ok: true };
  }
  if (callerUserId && state.isShared && state.sharedByUserId === callerUserId) {
    return { ok: true };
  }
  return {
    ok: false,
    error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
  };
}

function resolveTargetPage(
  state: RoomWhiteboardState,
  requestedPageId?: unknown
): WhiteboardPage | null {
  const pageId =
    typeof requestedPageId === 'string' && requestedPageId.trim()
      ? requestedPageId.trim()
      : state.activePageId;
  return state.pages.find((p) => p.id === pageId) ?? null;
}

export function applyWhiteboardElementUpsert(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; element: WhiteboardElement }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Dữ liệu phần tử bảng trắng không hợp lệ.' };
  }
  const rawPayload = payload as Partial<WhiteboardElementUpsertPayload> & Record<string, unknown>;
  if (!rawPayload.element || typeof rawPayload.element !== 'object') {
    return { ok: false, error: 'Dữ liệu phần tử bảng trắng không hợp lệ.' };
  }

  const page = resolveTargetPage(base, rawPayload.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  const rawEl = rawPayload.element as Partial<WhiteboardElement> & Record<string, unknown>;
  const elementId = sanitizeId(rawEl.id, 'wb');
  const existingIdx = page.elements.findIndex((el) => el.id === elementId);
  const existing = existingIdx >= 0 ? page.elements[existingIdx] : undefined;

  if (existing) {
    if (caller.role === 'member' && existing.authorId !== caller.userId) {
      return { ok: false, error: WHITEBOARD_OWNERSHIP_PERMISSION_ERROR };
    }
    if (existing.kind !== rawEl.kind) {
      return { ok: false, error: 'Không thể thay đổi loại phần tử bảng trắng.' };
    }
  } else if (page.elements.length >= MAX_ELEMENTS_PER_PAGE) {
    return {
      ok: false,
      error: 'Trang bảng trắng đã đạt giới hạn 500 phần tử — hãy thêm trang mới.',
    };
  }

  const actorName = sanitizeAuthorName(caller.nickname);
  const actorId = typeof caller.userId === 'string' && caller.userId.trim() ? caller.userId.trim() : 'anon';
  const meta = {
    id: elementId,
    authorId: existing ? existing.authorId : actorId,
    authorName: existing ? existing.authorName : actorName,
    createdAt: existing ? existing.createdAt : ts,
    updatedAt: ts,
  };

  let sanitizedElement: WhiteboardElement;

  switch (rawEl.kind) {
    case 'stroke': {
      const rawStroke = rawEl as Partial<WhiteboardStrokeElement>;
      if (rawStroke.mode !== 'pen' && rawStroke.mode !== 'highlighter') {
        return { ok: false, error: 'Chế độ nét vẽ không hợp lệ.' };
      }
      if (!Array.isArray(rawStroke.points)) {
        return { ok: false, error: 'Danh sách điểm nét vẽ không hợp lệ.' };
      }
      const points = simplifyStrokePoints(rawStroke.points);
      if (points.length < 1) {
        return { ok: false, error: 'Nét vẽ cần có ít nhất 1 điểm hợp lệ.' };
      }
      const defaultWidth = rawStroke.mode === 'highlighter' ? 18 : 3;
      const defaultOpacity = rawStroke.mode === 'highlighter' ? 0.4 : 1;
      const width =
        typeof rawStroke.width === 'number' && Number.isFinite(rawStroke.width)
          ? normalizeZero(Math.round(clampNumber(rawStroke.width, 1, 48) * 10) / 10)
          : defaultWidth;
      const opacity =
        typeof rawStroke.opacity === 'number' && Number.isFinite(rawStroke.opacity)
          ? normalizeZero(Math.round(clampNumber(rawStroke.opacity, 0.15, 1) * 100) / 100)
          : defaultOpacity;

      sanitizedElement = {
        ...meta,
        kind: 'stroke',
        mode: rawStroke.mode,
        points,
        color: sanitizeWhiteboardColor(rawStroke.color, '#f8fafc'),
        width,
        opacity,
      };
      break;
    }

    case 'shape': {
      const rawShape = rawEl as Partial<WhiteboardShapeElement>;
      if (!rawShape.shape || !VALID_SHAPES.has(rawShape.shape)) {
        return { ok: false, error: 'Loại hình vẽ không hợp lệ.' };
      }
      if (
        typeof rawShape.x1 !== 'number' ||
        !Number.isFinite(rawShape.x1) ||
        typeof rawShape.y1 !== 'number' ||
        !Number.isFinite(rawShape.y1) ||
        typeof rawShape.x2 !== 'number' ||
        !Number.isFinite(rawShape.x2) ||
        typeof rawShape.y2 !== 'number' ||
        !Number.isFinite(rawShape.y2)
      ) {
        return { ok: false, error: 'Toạ độ hình vẽ không hợp lệ.' };
      }
      const width =
        typeof rawShape.width === 'number' && Number.isFinite(rawShape.width)
          ? normalizeZero(Math.round(clampNumber(rawShape.width, 1, 32) * 10) / 10)
          : 3;

      sanitizedElement = {
        ...meta,
        kind: 'shape',
        shape: rawShape.shape,
        x1: clampCoord(rawShape.x1),
        y1: clampCoord(rawShape.y1),
        x2: clampCoord(rawShape.x2),
        y2: clampCoord(rawShape.y2),
        color: sanitizeWhiteboardColor(rawShape.color, '#f8fafc'),
        width,
        fill: sanitizeOptionalFill(rawShape.fill),
      };
      break;
    }

    case 'text': {
      const rawText = rawEl as Partial<WhiteboardTextElement>;
      if (
        typeof rawText.x !== 'number' ||
        !Number.isFinite(rawText.x) ||
        typeof rawText.y !== 'number' ||
        !Number.isFinite(rawText.y)
      ) {
        return { ok: false, error: 'Toạ độ văn bản không hợp lệ.' };
      }
      const text = cleanMultilineText(rawText.text, MAX_TEXT_ELEMENT_CHARS);
      if (!text) {
        return { ok: false, error: 'Nội dung văn bản không được để trống.' };
      }
      const fontSize =
        typeof rawText.fontSize === 'number' && Number.isFinite(rawText.fontSize)
          ? Math.round(clampNumber(rawText.fontSize, 12, 72))
          : 20;

      sanitizedElement = {
        ...meta,
        kind: 'text',
        x: clampCoord(rawText.x),
        y: clampCoord(rawText.y),
        text,
        color: sanitizeWhiteboardColor(rawText.color, '#f8fafc'),
        fontSize,
      };
      break;
    }

    case 'sticky': {
      const rawSticky = rawEl as Partial<WhiteboardStickyElement>;
      if (!rawSticky.category || !VALID_STICKY_CATEGORIES.has(rawSticky.category)) {
        return { ok: false, error: 'Phân loại thẻ ghi chú không hợp lệ.' };
      }
      if (
        typeof rawSticky.x !== 'number' ||
        !Number.isFinite(rawSticky.x) ||
        typeof rawSticky.y !== 'number' ||
        !Number.isFinite(rawSticky.y)
      ) {
        return { ok: false, error: 'Toạ độ thẻ ghi chú không hợp lệ.' };
      }
      const text = cleanMultilineText(rawSticky.text, MAX_STICKY_TEXT_CHARS);
      if (!text) {
        return { ok: false, error: 'Nội dung thẻ ghi chú không được để trống.' };
      }

      const prevSticky = existing?.kind === 'sticky' ? existing : undefined;
      const width =
        typeof rawSticky.width === 'number' && Number.isFinite(rawSticky.width)
          ? Math.round(clampNumber(rawSticky.width, 160, 480))
          : (prevSticky?.width ?? 240);
      const height =
        typeof rawSticky.height === 'number' && Number.isFinite(rawSticky.height)
          ? Math.round(clampNumber(rawSticky.height, 110, 420))
          : (prevSticky?.height ?? 160);

      const preservedVotes = prevSticky ? [...prevSticky.votes] : [];
      const resolved =
        rawSticky.resolved !== undefined
          ? Boolean(rawSticky.resolved)
          : (prevSticky?.resolved ?? false);
      const answer =
        rawSticky.answer !== undefined
          ? cleanMultilineText(rawSticky.answer, MAX_STICKY_ANSWER_CHARS) || undefined
          : prevSticky?.answer;

      let answeredBy = prevSticky?.answeredBy;
      if (!prevSticky) {
        if (resolved || answer) {
          answeredBy = cleanSingleLine(rawSticky.answeredBy, 32) || actorName;
        }
      } else if (answer !== prevSticky.answer || resolved !== prevSticky.resolved) {
        answeredBy = resolved || answer ? actorName : undefined;
      }

      const stickyColor = isValidWhiteboardColor(rawSticky.color)
        ? rawSticky.color.trim()
        : prevSticky?.color;

      sanitizedElement = {
        ...meta,
        kind: 'sticky',
        category: rawSticky.category,
        x: clampCoord(rawSticky.x),
        y: clampCoord(rawSticky.y),
        width,
        height,
        text,
        ...(stickyColor ? { color: stickyColor } : {}),
        votes: preservedVotes,
        resolved,
        ...(answer ? { answer } : {}),
        ...(answeredBy ? { answeredBy } : {}),
      };
      break;
    }

    default:
      return { ok: false, error: 'Loại phần tử bảng trắng không hợp lệ.' };
  }

  if (existingIdx >= 0) {
    page.elements[existingIdx] = sanitizedElement;
  } else {
    page.elements.push(sanitizedElement);
  }
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = actorName;

  return {
    ok: true,
    whiteboard: base,
    element: cloneWhiteboardElement(sanitizedElement),
  };
}

export function applyWhiteboardElementDelete(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; removedElementId: string }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Yêu cầu xoá phần tử không hợp lệ.' };
  }
  const raw = payload as Partial<WhiteboardElementDeletePayload>;
  const elementId = typeof raw.elementId === 'string' ? raw.elementId.trim() : '';
  if (!elementId) {
    return { ok: false, error: 'Thiếu mã phần tử cần xoá.' };
  }

  const page = resolveTargetPage(base, raw.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  const idx = page.elements.findIndex((el) => el.id === elementId);
  if (idx === -1) {
    return { ok: false, error: 'Không tìm thấy phần tử trên trang bảng trắng.' };
  }

  const target = page.elements[idx];
  if (caller.role === 'member' && target.authorId !== caller.userId) {
    return { ok: false, error: WHITEBOARD_OWNERSHIP_PERMISSION_ERROR };
  }

  page.elements.splice(idx, 1);
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
    removedElementId: elementId,
  };
}

export function applyWhiteboardStickyVote(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; element: WhiteboardStickyElement }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const voterId = typeof caller.userId === 'string' ? caller.userId.trim().slice(0, 64) : '';
  if (!voterId) {
    return { ok: false, error: 'Không xác định được người bình chọn.' };
  }

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Dữ liệu bình chọn không hợp lệ.' };
  }
  const raw = payload as Partial<WhiteboardStickyVotePayload>;
  const elementId = typeof raw.elementId === 'string' ? raw.elementId.trim() : '';
  if (!elementId) {
    return { ok: false, error: 'Thiếu mã thẻ ghi chú.' };
  }

  const page = resolveTargetPage(base, raw.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  const found = page.elements.find((el) => el.id === elementId);
  if (!found || found.kind !== 'sticky') {
    return { ok: false, error: 'Không tìm thấy thẻ ghi chú để bình chọn.' };
  }

  const existingVoteIdx = found.votes.indexOf(voterId);
  if (existingVoteIdx >= 0) {
    found.votes.splice(existingVoteIdx, 1);
  } else {
    if (found.votes.length >= MAX_STICKY_VOTES) {
      return { ok: false, error: 'Thẻ ghi chú đã đạt giới hạn 200 lượt bình chọn.' };
    }
    found.votes.push(voterId);
  }

  found.updatedAt = ts;
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
    element: cloneWhiteboardElement(found) as WhiteboardStickyElement,
  };
}

export function applyWhiteboardStickyResolve(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; element: WhiteboardStickyElement }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Dữ liệu giải đáp thẻ ghi chú không hợp lệ.' };
  }
  const raw = payload as Partial<WhiteboardStickyResolvePayload>;
  const elementId = typeof raw.elementId === 'string' ? raw.elementId.trim() : '';
  if (!elementId) {
    return { ok: false, error: 'Thiếu mã thẻ ghi chú.' };
  }

  const page = resolveTargetPage(base, raw.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  const found = page.elements.find((el) => el.id === elementId);
  if (!found || found.kind !== 'sticky') {
    return { ok: false, error: 'Không tìm thấy thẻ ghi chú.' };
  }

  const isActiveSharer = Boolean(
    caller.userId && base.isShared && base.sharedByUserId === caller.userId
  );
  if (
    base.locked &&
    caller.role !== 'host' &&
    caller.role !== 'dj' &&
    !isActiveSharer &&
    found.authorId !== caller.userId
  ) {
    return { ok: false, error: LOCKED_WHITEBOARD_PERMISSION_ERROR };
  }

  const actorName = sanitizeAuthorName(caller.nickname);
  const resolved = Boolean(raw.resolved);
  const nextAnswer =
    raw.answer !== undefined
      ? cleanMultilineText(raw.answer, MAX_STICKY_ANSWER_CHARS)
      : (found.answer ?? '');

  found.resolved = resolved;
  if (nextAnswer) {
    found.answer = nextAnswer;
  } else {
    delete found.answer;
  }

  if (resolved || nextAnswer) {
    found.answeredBy = actorName;
  } else {
    delete found.answeredBy;
  }

  found.updatedAt = ts;
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = actorName;

  return {
    ok: true,
    whiteboard: base,
    element: cloneWhiteboardElement(found) as WhiteboardStickyElement,
  };
}

export function applyWhiteboardUndo(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload?: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; removedElementId: string }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  const raw =
    payload && typeof payload === 'object' ? (payload as Partial<WhiteboardUndoPayload>) : {};
  const page = resolveTargetPage(base, raw.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  let targetIdx = -1;
  let bestCreatedAt = -Infinity;
  for (let i = page.elements.length - 1; i >= 0; i -= 1) {
    const el = page.elements[i];
    if (el.authorId === caller.userId) {
      if (targetIdx === -1 || el.createdAt > bestCreatedAt) {
        targetIdx = i;
        bestCreatedAt = el.createdAt;
      }
    }
  }

  if (targetIdx === -1) {
    return {
      ok: false,
      error: 'Không còn nét vẽ hoặc thẻ nào của bạn trên trang này để hoàn tác.',
    };
  }

  const [removed] = page.elements.splice(targetIdx, 1);
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
    removedElementId: removed.id,
  };
}

export function applyWhiteboardPageAdd(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload?: unknown,
  nowMs?: number
):
  | { ok: true; whiteboard: RoomWhiteboardState; page: WhiteboardPage }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  if (base.pages.length >= MAX_WHITEBOARD_PAGES) {
    return { ok: false, error: 'Bảng trắng đã đạt giới hạn tối đa 10 trang.' };
  }

  const raw =
    payload && typeof payload === 'object' ? (payload as Partial<WhiteboardPageAddPayload>) : {};
  const nextNumber = base.pages.length + 1;

  let idCounter = nextNumber;
  while (base.pages.some((p) => p.id === `page-${idCounter}`)) {
    idCounter += 1;
  }

  const customTitle = cleanSingleLine(raw.title, MAX_PAGE_TITLE_CHARS);
  const newPage: WhiteboardPage = {
    id: `page-${idCounter}`,
    title: customTitle || `Trang ${nextNumber}`,
    elements: [],
    createdAt: ts,
  };

  base.pages.push(newPage);
  base.activePageId = newPage.id;
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
    page: { ...newPage, elements: [] },
  };
}

export function applyWhiteboardPageSelect(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
): { ok: true; whiteboard: RoomWhiteboardState } | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }
  const raw = payload as Partial<WhiteboardPageSelectPayload>;
  const pageId = typeof raw.pageId === 'string' ? raw.pageId.trim() : '';
  const target = base.pages.find((p) => p.id === pageId);
  if (!target) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  base.activePageId = target.id;
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
  };
}

export function applyWhiteboardPageDelete(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
): { ok: true; whiteboard: RoomWhiteboardState } | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  if (base.pages.length <= 1) {
    return { ok: false, error: 'Bảng trắng phải có ít nhất 1 trang.' };
  }

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }
  const raw = payload as Partial<WhiteboardPageDeletePayload>;
  const pageId = typeof raw.pageId === 'string' ? raw.pageId.trim() : '';
  const idx = base.pages.findIndex((p) => p.id === pageId);
  if (idx === -1) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  const wasActive = base.activePageId === pageId;
  base.pages.splice(idx, 1);
  if (wasActive) {
    const adjacentIdx = Math.max(0, Math.min(idx, base.pages.length - 1));
    base.activePageId = base.pages[adjacentIdx].id;
  }

  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
  };
}

export function applyWhiteboardClearPage(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload?: unknown,
  nowMs?: number
): { ok: true; whiteboard: RoomWhiteboardState } | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  const perm = canEditWhiteboard(base, caller.role, caller.userId);
  if (!perm.ok) return perm;

  const raw =
    payload && typeof payload === 'object' ? (payload as Partial<WhiteboardClearPagePayload>) : {};
  const page = resolveTargetPage(base, raw.pageId);
  if (!page) {
    return { ok: false, error: 'Không tìm thấy trang bảng trắng.' };
  }

  page.elements = [];
  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = sanitizeAuthorName(caller.nickname);

  return {
    ok: true,
    whiteboard: base,
  };
}

export type WhiteboardShareTransition = 'started' | 'stopped' | null;

export function formatWhiteboardShareSystemMessage(
  transition: 'started' | 'stopped',
  nickname: string,
  locked: boolean
): string {
  const actor = sanitizeAuthorName(nickname);
  if (transition === 'stopped') {
    return `📋 ${actor} đã kết thúc phiên chia sẻ Bảng trắng.`;
  }
  if (!locked) {
    return `🎨 ${actor} đang chia sẻ Bảng trắng tương tác — mọi người đều thấy và có thể cùng tham gia vẽ, trao đổi ngay trên bảng!`;
  }
  return `🎨 ${actor} đang chia sẻ Bảng trắng tương tác cho cả phòng cùng xem.`;
}

export function applyWhiteboardSetConfig(
  current: RoomWhiteboardState | undefined | null,
  caller: WhiteboardCaller,
  payload: unknown,
  nowMs?: number
):
  | {
      ok: true;
      whiteboard: RoomWhiteboardState;
      shareTransition: WhiteboardShareTransition;
    }
  | { ok: false; error: string } {
  const ts = resolveTimestamp(nowMs);
  const base = cloneRoomWhiteboard(current, ts);

  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Cấu hình bảng trắng không hợp lệ.' };
  }
  const raw = payload as Partial<WhiteboardSetConfigPayload> & Record<string, unknown>;
  const actorName = sanitizeAuthorName(caller.nickname);
  const actorId = typeof caller.userId === 'string' && caller.userId.trim() ? caller.userId.trim().slice(0, 64) : '';

  const prevIsShared = base.isShared;
  const prevSharedByUserId = base.sharedByUserId;

  if (raw.isShared !== undefined) {
    if (typeof raw.isShared !== 'boolean') {
      return { ok: false, error: 'Cấu hình chia sẻ bảng trắng không hợp lệ.' };
    }
    if (raw.isShared === true) {
      const canStartOrTakeOverShare =
        !base.locked ||
        caller.role === 'host' ||
        caller.role === 'dj' ||
        Boolean(actorId && base.sharedByUserId === actorId);
      if (!canStartOrTakeOverShare) {
        return { ok: false, error: LOCKED_WHITEBOARD_PERMISSION_ERROR };
      }
      base.isShared = true;
      base.sharedBy = actorName;
      base.sharedByUserId = actorId || null;
      base.sharedAt = ts;
      if (raw.presenterName === undefined) {
        base.presenterName = actorName;
      }
    } else {
      const canStopShare =
        caller.role === 'host' ||
        caller.role === 'dj' ||
        Boolean(actorId && prevSharedByUserId === actorId);
      if (!canStopShare) {
        return { ok: false, error: WHITEBOARD_STOP_SHARE_PERMISSION_ERROR };
      }
      base.isShared = false;
      base.sharedBy = null;
      base.sharedByUserId = null;
      base.sharedAt = null;
      base.presenterName = null;
    }
  }

  if (raw.locked !== undefined) {
    if (typeof raw.locked !== 'boolean') {
      return { ok: false, error: 'Cấu hình khoá bảng trắng không hợp lệ.' };
    }
    if (raw.locked !== base.locked) {
      const isNextActiveSharer = Boolean(
        actorId && base.isShared && base.sharedByUserId === actorId
      );
      const isOutgoingActiveSharer = Boolean(
        actorId && prevIsShared && prevSharedByUserId === actorId && raw.isShared === false
      );
      if (
        caller.role !== 'host' &&
        caller.role !== 'dj' &&
        !isNextActiveSharer &&
        !isOutgoingActiveSharer
      ) {
        return { ok: false, error: WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR };
      }
    }
    base.locked = raw.locked;
  }

  if (raw.background !== undefined) {
    const perm = canEditWhiteboard(base, caller.role, caller.userId);
    if (!perm.ok) return perm;
    if (
      typeof raw.background !== 'string' ||
      !VALID_BACKGROUNDS.has(raw.background as WhiteboardBackground)
    ) {
      return { ok: false, error: 'Phông nền bảng trắng không hợp lệ.' };
    }
    base.background = raw.background as WhiteboardBackground;
  }

  if (raw.presenterName !== undefined) {
    const perm = canEditWhiteboard(base, caller.role, caller.userId);
    if (!perm.ok) return perm;
    if (raw.presenterName === null) {
      base.presenterName = null;
    } else if (typeof raw.presenterName === 'string') {
      const cleaned = cleanSingleLine(raw.presenterName, 48);
      base.presenterName = cleaned || null;
    } else {
      return { ok: false, error: 'Tên người thuyết trình không hợp lệ.' };
    }
  }

  let shareTransition: WhiteboardShareTransition = null;
  if (!prevIsShared && base.isShared) {
    shareTransition = 'started';
  } else if (prevIsShared && !base.isShared) {
    shareTransition = 'stopped';
  }

  base.updatedAt = Math.max(ts, base.updatedAt + 1);
  base.updatedBy = actorName;

  return {
    ok: true,
    whiteboard: base,
    shareTransition,
  };
}

export function sanitizeWhiteboardCursor(
  caller: { socketId: string; userId: string; nickname: string },
  payload: unknown,
  nowMs?: number
): WhiteboardCursorBroadcastPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  if (!caller || typeof caller.socketId !== 'string' || !caller.socketId.trim()) return null;

  const raw = payload as Partial<WhiteboardCursorPayload> & Record<string, unknown>;
  const pageId = typeof raw.pageId === 'string' ? raw.pageId.trim().slice(0, 80) : '';
  if (!pageId) return null;

  if (
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y)
  ) {
    return null;
  }

  let tool: 'cursor' | 'laser' | 'pen' = 'cursor';
  if (raw.tool !== undefined) {
    if (raw.tool !== 'cursor' && raw.tool !== 'laser' && raw.tool !== 'pen') {
      return null;
    }
    tool = raw.tool;
  }

  let pointerType: 'mouse' | 'pen' | 'touch' | undefined;
  if (raw.pointerType !== undefined) {
    if (raw.pointerType !== 'mouse' && raw.pointerType !== 'pen' && raw.pointerType !== 'touch') {
      return null;
    }
    pointerType = raw.pointerType;
  }

  const ts = resolveTimestamp(nowMs);
  const out: WhiteboardCursorBroadcastPayload = {
    socketId: caller.socketId.trim(),
    userId: typeof caller.userId === 'string' && caller.userId.trim() ? caller.userId.trim() : 'anon',
    nickname: cleanSingleLine(caller.nickname, 32) || 'Bạn nghe nhạc',
    pageId,
    x: clampCoord(raw.x),
    y: clampCoord(raw.y),
    tool,
    updatedAt: ts,
  };

  if (Number.isSafeInteger(raw.wbUpdatedAt)) out.wbUpdatedAt = raw.wbUpdatedAt;
  if (Number.isSafeInteger(raw.wbElementCount)) out.wbElementCount = raw.wbElementCount;
  if (typeof raw.wbIsShared === 'boolean') out.wbIsShared = raw.wbIsShared;
  if (typeof raw.wbActivePageId === 'string') out.wbActivePageId = raw.wbActivePageId.slice(0, 128);
  if (raw.digestOnly === true) out.digestOnly = true;
  if (typeof raw.isDrawing === 'boolean') {
    out.isDrawing = raw.isDrawing;
  }
  if (pointerType) {
    out.pointerType = pointerType;
  }
  if (typeof raw.color === 'string' && raw.color.trim()) {
    out.color = sanitizeWhiteboardColor(raw.color, '#38bdf8');
  }

  return out;
}

function getStickyCategoryTagVi(sticky: WhiteboardStickyElement): string {
  if (sticky.category === 'question') {
    return sticky.resolved ? '[Thắc mắc - Đã giải đáp]' : '[Thắc mắc - Chờ giải đáp]';
  }
  if (sticky.category === 'opinion') {
    return '[Ý kiến]';
  }
  return '[Ý tưởng]';
}

function truncateTextWithEllipsis(text: string, maxLen: number): string {
  if (maxLen <= 1) return text.slice(0, Math.max(0, maxLen));
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatSingleStickyLine(sticky: WhiteboardStickyElement, maxLineChars: number): string {
  const tag = getStickyCategoryTagVi(sticky);
  const voteCount = Array.isArray(sticky.votes) ? sticky.votes.length : 0;
  const author = sanitizeAuthorName(sticky.authorName);
  const body = cleanSingleLine(sticky.text, MAX_STICKY_TEXT_CHARS);
  const answer = cleanSingleLine(sticky.answer, MAX_STICKY_ANSWER_CHARS);
  const answeredBy = cleanSingleLine(sticky.answeredBy, 32);

  const prefix = `${tag} (+${voteCount}) ${author}: `;
  if (!answer) {
    const bodyBudget = Math.max(12, maxLineChars - prefix.length);
    return `${prefix}${truncateTextWithEllipsis(body, bodyBudget)}`.slice(0, maxLineChars);
  }

  const answerPrefix = answeredBy ? ` → Giải đáp (${answeredBy}): ` : ' → Giải đáp: ';
  const availableForContent = Math.max(24, maxLineChars - prefix.length - answerPrefix.length);
  if (body.length + answer.length <= availableForContent) {
    return `${prefix}${body}${answerPrefix}${answer}`;
  }

  const bodyShare = Math.max(12, Math.floor(availableForContent * 0.55));
  const truncBody = truncateTextWithEllipsis(body, bodyShare);
  const ansShare = Math.max(12, availableForContent - truncBody.length);
  const truncAns = truncateTextWithEllipsis(answer, ansShare);
  return `${prefix}${truncBody}${answerPrefix}${truncAns}`.slice(0, maxLineChars);
}

export function formatWhiteboardIdeasForMeetingNotes(state: RoomWhiteboardState): string {
  if (!state || typeof state !== 'object' || !Array.isArray(state.pages)) {
    return '';
  }

  const stickies: WhiteboardStickyElement[] = [];
  for (const page of state.pages) {
    if (!page || !Array.isArray(page.elements)) continue;
    for (const el of page.elements) {
      if (el && el.kind === 'sticky' && typeof el.text === 'string' && el.text.trim()) {
        stickies.push(cloneWhiteboardElement(el) as WhiteboardStickyElement);
      }
    }
  }

  if (stickies.length === 0) {
    return '';
  }

  stickies.sort((a, b) => {
    const voteDiff = b.votes.length - a.votes.length;
    if (voteDiff !== 0) return voteDiff;
    return a.createdAt - b.createdAt;
  });

  const maxTotalChars = Math.min(580, MAX_MEETING_ENTRY_CHARS);
  const fullLines = stickies.map((s) => formatSingleStickyLine(s, maxTotalChars));
  const fullJoined = fullLines.join('\n');
  if (fullJoined.length <= maxTotalChars) {
    return fullJoined;
  }

  // Fit multiple sticky cards proportionally when <= 8 cards so every card still appears
  if (stickies.length <= 8) {
    const perCardBudget = Math.max(
      64,
      Math.floor((maxTotalChars - (stickies.length - 1)) / stickies.length)
    );
    const compactLines = stickies.map((s) => formatSingleStickyLine(s, perCardBudget));
    const compactJoined = compactLines.join('\n');
    if (compactJoined.length <= MAX_MEETING_ENTRY_CHARS) {
      return compactJoined;
    }
  }

  // Fallback for > 8 dense cards: pack top-voted cards cleanly within MAX_MEETING_ENTRY_CHARS
  const packed: string[] = [];
  let usedLen = 0;
  for (let i = 0; i < stickies.length; i += 1) {
    const remainingCount = stickies.length - i - 1;
    const reserveSuffix = remainingCount > 0 ? `\n… (+${remainingCount} thẻ khác)`.length : 0;
    const line = formatSingleStickyLine(stickies[i], 140);
    const sep = packed.length > 0 ? 1 : 0;
    if (usedLen + sep + line.length + reserveSuffix > maxTotalChars && packed.length > 0) {
      packed.push(`… (+${stickies.length - i} thẻ khác)`);
      break;
    }
    packed.push(line);
    usedLen += sep + line.length;
  }

  return packed.join('\n').slice(0, MAX_MEETING_ENTRY_CHARS);
}

export function buildWhiteboardActionAck(
  result:
    | {
        ok: true;
        whiteboard: RoomWhiteboardState;
        element?: WhiteboardElement;
        removedElementId?: string;
      }
    | { ok: false; error: string }
): WhiteboardActionAck {
  if (!result.ok) {
    return { ok: false, error: result.error };
  }
  return {
    ok: true,
    whiteboard: result.whiteboard,
    ...(result.element ? { element: result.element } : {}),
    ...(result.removedElementId ? { removedElementId: result.removedElementId } : {}),
  };
}

// Keep the authoritative board private. A preview only needs its sanitized element.
export function whiteboardUpsertResult(
  payload: unknown,
  result: { whiteboard: RoomWhiteboardState; element: WhiteboardElement }
) {
  const input = payload as WhiteboardElementUpsertPayload;
  const { whiteboard, element } = result;
  if (input.stream === true) {
    const pageId = typeof input.pageId === 'string' ? input.pageId.trim() : '';
    return {
      ok: true as const,
      patch: { pageId: pageId || whiteboard.activePageId, element, updatedAt: whiteboard.updatedAt },
    };
  }
  return { ok: true as const, whiteboard: cloneRoomWhiteboard(whiteboard), element };
}

export function whiteboardDigest(board: RoomWhiteboardState) {
  return {
    wbUpdatedAt: board.updatedAt,
    wbElementCount: board.pages.reduce((n, page) => n + page.elements.length, 0),
    wbIsShared: board.isShared,
    wbActivePageId: board.activePageId,
  };
}

export function mergeBoardPatch(board: RoomWhiteboardState, patch: {
  pageId: string; element: WhiteboardElement; updatedAt: number;
}): RoomWhiteboardState {
  if (patch.updatedAt < board.updatedAt) return board;
  const pages = board.pages.map(page => {
    if (page.id !== patch.pageId) return page;
    const elements = page.elements.slice();
    const i = elements.findIndex(el => el.id === patch.element.id);
    elements[i < 0 ? elements.length : i] = patch.element;
    return { ...page, elements };
  });
  return { ...board, pages, updatedAt: patch.updatedAt };
}
