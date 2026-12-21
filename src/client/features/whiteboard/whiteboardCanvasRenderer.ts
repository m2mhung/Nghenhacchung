import type {
  WhiteboardElement as Element,
  WhiteboardPoint as Point,
  WhiteboardPage,
  WhiteboardBackground,
  WhiteboardShapeElement,
  WhiteboardStickyElement,
} from '../../../shared/types.js';
import { t } from '../../i18n/index.js';
export const categories = { idea: '💡 Ý tưởng', question: '❓ Thắc mắc', opinion: '💬 Ý kiến' };
export const paper = { idea: '#fde68a', question: '#bae6fd', opinion: '#ddd6fe' };
export const home = { x: 0, y: 0, zoom: 1 };
export const clamp = (z: number) => Math.min(3, Math.max(0.25, z));
type Context = CanvasRenderingContext2D;
function segments(e: WhiteboardShapeElement) {
  const { x1: a, y1: b, x2: x, y2: y } = e;
  if (e.shape === 'rect')
    return [
      [a, b, x, b],
      [x, b, x, y],
      [x, y, a, y],
      [a, y, a, b],
    ];
  const lines = [[a, b, x, y]];
  if (e.shape === 'arrow')
    for (const sign of [-1, 1]) {
      const angle = Math.atan2(y - b, x - a) + sign * 0.5,
        len = Math.max(14, e.width * 3);
      lines.push([x, y, x - len * Math.cos(angle), y - len * Math.sin(angle)]);
    }
  return lines;
}
export function hitTestCanvasElement(elements: Element[], x: number, y: number, tolerancePx = 6) {
  function near(a: number, b: number, c: number, d: number, w: number) {
    const u = c - a,
      v = d - b,
      k = Math.min(1, Math.max(0, ((x - a) * u + (y - b) * v) / (u * u + v * v || 1)));
    return Math.hypot(x - a - k * u, y - b - k * v) <= tolerancePx + w / 2;
  }
  return [...elements].reverse().find((e) => {
    if (e.kind === 'sticky') return false;
    if (e.kind === 'text')
      return e.text
        .split('\n')
        .some(
          (line, i) =>
            x >= e.x - tolerancePx &&
            x <= e.x + line.length * e.fontSize * 0.62 + tolerancePx &&
            Math.abs(y - e.y - (i * 1.25 + 0.5) * e.fontSize) <= e.fontSize * 0.6 + tolerancePx,
        );
    if (e.kind === 'stroke')
      return e.points.some((p, i) => {
        const q = e.points[i - 1] || p;
        return near(p.x, p.y, q.x, q.y, e.width);
      });
    if (e.shape === 'ellipse') {
      const a = Math.abs(e.x2 - e.x1) / 2,
        b = Math.abs(e.y2 - e.y1) / 2,
        dx = x - (e.x1 + e.x2) / 2,
        dy = y - (e.y1 + e.y2) / 2;
      if (a && b) {
        const theta = Math.atan2(dy / b, dx / a);
        return (
          Math.hypot(dx - a * Math.cos(theta), dy - b * Math.sin(theta)) <=
          tolerancePx + e.width / 2
        );
      }
    }
    return segments(e).some(([a, b, c, d]) => near(a, b, c, d, e.width));
  });
}
function cardLines(e: WhiteboardStickyElement) {
  return [
    t(categories[e.category]) + ' · ' + e.votes.length + ' 👍',
    e.authorName,
    e.text,
    e.answer ? e.answeredBy + ' · ' + e.answer : '',
  ].flatMap((s) => s.split('\n').flatMap((l) => l.match(/.{1,22}/gu) || ['']));
}
function paint(c: Context, e: Element) {
  c.save();
  c.textBaseline = 'top';
  if (e.kind === 'sticky') {
    const lines = cardLines(e);
    c.fillStyle = paper[e.category];
    c.fillRect(e.x, e.y, e.width, Math.max(e.height, lines.length * 21 + 24));
    c.fillStyle = '#111827';
    c.font = '16px sans-serif';
    lines.forEach((l, i) => c.fillText(l, e.x + 12, e.y + 12 + i * 21, e.width - 24));
  } else if (e.kind === 'text') {
    c.fillStyle = e.color;
    c.font = e.fontSize + 'px sans-serif';
    e.text.split('\n').forEach((l, i) => c.fillText(l, e.x, e.y + i * 1.25 * e.fontSize));
  } else {
    c.strokeStyle = e.color;
    c.lineWidth = e.width;
    c.lineCap = c.lineJoin = 'round';
    c.beginPath();
    if (e.kind === 'shape') {
      if (e.shape === 'ellipse')
        c.ellipse(
          (e.x1 + e.x2) / 2,
          (e.y1 + e.y2) / 2,
          Math.abs(e.x2 - e.x1) / 2,
          Math.abs(e.y2 - e.y1) / 2,
          0,
          0,
          Math.PI * 2,
        );
      else
        for (const [a, b, x, y] of segments(e)) {
          c.moveTo(a, b);
          c.lineTo(x, y);
        }
      c.stroke();
    } else if (e.points.length) {
      c.globalAlpha = e.mode === 'highlighter' ? 0.36 : 1;
      const ps = e.points,
        pressure = ps.some((p) => p.p !== undefined);
      let { x, y } = ps[0];
      c.moveTo(x, y);
      ps.forEach((p, i) => {
        const q = ps[i + 1] || p;
        if (pressure) {
          c.beginPath();
          c.moveTo(x, y);
          c.lineWidth = e.width * (0.45 + 0.9 * (p.p ?? 0.5));
        }
        x = (p.x + q.x) / 2;
        y = (p.y + q.y) / 2;
        c.quadraticCurveTo(p.x, p.y, x, y);
        if (pressure) c.stroke();
      });
      if (!pressure) c.stroke();
    }
  }
  c.restore();
}
export function renderBoard(
  canvas: HTMLCanvasElement,
  elements: Element[],
  background: WhiteboardBackground,
  v = home,
  dpr = window.devicePixelRatio || 1,
  exporting = false,
) {
  const c = canvas.getContext('2d');
  if (!c) return;
  const w = canvas.width / dpr,
    h = canvas.height / dpr,
    light = background.includes('light');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = light ? '#fafafa' : '#101827';
  c.fillRect(0, 0, w, h);
  if (background.includes('grid')) {
    const step = 32 * v.zoom;
    c.fillStyle = light ? '#dce1ea' : '#243045';
    for (let i = v.x % step; i < w; i += step) c.fillRect(Math.round(i), 0, 1, w + h);
    for (let i = v.y % step; i < h; i += step) c.fillRect(0, Math.round(i), w, 1);
  }
  c.translate(v.x, v.y);
  c.scale(v.zoom, v.zoom);
  for (const e of elements) if (exporting || e.kind !== 'sticky') paint(c, e);
}
export function exportWhiteboardPageToPngDataUrl(
  page: WhiteboardPage,
  background: WhiteboardBackground,
  options = { padding: 64 },
) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  function add(x: number, y: number) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  for (const e of page.elements) {
    if (e.kind === 'stroke') e.points.forEach((p) => add(p.x, p.y));
    else if (e.kind === 'shape') {
      add(e.x1, e.y1);
      add(e.x2, e.y2);
    } else {
      add(e.x, e.y);
      if (e.kind === 'sticky')
        add(e.x + e.width, e.y + Math.max(e.height, cardLines(e).length * 21 + 24));
      else {
        const lines = e.text.split('\n');
        add(
          e.x + Math.max(...lines.map((l) => l.length)) * e.fontSize,
          e.y + lines.length * 1.25 * e.fontSize,
        );
      }
    }
  }
  if (!Number.isFinite(left)) {
    add(0, 0);
    add(800, 500);
  }
  const pad = options.padding,
    w = right - left + 2 * pad,
    h = bottom - top + 2 * pad,
    z = Math.min(2, 4096 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * z);
  canvas.height = Math.ceil(h * z);
  renderBoard(
    canvas,
    page.elements,
    background,
    { x: (pad - left) * z, y: (pad - top) * z, zoom: z },
    1,
    true,
  );
  return canvas.toDataURL('image/png');
}
