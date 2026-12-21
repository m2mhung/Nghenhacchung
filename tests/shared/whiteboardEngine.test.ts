import { describe, expect, it } from 'vitest';
import {
  applyMeetingEntryAdd,
  createDefaultRoomMeetingNotes,
  MAX_MEETING_ENTRY_CHARS,
} from '../../src/shared/meetingMinutesEngine.js';
import type {
  WhiteboardElement,
  WhiteboardPoint,
  WhiteboardShapeElement,
  WhiteboardStickyElement,
  WhiteboardStrokeElement,
  WhiteboardTextElement,
} from '../../src/shared/types.js';
import {
  applyWhiteboardClearPage,
  applyWhiteboardElementDelete,
  applyWhiteboardElementUpsert,
  applyWhiteboardPageAdd,
  applyWhiteboardPageDelete,
  applyWhiteboardPageSelect,
  applyWhiteboardSetConfig,
  applyWhiteboardStickyResolve,
  applyWhiteboardStickyVote,
  applyWhiteboardUndo,
  canEditWhiteboard,
  cloneRoomWhiteboard,
  createDefaultRoomWhiteboard,
  createDefaultWhiteboardPage,
  formatWhiteboardIdeasForMeetingNotes,
  formatWhiteboardShareSystemMessage,
  LOCKED_WHITEBOARD_PERMISSION_ERROR,
  MAX_ELEMENTS_PER_PAGE,
  MAX_POINTS_PER_STROKE,
  MAX_WHITEBOARD_PAGES,
  sanitizeWhiteboardCursor,
  simplifyStrokePoints,
  WHITEBOARD_COORD_MAX,
  WHITEBOARD_COORD_MIN,
  WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR,
  WHITEBOARD_OWNERSHIP_PERMISSION_ERROR,
  WHITEBOARD_STOP_SHARE_PERMISSION_ERROR,
  WHITEBOARD_VIRTUAL_HEIGHT,
  WHITEBOARD_VIRTUAL_WIDTH,
  type WhiteboardCaller,
} from '../../src/shared/whiteboardEngine.js';

const HOST_CALLER: WhiteboardCaller = {
  userId: 'u-host',
  nickname: 'Minh Chủ Phòng',
  role: 'host',
};

const DJ_CALLER: WhiteboardCaller = {
  userId: 'u-dj',
  nickname: 'Hùng DJ',
  role: 'dj',
};

const MEMBER_LAN: WhiteboardCaller = {
  userId: 'u-lan',
  nickname: 'Lan',
  role: 'member',
};

const MEMBER_PHUONG: WhiteboardCaller = {
  userId: 'u-phuong',
  nickname: 'Phương',
  role: 'member',
};

const DRAFT_META = {
  authorId: '',
  authorName: '',
  createdAt: 0,
  updatedAt: 0,
};

