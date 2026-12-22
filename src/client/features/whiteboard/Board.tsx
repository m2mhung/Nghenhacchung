import { useEffect, useRef, useState, useLayoutEffect, type PointerEvent } from 'react';
import { useRoom } from '../../context/RoomContext.js';
import { simplifyStrokePoints, whiteboardDigest } from '../../../shared/whiteboardEngine.js';
import type {
  WhiteboardElement as Element,
  WhiteboardPage,
  WhiteboardPoint as Point,
  WhiteboardCursorBroadcastPayload as Cursor,
  WhiteboardBackground,
} from '../../../shared/types.js';
import { home, clamp, hitTestCanvasElement, renderBoard } from './whiteboardCanvasRenderer.js';
import { t } from '../../i18n/index.js';
export const tools = {
  pen: 'Bút',
  highlighter: 'Bút đánh dấu',
  line: 'Đường thẳng',
  arrow: 'Mũi tên',
  rect: 'Hình chữ nhật',
  ellipse: 'Hình elip',
  text: 'Chữ viết',
  sticky: 'Thẻ',
  eraser: 'Tẩy',
  pan: 'Kéo bảng',
  laser: 'Con trỏ laser',
};
export type Tool = keyof typeof tools;
export function base(r: ReturnType<typeof useRoom>) {
  return {
    id: 'wb-' + Date.now() + '-' + Math.random().toString(36).slice(2),
    authorId: r.userId,
    authorName: r.nickname,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
type Event = PointerEvent<HTMLCanvasElement>;
type Draft = {
  id: number;
  type: string;
  tool: Tool;
  start: Point;
  element?: Element;
  started: number;
  sent?: number;
  streaming?: boolean;
};
type Remote = Cursor & { trail: Point[]; seen: number };
export function Board({
  page,
  background,
  v,
  setView,
  tool,
  color,
  width,
  penOnly,
  editable,
  compose,
}: {
  page: WhiteboardPage;
  background: WhiteboardBackground;
  v: typeof home;
  setView: (v: typeof home) => void;
  tool: Tool;
  color: string;
  width: number;
  penOnly: boolean;
  editable: boolean;
  compose: (p: Point) => void;
}) {
  const r = useRoom(),
    canvas = useRef<HTMLCanvasElement>(null),
    draft = useRef<Draft | null>(null),
    touch = useRef(new Map<number, Point>()).current;
  const pen = useRef(-Infinity),
    cursor = useRef(-Infinity),
    space = useRef(false),
    [input, setInput] = useState(''),
    [remotes, setRemotes] = useState<Remote[]>([]);
  const pageId = page.id;
  function draw() {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1,
      w = Math.round(el.clientWidth * dpr),
      h = Math.round(el.clientHeight * dpr);
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
    }
    const preview = editable && draft.current?.element;
    renderBoard(
      el,
      preview ? [...page.elements.filter((e) => e.id !== preview.id), preview] : page.elements,
      background,
      v,
      dpr,
    );
  }
  useLayoutEffect(() => {
    draw();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(draw);
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, [page, background, v, editable]);
  useEffect(() => {
    const surface = canvas.current!;
    function preventBrowserZoom(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    }
    surface.addEventListener('wheel', preventBrowserZoom, { passive: false });
    function keys(e: KeyboardEvent) {
      if (e.code === 'Space') space.current = e.type === 'keydown';
    }
    function receive(c: Cursor) {
      if (c.digestOnly || c.pageId !== pageId || c.userId === r.userId) return;
      setRemotes((old) => {
        const prev = old.find((a) => a.socketId === c.socketId);
        return [
          ...old.filter((a) => a !== prev),
          {
            ...c,
            seen: Date.now(),
            trail:
              prev && Date.now() - prev.seen < 350
                ? [...prev.trail.slice(-5), { x: prev.x, y: prev.y }]
                : [],
          },
        ];
      });
    }
    r.socket?.on('whiteboard:cursor', receive);
    const timer = setInterval(
      () =>
        setRemotes((a) =>
          a.some((p) => Date.now() - p.seen >= 6000)
            ? a.filter((p) => Date.now() - p.seen < 6000)
            : a,
        ),
      250,
    );
    window.addEventListener('keydown', keys);
    window.addEventListener('keyup', keys);
    return () => {
      surface.removeEventListener('wheel', preventBrowserZoom);
      clearInterval(timer);
      r.socket?.off('whiteboard:cursor', receive);
      window.removeEventListener('keydown', keys);
      window.removeEventListener('keyup', keys);
    };
  }, [r.socket, pageId, r.userId]);
  function point(e: {
    clientX: number;
    clientY: number;
    pressure?: number;
    pointerType?: string;
  }): Point {
    const b = canvas.current!.getBoundingClientRect();
    return {
      x: (e.clientX - b.left - v.x) / v.zoom,
      y: (e.clientY - b.top - v.y) / v.zoom,
      ...(e.pointerType === 'pen' && e.pressure ? { p: Math.min(1, e.pressure) } : {}),
    };
  }
  function erase(p: Point) {
    const hit = hitTestCanvasElement(page.elements, p.x, p.y, 7 / v.zoom);
    if (hit) void r.deleteWhiteboardElement?.({ pageId, elementId: hit.id });
  }
  function cancel() {
    const d = draft.current;
    if (d?.sent && d.element) void r.deleteWhiteboardElement?.({ pageId, elementId: d.element.id });
    draft.current = null;
    draw();
  }
  function down(e: Event) {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const type = e.pointerType || 'mouse',
      id = e.pointerId,
      start = { x: e.clientX, y: e.clientY };
    if (type === 'pen') {
      pen.current = Date.now();
      if (draft.current?.type === 'touch') cancel();
      touch.clear();
    }
    if (type === 'touch') {
      if (draft.current?.type === 'pen') return;
      touch.set(id, start);
      if (touch.size > 1) {
        if (draft.current?.type === 'touch') cancel();
        return;
      }
    }
    if (draft.current) return;
    const p = point(e),
      mode =
        space.current || (type === 'touch' && (penOnly || Date.now() - pen.current < 1200))
          ? 'pan'
          : type === 'pen' && e.button === 5
            ? 'eraser'
            : tool;
    setInput(type === 'pen' ? 'Bút cảm ứng' : type === 'touch' ? 'Cảm ứng' : 'Chuột');
    if (!editable && mode !== 'pan' && mode !== 'laser') return;
    const d: Draft = { id, type, start, tool: mode, started: Date.now() };
    draft.current = d;
    if (mode === 'text' || mode === 'sticky') {
      compose(p);
      draft.current = null;
    } else if (mode === 'eraser') erase(p);
    else if (mode === 'pen' || mode === 'highlighter')
      d.element = {
        ...base(r),
        kind: 'stroke',
        mode,
        points: [p],
        width: mode === 'pen' ? width : width * 3,
        color,
        opacity: mode === 'pen' ? 1 : 0.36,
      };
    else if (mode !== 'pan' && mode !== 'laser')
      d.element = {
        ...base(r),
        kind: 'shape',
        shape: mode,
        x1: p.x,
        y1: p.y,
        x2: p.x,
        y2: p.y,
        color,
        width,
      };
    draw();
  }
  async function send(d: Draft, final: boolean) {
    const el = d.element;
    const upsert = r.upsertWhiteboardElement;
    if (!el || !editable || !upsert || (!final && d.streaming)) return;
    d.sent = Date.now();
    const payload = {
      pageId, stream: !final,
      element: el.kind === 'stroke' ? { ...el, points: simplifyStrokePoints(el.points) } : { ...el },
    };
    if (!final) {
      d.streaming = true;
      try { await upsert(payload); } catch { /* final commit is independent */ }
      finally { d.streaming = false; }
      return;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const ack = await Promise.race([
          upsert({ ...payload }),
          new Promise<{ ok: false }>(resolve => {
            timer = setTimeout(() => resolve({ ok: false }), 2000);
          }),
        ]);
        if (ack?.ok) return;
      } catch { /* retry once */ }
      finally { clearTimeout(timer); }
    }
  }
  function move(e: Event, final = false) {
    const now = Date.now(),
      d = draft.current,
      p = point(e);
    if (e.pointerType === 'pen') pen.current = now;
    if (e.pointerType === 'touch' && !touch.has(e.pointerId)) return;
    if (touch.has(e.pointerId)) {
      const a = touch.get(e.pointerId)!,
        b = { x: e.clientX, y: e.clientY };
      touch.set(e.pointerId, b);
      if (touch.size >= 2) {
        const other = [...touch].find(([id]) => id !== e.pointerId)![1],
          rect = e.currentTarget.getBoundingClientRect();
        const dist = (pt: Point) => Math.hypot(pt.x - other.x, pt.y - other.y);
        const zoom = clamp((v.zoom * dist(b)) / (dist(a) || 1)),
          k = zoom / v.zoom;
        // Keep the board point under the old midpoint beneath the new midpoint.
        const x = (other.x + a.x) / 2 - rect.left,
          y = (other.y + a.y) / 2 - rect.top;
        setView({
          zoom,
          x: x + (b.x - a.x) / 2 + (v.x - x) * k,
          y: y + (b.y - a.y) / 2 + (v.y - y) * k,
        });
        return;
      }
    }
    if (now - cursor.current >= 60) {
      cursor.current = now;
      r.sendWhiteboardCursor?.({
        ...(r.room?.whiteboard && whiteboardDigest(r.room.whiteboard)),
        pageId,
        x: p.x,
        y: p.y,
        color,
        tool: tool === 'laser' ? 'laser' : d ? 'pen' : 'cursor',
        isDrawing: !!d,
      });
    }
    if (!d || d.id !== e.pointerId) return;
    if (d.tool === 'pan') {
      setView({ ...v, x: v.x + e.clientX - d.start.x, y: v.y + e.clientY - d.start.y });
      d.start = { x: e.clientX, y: e.clientY };
      return;
    }
    if (!editable) return;
    const el = d.element;
    const samples = e.nativeEvent.getCoalescedEvents?.() || [];
    for (const sample of samples.length ? [...samples, e.nativeEvent] : [e.nativeEvent]) {
      const q = point({
        clientX: sample.clientX,
        clientY: sample.clientY,
        pressure: sample.pressure,
        pointerType: d.type,
      });
      if (
        d.tool === 'eraser' &&
        (!final || sample.clientX !== d.start.x || sample.clientY !== d.start.y)
      )
        erase(q);
      if (el?.kind === 'stroke') {
        const last = el.points[el.points.length - 1];
        if (last.x !== q.x || last.y !== q.y) el.points.push(q);
      }
      if (el?.kind === 'shape') {
        el.x2 = q.x;
        el.y2 = q.y;
      }
    }
    if (el) {
      if (el.kind === 'stroke' && el.points.length > 1200)
        el.points = simplifyStrokePoints(el.points);
      draw();
      if (final || now - (d.sent ?? d.started) >= 80) void send(d, final);
    }
  }
  function end(e: Event) {
    if (draft.current?.id !== e.pointerId) {
      touch.delete(e.pointerId);
      return;
    }
    if (e.type === 'pointercancel') cancel();
    else {
      move(e, true);
      draft.current = null;
    }
    touch.delete(e.pointerId);
  }
  return (
    <>
      <canvas
        ref={canvas}
        data-testid="whiteboard-canvas"
        style={{ touchAction: 'none', cursor: tool === 'pan' ? 'grab' : 'crosshair' }}
        onPointerDown={down}
        onPointerMove={(e) => move(e)}
        onPointerUp={end}
        onPointerCancel={end}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            const p = point(e),
              zoom = clamp(v.zoom * Math.exp(-e.deltaY * 0.002));
            setView({ zoom, x: v.x + p.x * (v.zoom - zoom), y: v.y + p.y * (v.zoom - zoom) });
          }
        }}
      />
      {input && <small className="wb-input">{t(input)}</small>}
      {remotes.map((c) => (
        <div
          key={c.socketId}
          data-testid="whiteboard-remote-cursor"
          className="wb-remote"
          style={{ left: v.x + c.x * v.zoom, top: v.y + c.y * v.zoom }}
        >
          {c.tool === 'laser' &&
            [...c.trail, c].map((p, i) => (
              <i
                key={i}
                style={{
                  left: (p.x - c.x) * v.zoom,
                  top: (p.y - c.y) * v.zoom,
                  opacity: (i + 1) / (c.trail.length + 1),
                }}
              />
            ))}
          {c.nickname}
        </div>
      ))}
    </>
  );
}
