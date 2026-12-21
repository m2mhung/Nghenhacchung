import { useState, useRef } from 'react';
import type {
  WhiteboardStickyElement as Sticky,
  WhiteboardPoint as Point,
  WhiteboardStickyCategory as Category,
} from '../../../shared/types.js';
import { useRoom } from '../../context/RoomContext.js';
import { t } from '../../i18n/index.js';
import { categories, paper, home } from './whiteboardCanvasRenderer.js';
import { base } from './Board.js';
export type Editor = Point & { category?: Category; original?: Sticky };
export function Composer({
  editor: e,
  v,
  pageId,
  color,
  close,
}: {
  editor: Editor;
  v: typeof home;
  pageId: string;
  color: string;
  close: () => void;
}) {
  const r = useRoom(),
    [text, setText] = useState(e.original?.text || ''),
    [category, setCategory] = useState(e.category);
  const id = category ? 'whiteboard-sticky-' : 'whiteboard-text-';
  function save() {
    if (!text.trim()) return;
    const position = { x: e.x, y: e.y, text: text.trim() };
    void r.upsertWhiteboardElement?.({
      pageId,
      element: category
        ? {
            ...base(r),
            kind: 'sticky',
            width: 264,
            height: 240,
            votes: [],
            resolved: false,
            ...e.original,
            ...position,
            category,
          }
        : { ...base(r), kind: 'text', fontSize: 24, color, ...position },
    });
    close();
  }
  return (
    <form
      className="wb-editor"
      style={{
        left: 'clamp(4px,' + (e.x * v.zoom + v.x) + 'px,100% - 296px)',
        top: 'clamp(4px,' + (e.y * v.zoom + v.y) + 'px,100% - 224px)',
      }}
      data-testid={id + 'composer'}
      onSubmit={(ev) => {
        ev.preventDefault();
        save();
      }}
    >
      {category && (
        <select
          aria-label={t('Loại thẻ')}
          value={category}
          onChange={(ev) => setCategory(ev.target.value as Category)}
        >
          {Object.entries(categories).map(([k, l]) => (
            <option key={k} value={k}>
              {t(l)}
            </option>
          ))}
        </select>
      )}
      <textarea
        autoFocus
        aria-label={t(category ? 'Thẻ' : 'Chữ viết')}
        rows={3}
        maxLength={category ? 500 : 300}
        data-testid={id + 'input'}
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onKeyDown={(ev) => {
          if (!category && ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) {
            ev.preventDefault();
            save();
          }
        }}
      />
      <button data-testid={id + 'submit'} disabled={!text.trim()}>
        {t('Lưu')}
      </button>
      <button type="button" onClick={close}>
        {t('Huỷ')}
      </button>
    </form>
  );
}
export function Card({
  card: c,
  pageId,
  v,
  editable,
  manage,
  edit,
}: {
  card: Sticky;
  pageId: string;
  v: typeof home;
  editable: boolean;
  manage: boolean;
  edit: (e: Editor) => void;
}) {
  const r = useRoom(),
    [answer, setAnswer] = useState(''),
    [offset, setOffset] = useState({ x: 0, y: 0 }),
    start = useRef<Point | null>(null);
  const own = editable && (manage || c.authorId === r.userId),
    payload = { pageId, elementId: c.id };
  return (
    <article
      className="wb-card"
      data-testid={'whiteboard-sticky-card-' + c.id}
      style={{
        background: paper[c.category],
        left: c.x * v.zoom + v.x + offset.x,
        top: c.y * v.zoom + v.y + offset.y,
        width: c.width,
        transform: 'scale(' + v.zoom + ')',
        zIndex: start.current ? 3 : 1,
      }}
    >
      <div data-testid="whiteboard-sticky-card">
        <strong
          style={{ touchAction: 'none', cursor: own ? 'grab' : 'default' }}
          onPointerDown={(e) => {
            if (own) {
              start.current = { x: e.clientX, y: e.clientY };
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }
          }}
          onPointerMove={(e) => {
            if (start.current)
              setOffset({ x: e.clientX - start.current.x, y: e.clientY - start.current.y });
          }}
          onPointerCancel={() => {
            start.current = null;
            setOffset({ x: 0, y: 0 });
          }}
          onPointerUp={(e) => {
            if (!start.current) return;
            const dx = e.clientX - start.current.x,
              dy = e.clientY - start.current.y;
            if (own && (dx || dy))
              void r.upsertWhiteboardElement?.({
                pageId,
                element: { ...c, x: c.x + dx / v.zoom, y: c.y + dy / v.zoom },
              });
            start.current = null;
            setOffset({ x: 0, y: 0 });
          }}
        >
          {t(categories[c.category])} {own && '⠿'}
        </strong>
        <small>
          {t('Bởi')}: {c.authorName}
        </small>
        <div className="wb-copy">{c.text}</div>
        {c.answer && (
          <div className="wb-copy">
            {t('Giải đáp')} ({c.answeredBy}): {c.answer}
          </div>
        )}
        <button
          data-testid="whiteboard-sticky-vote-btn"
          aria-pressed={c.votes.includes(r.userId)}
          onClick={() => r.voteWhiteboardSticky?.(payload)}
        >
          👍 {c.votes.length}
        </button>
        <button
          data-testid="whiteboard-sticky-resolve-btn"
          disabled={!editable}
          onClick={() => r.resolveWhiteboardSticky?.({ ...payload, resolved: !c.resolved })}
        >
          {t(c.resolved ? '✅ Đã giải đáp' : '❓ Chờ giải đáp')}
        </button>
        {editable && (
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              if (answer.trim()) {
                void r.resolveWhiteboardSticky?.({
                  ...payload,
                  resolved: true,
                  answer: answer.trim(),
                });
                setAnswer('');
              }
            }}
          >
            <input
              placeholder={t('Trả lời / Giải đáp')}
              maxLength={400}
              data-testid="whiteboard-sticky-answer-input"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <button data-testid="whiteboard-sticky-answer-save">{t('Lưu')}</button>
          </form>
        )}
        {own && (
          <>
            <button onClick={() => edit({ ...c, original: c })}>{t('Sửa')}</button>
            <button onClick={() => r.deleteWhiteboardElement?.(payload)}>{t('Xoá')}</button>
          </>
        )}
      </div>
    </article>
  );
}