describe('Shared Collaborative Whiteboard Engine & Deterministic Reducers', () => {
  it('initializes clean defaults and deep-clones state without shared references', () => {
    expect(WHITEBOARD_VIRTUAL_WIDTH).toBe(3200);
    expect(WHITEBOARD_VIRTUAL_HEIGHT).toBe(2000);

    const page = createDefaultWhiteboardPage(1, 1000);
    expect(page).toEqual({
      id: 'page-1',
      title: 'Trang 1',
      elements: [],
      createdAt: 1000,
    });

    const initial = createDefaultRoomWhiteboard(1500);
    expect(initial).toEqual({
      activePageId: 'page-1',
      pages: [
        {
          id: 'page-1',
          title: 'Trang 1',
          elements: [],
          createdAt: 1500,
        },
      ],
      background: 'dark-grid',
      isShared: false,
      sharedBy: null,
      sharedByUserId: null,
      sharedAt: null,
      locked: false,
      presenterName: null,
      updatedAt: 1500,
    });

    // Insert a stroke and a sticky, then verify deep clone isolation
    const withStroke = applyWhiteboardElementUpsert(
      initial,
      HOST_CALLER,
      {
        element: {
          id: 's-1',
          kind: 'stroke',
          mode: 'pen',
          points: [
            { x: 10, y: 20, p: 0.5 },
            { x: 40, y: 60, p: 0.8 },
          ],
          color: '#38bdf8',
          width: 4,
          opacity: 1,
        } as WhiteboardStrokeElement,
      },
      1600
    );
    expect(withStroke.ok).toBe(true);
    if (!withStroke.ok) return;

    const withSticky = applyWhiteboardElementUpsert(
      withStroke.whiteboard,
      MEMBER_LAN,
      {
        element: {
          ...DRAFT_META,
          id: 'card-1',
          kind: 'sticky',
          category: 'idea',
          x: 200,
          y: 300,
          width: 240,
          height: 160,
          text: 'Ý tưởng thêm bảng trắng họp nhóm',
          votes: [],
          resolved: false,
        },
      },
      1700
    );
    expect(withSticky.ok).toBe(true);
    if (!withSticky.ok) return;

    const voted = applyWhiteboardStickyVote(
      withSticky.whiteboard,
      DJ_CALLER,
      { elementId: 'card-1' },
      1800
    );
    expect(voted.ok).toBe(true);
    if (!voted.ok) return;

    const cloned = cloneRoomWhiteboard(voted.whiteboard);
    const clonedStroke = cloned.pages[0].elements[0] as WhiteboardStrokeElement;
    const clonedSticky = cloned.pages[0].elements[1] as WhiteboardStickyElement;
    clonedStroke.points[0].x = 999;
    clonedSticky.votes.push('mutated-user');

    const origStroke = voted.whiteboard.pages[0].elements[0] as WhiteboardStrokeElement;
    const origSticky = voted.whiteboard.pages[0].elements[1] as WhiteboardStickyElement;
    expect(origStroke.points[0].x).toBe(10);
    expect(origSticky.votes).toEqual(['u-dj']);

    // Malformed / null state normalizes safely to defaults
    const normalizedFromNull = cloneRoomWhiteboard(null, 2000);
    expect(normalizedFromNull.activePageId).toBe('page-1');
    expect(normalizedFromNull.pages).toHaveLength(1);
    expect(normalizedFromNull.pages[0].title).toBe('Trang 1');
  });

  it('simplifies freehand/stylus stroke points, clamps bounds/pressure, preserves single-dot taps, and downsamples above 600 points', () => {
    // 1. Single-dot stylus tap is preserved so dots render
    const dot = simplifyStrokePoints([{ x: 120.36, y: 250.84, p: 0.01 }]);
    expect(dot).toEqual([{ x: 120.4, y: 250.8, p: 0.05 }]);

    // 2. Stationary duplicate tap collapses cleanly to 1 dot without losing tap
    const stationaryTap = simplifyStrokePoints([
      { x: 50, y: 50, p: 0.4 },
      { x: 50, y: 50, p: 0.75 },
    ]);
    expect(stationaryTap).toEqual([{ x: 50, y: 50, p: 0.75 }]);

    // 3. Filters NaN/Infinity, clamps coords [-800, 4000] & pressure [0.05, 1.0], drops sub-1.2px jitter
    const rawStream: WhiteboardPoint[] = [
      { x: Number.NaN, y: 10 },
      { x: -1200, y: -0.01, p: -0.4 },
      { x: -799.5, y: 0.2, p: 0.5 }, // < 1.2 away from (-800, 0) -> dropped
      { x: -799.1, y: 0.1, p: 0.6 }, // < 1.2 away -> dropped
      { x: 100.44, y: 200.56, p: 0.678 },
      { x: Number.POSITIVE_INFINITY, y: 300 },
      { x: 5200, y: 4800, p: 1.8 },
    ];
    const simplified = simplifyStrokePoints(rawStream);
    expect(simplified).toEqual([
      { x: WHITEBOARD_COORD_MIN, y: 0, p: 0.05 },
      { x: 100.4, y: 200.6, p: 0.68 },
      { x: WHITEBOARD_COORD_MAX, y: WHITEBOARD_COORD_MAX, p: 1 },
    ]);

    // 4. Downsamples evenly when stream exceeds MAX_POINTS_PER_STROKE (600) while keeping endpoints
    const densePoints: WhiteboardPoint[] = [];
    for (let i = 0; i < 1500; i += 1) {
      densePoints.push({
        x: (i * 2) % 3000,
        y: Math.floor((i * 2) / 3000) * 10 + (i % 7) * 3,
        p: 0.2 + ((i % 80) / 100),
      });
    }
    const capped = simplifyStrokePoints(densePoints);
    expect(capped.length).toBe(MAX_POINTS_PER_STROKE);
    expect(capped[0]).toEqual({
      x: densePoints[0].x,
      y: densePoints[0].y,
      p: Math.round(densePoints[0].p! * 100) / 100,
    });
    const lastInput = densePoints[densePoints.length - 1];
    expect(capped[capped.length - 1]).toEqual({
      x: lastInput.x,
      y: lastInput.y,
      p: Math.round(lastInput.p! * 100) / 100,
    });
  });

  it('validates & sanitizes stroke, shape, text, and sticky elements and enforces author ownership & 500-element page limit', () => {
    let state = createDefaultRoomWhiteboard(1000);

    // Stroke sanitization (spoofed authorId ignored, unsafe color falls back to #f8fafc, width & opacity clamped)
    const strokeRes = applyWhiteboardElementUpsert(
      state,
      MEMBER_LAN,
      {
        element: {
          id: 'stroke-lan',
          authorId: 'spoofed-host',
          authorName: 'Spoofed',
          kind: 'stroke',
          mode: 'highlighter',
          points: [{ x: 25, y: 35, p: 0.72 }],
          color: 'javascript:alert(1)',
          width: 99,
          opacity: 0.02,
        } as unknown as WhiteboardElement,
      },
      1100
    );
    expect(strokeRes.ok).toBe(true);
    if (!strokeRes.ok) return;
    state = strokeRes.whiteboard;
    const savedStroke = strokeRes.element as WhiteboardStrokeElement;
    expect(savedStroke.authorId).toBe(MEMBER_LAN.userId);
    expect(savedStroke.authorName).toBe(MEMBER_LAN.nickname);
    expect(savedStroke.color).toBe('#f8fafc');
    expect(savedStroke.width).toBe(48);
    expect(savedStroke.opacity).toBe(0.15);

    // Shape validation
    const shapeRes = applyWhiteboardElementUpsert(
      state,
      DJ_CALLER,
      {
        element: {
          id: 'arrow-1',
          kind: 'shape',
          shape: 'arrow',
          x1: -1000,
          y1: 50,
          x2: 4500,
          y2: 320,
          color: 'rgba(56, 189, 248, 0.85)',
          width: 0.1,
          fill: 'not-a-color',
        } as unknown as WhiteboardShapeElement,
      },
      1200
    );
    expect(shapeRes.ok).toBe(true);
    if (!shapeRes.ok) return;
    state = shapeRes.whiteboard;
    const savedShape = shapeRes.element as WhiteboardShapeElement;
    expect(savedShape.x1).toBe(WHITEBOARD_COORD_MIN);
    expect(savedShape.x2).toBe(WHITEBOARD_COORD_MAX);
    expect(savedShape.width).toBe(1);
    expect(savedShape.fill).toBeNull();
    expect(savedShape.color).toBe('rgba(56, 189, 248, 0.85)');

    // Text validation (empty rejected, fontSize clamped 12..72, max 300 chars)
    const emptyTextRes = applyWhiteboardElementUpsert(state, HOST_CALLER, {
      element: {
        id: 'txt-empty',
        kind: 'text',
        x: 100,
        y: 100,
        text: '   \n  ',
        color: '#ffffff',
        fontSize: 20,
      } as WhiteboardTextElement,
    });
    expect(emptyTextRes.ok).toBe(false);

    const textRes = applyWhiteboardElementUpsert(
      state,
      HOST_CALLER,
      {
        element: {
          id: 'txt-1',
          kind: 'text',
          x: 180,
          y: 220,
          text: `  Kiến trúc hệ thống P2P ${'A'.repeat(350)}  `,
          color: '#fbbf24',
          fontSize: 120,
        } as WhiteboardTextElement,
      },
      1300
    );
    expect(textRes.ok).toBe(true);
    if (!textRes.ok) return;
    state = textRes.whiteboard;
    const savedText = textRes.element as WhiteboardTextElement;
    expect(savedText.fontSize).toBe(72);
    expect(savedText.text.length).toBe(300);

    // Sticky validation & ownership check
    const stickyRes = applyWhiteboardElementUpsert(
      state,
      MEMBER_LAN,
      {
        element: {
          id: 'sticky-lan',
          kind: 'sticky',
          category: 'question',
          x: 400,
          y: 300,
          width: 50,
          height: 900,
          text: 'Có hỗ trợ vẽ bằng Apple Pencil trên iPad không?',
          votes: ['spoofed-vote'],
          resolved: false,
        } as WhiteboardStickyElement,
      },
      1400
    );
    expect(stickyRes.ok).toBe(true);
    if (!stickyRes.ok) return;
    state = stickyRes.whiteboard;
    const savedSticky = stickyRes.element as WhiteboardStickyElement;
    expect(savedSticky.width).toBe(160);
    expect(savedSticky.height).toBe(420);
    expect(savedSticky.votes).toEqual([]);

    // Vote on Lan's sticky first so we verify moving/updating preserves votes & author
    const voteRes = applyWhiteboardStickyVote(state, HOST_CALLER, { elementId: 'sticky-lan' }, 1450);
    expect(voteRes.ok).toBe(true);
    if (!voteRes.ok) return;
    state = voteRes.whiteboard;

    // Another member (Phương) CANNOT edit or delete Lan's sticky
    const illegalMemberEdit = applyWhiteboardElementUpsert(
      state,
      MEMBER_PHUONG,
      {
        element: {
          ...savedSticky,
          x: 600,
          text: 'Phương cố tình sửa thẻ của Lan',
        },
      },
      1500
    );
    expect(illegalMemberEdit).toEqual({
      ok: false,
      error: WHITEBOARD_OWNERSHIP_PERMISSION_ERROR,
    });

    const illegalMemberDelete = applyWhiteboardElementDelete(
      state,
      MEMBER_PHUONG,
      { elementId: 'sticky-lan' },
      1510
    );
    expect(illegalMemberDelete).toEqual({
      ok: false,
      error: WHITEBOARD_OWNERSHIP_PERMISSION_ERROR,
    });

    // Lan CAN move her own sticky, and Host/DJ CAN also move/organize it while preserving original author & votes
    const djMoveSticky = applyWhiteboardElementUpsert(
      state,
      DJ_CALLER,
      {
        element: {
          ...savedSticky,
          x: 640,
          y: 360,
          votes: [],
        },
      },
      1550
    );
    expect(djMoveSticky.ok).toBe(true);
    if (!djMoveSticky.ok) return;
    state = djMoveSticky.whiteboard;
    const movedSticky = djMoveSticky.element as WhiteboardStickyElement;
    expect(movedSticky.x).toBe(640);
    expect(movedSticky.authorId).toBe(MEMBER_LAN.userId);
    expect(movedSticky.authorName).toBe(MEMBER_LAN.nickname);
    expect(movedSticky.createdAt).toBe(1400);
    expect(movedSticky.updatedAt).toBe(1550);
    expect(movedSticky.votes).toEqual([HOST_CALLER.userId]);

    // Enforce MAX_ELEMENTS_PER_PAGE (500)
    const currentCount = state.pages[0].elements.length;
    for (let i = currentCount; i < MAX_ELEMENTS_PER_PAGE; i += 1) {
      const r = applyWhiteboardElementUpsert(
        state,
        HOST_CALLER,
        {
          element: {
            id: `fill-${i}`,
            kind: 'stroke',
            mode: 'pen',
            points: [{ x: i, y: i }],
            color: '#fff',
            width: 2,
            opacity: 1,
          } as WhiteboardStrokeElement,
        },
        2000 + i
      );
      expect(r.ok).toBe(true);
      if (r.ok) state = r.whiteboard;
    }
    expect(state.pages[0].elements).toHaveLength(MAX_ELEMENTS_PER_PAGE);

    const overLimitInsert = applyWhiteboardElementUpsert(state, HOST_CALLER, {
      element: {
        id: 'overflow-501',
        kind: 'stroke',
        mode: 'pen',
        points: [{ x: 10, y: 10 }],
        color: '#fff',
        width: 2,
        opacity: 1,
      } as WhiteboardStrokeElement,
    });
    expect(overLimitInsert).toEqual({
      ok: false,
      error: 'Trang bảng trắng đã đạt giới hạn 500 phần tử — hãy thêm trang mới.',
    });

    // Updating an existing element on a full page still succeeds
    const updateOnFullPage = applyWhiteboardElementUpsert(state, MEMBER_LAN, {
      element: {
        ...movedSticky,
        x: 700,
      },
    });
    expect(updateOnFullPage.ok).toBe(true);
  });

  it('enforces open vs locked board permissions while allowing attendees to upvote stickies even when locked', () => {
    let state = createDefaultRoomWhiteboard(1000);
    expect(canEditWhiteboard(state, 'member')).toEqual({ ok: true });

    // Lan adds a question sticky while board is open
    const addRes = applyWhiteboardElementUpsert(
      state,
      MEMBER_LAN,
      {
        element: {
          ...DRAFT_META,
          id: 'q-1',
          kind: 'sticky',
          category: 'question',
          x: 200,
          y: 180,
          width: 240,
          height: 160,
          text: 'Chốt ngày release bản 1.9 là khi nào?',
          votes: [],
          resolved: false,
        },
      },
      1100
    );
    expect(addRes.ok).toBe(true);
    if (!addRes.ok) return;
    state = addRes.whiteboard;

    // Member cannot lock the board
    const memberLockAttempt = applyWhiteboardSetConfig(state, MEMBER_LAN, { locked: true }, 1150);
    expect(memberLockAttempt).toEqual({
      ok: false,
      error: WHITEBOARD_LOCK_CONFIG_PERMISSION_ERROR,
    });

    // Host locks the board and sets presenterName & background
    const hostLock = applyWhiteboardSetConfig(
      state,
      HOST_CALLER,
      {
        locked: true,
        background: 'light-grid',
        presenterName: 'Minh Chủ Phòng',
      },
      1200
    );
    expect(hostLock.ok).toBe(true);
    if (!hostLock.ok) return;
    state = hostLock.whiteboard;
    expect(state.locked).toBe(true);
    expect(state.background).toBe('light-grid');
    expect(state.presenterName).toBe('Minh Chủ Phòng');
    expect(canEditWhiteboard(state, 'member')).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });
    expect(canEditWhiteboard(state, 'dj')).toEqual({ ok: true });
    expect(canEditWhiteboard(state, 'host')).toEqual({ ok: true });

    // Member drawing, page add, clear-page, background change are blocked while locked
    expect(
      applyWhiteboardElementUpsert(state, MEMBER_PHUONG, {
        element: {
          id: 'blocked-stroke',
          kind: 'stroke',
          mode: 'pen',
          points: [{ x: 1, y: 1 }],
          color: '#000',
          width: 2,
          opacity: 1,
        } as WhiteboardStrokeElement,
      })
    ).toEqual({ ok: false, error: LOCKED_WHITEBOARD_PERMISSION_ERROR });

    expect(applyWhiteboardPageAdd(state, MEMBER_PHUONG)).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });
    expect(applyWhiteboardClearPage(state, MEMBER_PHUONG)).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });
    expect(applyWhiteboardSetConfig(state, MEMBER_PHUONG, { background: 'plain-dark' })).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });

    // HOWEVER: Members CAN still upvote/toggle votes on sticky cards while locked!
    const phuongVote = applyWhiteboardStickyVote(state, MEMBER_PHUONG, { elementId: 'q-1' }, 1300);
    expect(phuongVote.ok).toBe(true);
    if (!phuongVote.ok) return;
    state = phuongVote.whiteboard;
    expect(phuongVote.element.votes).toEqual(['u-phuong']);

    const lanVote = applyWhiteboardStickyVote(state, MEMBER_LAN, { elementId: 'q-1' }, 1320);
    expect(lanVote.ok).toBe(true);
    if (!lanVote.ok) return;
    state = lanVote.whiteboard;
    expect(lanVote.element.votes).toEqual(['u-phuong', 'u-lan']);

    // Toggle off Phương's vote
    const phuongUnvote = applyWhiteboardStickyVote(state, MEMBER_PHUONG, { elementId: 'q-1' }, 1350);
    expect(phuongUnvote.ok).toBe(true);
    if (!phuongUnvote.ok) return;
    state = phuongUnvote.whiteboard;
    expect(phuongUnvote.element.votes).toEqual(['u-lan']);

    // Non-author member cannot resolve Q&A while locked, but DJ/Host or original author CAN
    const nonAuthorResolveLocked = applyWhiteboardStickyResolve(
      state,
      MEMBER_PHUONG,
      { elementId: 'q-1', resolved: true, answer: 'Thứ 6 tuần này' },
      1400
    );
    expect(nonAuthorResolveLocked).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });

    const djResolveLocked = applyWhiteboardStickyResolve(
      state,
      DJ_CALLER,
      { elementId: 'q-1', resolved: true, answer: 'Chốt tối thứ 6 lúc 20:00' },
      1450
    );
    expect(djResolveLocked.ok).toBe(true);
    if (!djResolveLocked.ok) return;
    state = djResolveLocked.whiteboard;
    expect(djResolveLocked.element.resolved).toBe(true);
    expect(djResolveLocked.element.answer).toBe('Chốt tối thứ 6 lúc 20:00');
    expect(djResolveLocked.element.answeredBy).toBe('Hùng DJ');

    // Original author Lan can also update resolution on her own card while locked
    const authorFollowUp = applyWhiteboardStickyResolve(
      state,
      MEMBER_LAN,
      { elementId: 'q-1', resolved: true, answer: 'Chốt tối thứ 6 lúc 20:00 (đã xác nhận)' },
      1500
    );
    expect(authorFollowUp.ok).toBe(true);

    // DJ unlocks board and updates background in one call
    const djUnlock = applyWhiteboardSetConfig(
      state,
      DJ_CALLER,
      { locked: false, background: 'plain-dark', presenterName: null },
      1600
    );
    expect(djUnlock.ok).toBe(true);
    if (!djUnlock.ok) return;
    expect(djUnlock.whiteboard.locked).toBe(false);
    expect(djUnlock.whiteboard.background).toBe('plain-dark');
    expect(djUnlock.whiteboard.presenterName).toBeNull();
    expect(djUnlock.shareTransition).toBeNull();

    // Room-wide share (isShared): any participant in an open meeting can share the board to everyone!
    const lanShareStart = applyWhiteboardSetConfig(
      djUnlock.whiteboard,
      MEMBER_LAN,
      { isShared: true },
      1700
    );
    expect(lanShareStart.ok).toBe(true);
    if (!lanShareStart.ok) return;
    expect(lanShareStart.shareTransition).toBe('started');
    expect(lanShareStart.whiteboard.isShared).toBe(true);
    expect(lanShareStart.whiteboard.sharedBy).toBe('Lan');
    expect(lanShareStart.whiteboard.sharedByUserId).toBe('u-lan');
    expect(lanShareStart.whiteboard.sharedAt).toBe(1700);
    expect(lanShareStart.whiteboard.presenterName).toBe('Lan');
    expect(
      formatWhiteboardShareSystemMessage(
        lanShareStart.shareTransition!,
        MEMBER_LAN.nickname,
        lanShareStart.whiteboard.locked
      )
    ).toBe(
      '🎨 Lan đang chia sẻ Bảng trắng tương tác — mọi người đều thấy và có thể cùng tham gia vẽ, trao đổi ngay trên bảng!'
    );

    // As the active sharer, Member Lan CAN toggle locked: true and continue drawing while locked!
    const lanLockOwnShare = applyWhiteboardSetConfig(
      lanShareStart.whiteboard,
      MEMBER_LAN,
      { locked: true },
      1750
    );
    expect(lanLockOwnShare.ok).toBe(true);
    if (!lanLockOwnShare.ok) return;
    expect(lanLockOwnShare.whiteboard.locked).toBe(true);
    expect(lanLockOwnShare.shareTransition).toBeNull();
    expect(canEditWhiteboard(lanLockOwnShare.whiteboard, 'member', 'u-lan')).toEqual({ ok: true });
    expect(canEditWhiteboard(lanLockOwnShare.whiteboard, 'member', 'u-phuong')).toEqual({
      ok: false,
      error: LOCKED_WHITEBOARD_PERMISSION_ERROR,
    });

    // Non-sharer member (Phương) CANNOT stop Lan's active share
    const phuongStopFail = applyWhiteboardSetConfig(
      lanLockOwnShare.whiteboard,
      MEMBER_PHUONG,
      { isShared: false },
      1780
    );
    expect(phuongStopFail).toEqual({
      ok: false,
      error: WHITEBOARD_STOP_SHARE_PERMISSION_ERROR,
    });

    // Active sharer Lan can draw while board is locked, then stop sharing & unlock cleanly
    const lanDrawWhileSharingLocked = applyWhiteboardElementUpsert(
      lanLockOwnShare.whiteboard,
      MEMBER_LAN,
      {
        element: {
          id: 'lan-sharer-stroke',
          kind: 'stroke',
          mode: 'pen',
          points: [{ x: 88, y: 99, p: 0.7 }],
          color: '#38bdf8',
          width: 3,
          opacity: 1,
        } as WhiteboardStrokeElement,
      },
      1800
    );
    expect(lanDrawWhileSharingLocked.ok).toBe(true);
    if (!lanDrawWhileSharingLocked.ok) return;

    const lanStopShare = applyWhiteboardSetConfig(
      lanDrawWhileSharingLocked.whiteboard,
      MEMBER_LAN,
      { isShared: false, locked: false },
      1850
    );
    expect(lanStopShare.ok).toBe(true);
    if (!lanStopShare.ok) return;
    expect(lanStopShare.shareTransition).toBe('stopped');
    expect(lanStopShare.whiteboard.isShared).toBe(false);
    expect(lanStopShare.whiteboard.sharedBy).toBeNull();
    expect(lanStopShare.whiteboard.sharedByUserId).toBeNull();
    expect(lanStopShare.whiteboard.sharedAt).toBeNull();
    expect(lanStopShare.whiteboard.presenterName).toBeNull();
    expect(lanStopShare.whiteboard.locked).toBe(false);
    expect(
      formatWhiteboardShareSystemMessage(
        lanStopShare.shareTransition!,
        MEMBER_LAN.nickname,
        lanStopShare.whiteboard.locked
      )
    ).toBe('📋 Lan đã kết thúc phiên chia sẻ Bảng trắng.');
  });

  it('supports per-user undo without removing teammates elements and manages multi-page lifecycle up to 10 pages', () => {
    let state = createDefaultRoomWhiteboard(1000);

    // Interleaved strokes: Lan #1 -> Hùng #1 -> Lan #2 -> Minh #1
    const seq: Array<{ caller: WhiteboardCaller; id: string; t: number }> = [
      { caller: MEMBER_LAN, id: 'lan-1', t: 1010 },
      { caller: DJ_CALLER, id: 'hung-1', t: 1020 },
      { caller: MEMBER_LAN, id: 'lan-2', t: 1030 },
      { caller: HOST_CALLER, id: 'minh-1', t: 1040 },
    ];
    for (const item of seq) {
      const r = applyWhiteboardElementUpsert(
        state,
        item.caller,
        {
          element: {
            id: item.id,
            kind: 'stroke',
            mode: 'pen',
            points: [{ x: 10, y: 10 }],
            color: '#fff',
            width: 2,
            opacity: 1,
          } as WhiteboardStrokeElement,
        },
        item.t
      );
      expect(r.ok).toBe(true);
      if (r.ok) state = r.whiteboard;
    }

    // Lan undoes -> removes 'lan-2' while keeping 'minh-1' and 'hung-1' untouched!
    const undo1 = applyWhiteboardUndo(state, MEMBER_LAN, undefined, 1100);
    expect(undo1.ok).toBe(true);
    if (!undo1.ok) return;
    state = undo1.whiteboard;
    expect(undo1.removedElementId).toBe('lan-2');
    expect(state.pages[0].elements.map((e) => e.id)).toEqual(['lan-1', 'hung-1', 'minh-1']);

    // Lan undoes again -> removes 'lan-1'
    const undo2 = applyWhiteboardUndo(state, MEMBER_LAN, undefined, 1120);
    expect(undo2.ok).toBe(true);
    if (!undo2.ok) return;
    state = undo2.whiteboard;
    expect(undo2.removedElementId).toBe('lan-1');
    expect(state.pages[0].elements.map((e) => e.id)).toEqual(['hung-1', 'minh-1']);

    // Third undo by Lan returns clear Vietnamese error without touching teammates' strokes
    const undo3 = applyWhiteboardUndo(state, MEMBER_LAN, undefined, 1140);
    expect(undo3).toEqual({
      ok: false,
      error: 'Không còn nét vẽ hoặc thẻ nào của bạn trên trang này để hoàn tác.',
    });
    expect(state.pages[0].elements.map((e) => e.id)).toEqual(['hung-1', 'minh-1']);

    // Cannot delete the last remaining page
    expect(applyWhiteboardPageDelete(state, HOST_CALLER, { pageId: 'page-1' })).toEqual({
      ok: false,
      error: 'Bảng trắng phải có ít nhất 1 trang.',
    });

    // Add pages up to MAX_WHITEBOARD_PAGES (10)
    for (let p = 2; p <= MAX_WHITEBOARD_PAGES; p += 1) {
      const addPageRes = applyWhiteboardPageAdd(
        state,
        HOST_CALLER,
        p === 2 ? { title: 'Sơ đồ Luồng Nhạc' } : undefined,
        1200 + p
      );
      expect(addPageRes.ok).toBe(true);
      if (addPageRes.ok) {
        state = addPageRes.whiteboard;
        expect(state.activePageId).toBe(addPageRes.page.id);
      }
    }
    expect(state.pages).toHaveLength(MAX_WHITEBOARD_PAGES);
    expect(state.pages[1].title).toBe('Sơ đồ Luồng Nhạc');
    expect(state.pages[2].title).toBe('Trang 3');

    // 11th page is rejected
    const page11 = applyWhiteboardPageAdd(state, HOST_CALLER, { title: 'Quá giới hạn' });
    expect(page11.ok).toBe(false);

    // Select page-2, draw on it, then delete active page-2 -> activePageId shifts to adjacent page without ID collision on re-add
    const sel2 = applyWhiteboardPageSelect(state, MEMBER_LAN, { pageId: 'page-2' }, 1300);
    expect(sel2.ok).toBe(true);
    if (!sel2.ok) return;
    state = sel2.whiteboard;
    expect(state.activePageId).toBe('page-2');

    const del2 = applyWhiteboardPageDelete(state, HOST_CALLER, { pageId: 'page-2' }, 1350);
    expect(del2.ok).toBe(true);
    if (!del2.ok) return;
    state = del2.whiteboard;
    expect(state.pages).toHaveLength(9);
    expect(state.activePageId).toBe('page-3');

    const reAdd = applyWhiteboardPageAdd(state, HOST_CALLER, undefined, 1360);
    expect(reAdd.ok).toBe(true);
    if (!reAdd.ok) return;
    state = reAdd.whiteboard;
    const uniqueIds = new Set(state.pages.map((p) => p.id));
    expect(uniqueIds.size).toBe(10);

    // Clear page-1 clears only page-1
    const clear1 = applyWhiteboardClearPage(state, HOST_CALLER, { pageId: 'page-1' }, 1400);
    expect(clear1.ok).toBe(true);
    if (!clear1.ok) return;
    expect(clear1.whiteboard.pages[0].elements).toHaveLength(0);
  });

  it('sanitizes live ephemeral cursor payloads and formats multi-page sticky cards for meeting notes', () => {
    const validCursor = sanitizeWhiteboardCursor(
      { socketId: 'sock-1', userId: 'u-lan', nickname: 'Lan' },
      {
        pageId: 'page-1',
        x: 4999.4,
        y: -950.2,
        tool: 'laser',
        isDrawing: true,
        pointerType: 'pen',
        color: '#ef4444',
      },
      5000
    );
    expect(validCursor).toEqual({
      socketId: 'sock-1',
      userId: 'u-lan',
      nickname: 'Lan',
      pageId: 'page-1',
      x: WHITEBOARD_COORD_MAX,
      y: WHITEBOARD_COORD_MIN,
      tool: 'laser',
      isDrawing: true,
      pointerType: 'pen',
      color: '#ef4444',
      updatedAt: 5000,
    });

    expect(
      sanitizeWhiteboardCursor(
        { socketId: 'sock-1', userId: 'u-lan', nickname: 'Lan' },
        { pageId: '', x: 10, y: 20 }
      )
    ).toBeNull();
    expect(
      sanitizeWhiteboardCursor(
        { socketId: 'sock-1', userId: 'u-lan', nickname: 'Lan' },
        { pageId: 'page-1', x: Number.NaN, y: 20 }
      )
    ).toBeNull();
    expect(
      sanitizeWhiteboardCursor(
        { socketId: 'sock-1', userId: 'u-lan', nickname: 'Lan' },
        { pageId: 'page-1', x: 10, y: 20, tool: 'invalid' }
      )
    ).toBeNull();

    // Formatting sticky cards across multiple pages for Meeting Notes
    let board = createDefaultRoomWhiteboard(1000);
    expect(formatWhiteboardIdeasForMeetingNotes(board)).toBe('');

    const opinionRes = applyWhiteboardElementUpsert(
      board,
      MEMBER_PHUONG,
      {
        element: {
          ...DRAFT_META,
          id: 'st-opinion',
          kind: 'sticky',
          category: 'opinion',
          x: 100,
          y: 100,
          width: 240,
          height: 160,
          text: 'Giao diện lưới tối dễ nhìn khi họp đêm',
          votes: [],
          resolved: false,
        },
      },
      1100
    );
    if (opinionRes.ok) board = opinionRes.whiteboard;

    const unresolvedQRes = applyWhiteboardElementUpsert(
      board,
      MEMBER_LAN,
      {
        element: {
          ...DRAFT_META,
          id: 'st-q-open',
          kind: 'sticky',
          category: 'question',
          x: 380,
          y: 100,
          width: 240,
          height: 160,
          text: 'Cần giới hạn tối đa bao nhiêu trang?',
          votes: [],
          resolved: false,
        },
      },
      1200
    );
    if (unresolvedQRes.ok) board = unresolvedQRes.whiteboard;

    const addPage2 = applyWhiteboardPageAdd(board, HOST_CALLER, { title: 'Brainstorm' }, 1250);
    if (addPage2.ok) board = addPage2.whiteboard;

    const ideaRes = applyWhiteboardElementUpsert(
      board,
      HOST_CALLER,
      {
        pageId: 'page-2',
        element: {
          ...DRAFT_META,
          id: 'st-idea-top',
          kind: 'sticky',
          category: 'idea',
          x: 150,
          y: 150,
          width: 240,
          height: 160,
          text: 'Đồng bộ bảng trắng qua WebRTC P2P không tốn phí server',
          votes: [],
          resolved: false,
        },
      },
      1300
    );
    if (ideaRes.ok) board = ideaRes.whiteboard;

    const resolvedQRes = applyWhiteboardElementUpsert(
      board,
      DJ_CALLER,
      {
        pageId: 'page-2',
        element: {
          ...DRAFT_META,
          id: 'st-q-done',
          kind: 'sticky',
          category: 'question',
          x: 420,
          y: 150,
          width: 240,
          height: 160,
          text: 'Thành viên có bình chọn được khi bảng khoá không?',
          votes: [],
          resolved: false,
        },
      },
      1350
    );
    if (resolvedQRes.ok) board = resolvedQRes.whiteboard;

    // Add 3 votes to st-idea-top, 2 votes to st-q-done, 0 votes to opinion & open question
    for (const voter of [HOST_CALLER, DJ_CALLER, MEMBER_LAN]) {
      const v = applyWhiteboardStickyVote(board, voter, {
        pageId: 'page-2',
        elementId: 'st-idea-top',
      });
      if (v.ok) board = v.whiteboard;
    }
    for (const voter of [MEMBER_LAN, MEMBER_PHUONG]) {
      const v = applyWhiteboardStickyVote(board, voter, {
        pageId: 'page-2',
        elementId: 'st-q-done',
      });
      if (v.ok) board = v.whiteboard;
    }

    const ansRes = applyWhiteboardStickyResolve(
      board,
      HOST_CALLER,
      {
        pageId: 'page-2',
        elementId: 'st-q-done',
        resolved: true,
        answer: 'Có, mọi thành viên luôn được thả +1 bình chọn.',
      },
      1400
    );
    if (ansRes.ok) board = ansRes.whiteboard;

    const summary = formatWhiteboardIdeasForMeetingNotes(board);
    expect(summary.length).toBeGreaterThan(0);
    expect(summary.length).toBeLessThanOrEqual(MAX_MEETING_ENTRY_CHARS);

    const lines = summary.split('\n');
    expect(lines).toHaveLength(4);
    // Sorted by votes desc (+3, +2, then +0 ordered by createdAt asc: opinion 1100 before open question 1200)
    expect(lines[0]).toContain('[Ý tưởng]');
    expect(lines[0]).toContain('(+3)');
    expect(lines[0]).toContain('Minh Chủ Phòng');
    expect(lines[0]).toContain('Đồng bộ bảng trắng qua WebRTC P2P');

    expect(lines[1]).toContain('[Thắc mắc - Đã giải đáp]');
    expect(lines[1]).toContain('(+2)');
    expect(lines[1]).toContain('Giải đáp (Minh Chủ Phòng): Có, mọi thành viên luôn được thả +1 bình chọn.');

    expect(lines[2]).toContain('[Ý kiến]');
    expect(lines[2]).toContain('(+0)');
    expect(lines[2]).toContain('Phương');

    expect(lines[3]).toContain('[Thắc mắc - Chờ giải đáp]');
    expect(lines[3]).toContain('(+0)');
    expect(lines[3]).toContain('Lan');

    // Directly compatible with meeting:entry-add (source: 'manual')
    const notesRes = applyMeetingEntryAdd(
      createDefaultRoomMeetingNotes('Họp Thiết Kế'),
      { userId: HOST_CALLER.userId, nickname: HOST_CALLER.nickname },
      { text: summary, source: 'manual' },
      2000
    );
    expect(notesRes.ok).toBe(true);
    if (notesRes.ok) {
      expect(notesRes.entry.text).toContain('[Ý tưởng] (+3)');
      expect(notesRes.entry.text).toContain('[Thắc mắc - Đã giải đáp] (+2)');
    }
  });
});
