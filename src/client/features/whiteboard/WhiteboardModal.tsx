import { VideoControls, VideoStageDock } from '../comms/VideoStageDock.js';
import type { WhiteboardCursorBroadcastPayload } from '../../../shared/types.js';
import { ChatBox } from '../comms/ChatBox.js';
import { ReactionOverlay } from '../comms/ReactionOverlay.js';
import { Caption, QuickVoice, useBoardChat, usePinFile, type WhiteboardCommsBridge } from './collaboration.js';
export type { WhiteboardCommsBridge } from './collaboration.js';
import { ColorPicker, colors, useRecentColors } from './ColorPicker.js';
import { Fragment, useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Pencil,
  Highlighter,
  Minus,
  MoveUpRight,
  Square,
  Circle,
  Type,
  StickyNote,
  Eraser,
  Hand,
  Pointer,
} from 'lucide-react';
import {
  whiteboardDigest,
  canEditWhiteboard,
  createDefaultRoomWhiteboard,
  formatWhiteboardIdeasForMeetingNotes,
} from '../../../shared/whiteboardEngine.js';
import { useRoom } from '../../context/RoomContext.js';
import { VaultButton } from '../file-share/TeamFilesVaultModal.js';
import { useFileSender } from '../file-share/useFileSender.js';
import { resolveEffectiveParticipantRole } from '../player/syncMath.js';
import { t } from '../../i18n/index.js';
import { Board, tools, type Tool } from './Board.js';
import { Card, Composer, type Editor } from './Cards.js';
import {
  categories,
  clamp,
  home,
  exportWhiteboardPageToPngDataUrl,
} from './whiteboardCanvasRenderer.js';
import './studio.css';
const icons = {
  pen: Pencil,
  highlighter: Highlighter,
  line: Minus,
  arrow: MoveUpRight,
  rect: Square,
  ellipse: Circle,
  text: Type,
  sticky: StickyNote,
  eraser: Eraser,
  pan: Hand,
  laser: Pointer,
};

export const OPEN_WHITEBOARD_MODAL_EVENT = 'nnc:open-whiteboard-modal';
export function WhiteboardLaunchButton({
  header = false,
  onClick,
}: {
  header?: boolean;
  onClick?: () => void;
}) {
  const { room } = useRoom(),
    b = room?.whiteboard,
    count = b?.pages.reduce((s, p) => s + p.elements.length, 0) || 0;
  return (
    <button
      className={header ? 'wb-launch wb-launch-header' : 'wb-launch'}
      aria-label={header ? t('Bảng trắng') : undefined}
      title={header ? t('Bảng trắng') : undefined}
      data-testid={header ? 'open-whiteboard-header-btn' : 'open-whiteboard-comms-btn'}
      onClick={() => {
        onClick?.();
        window.dispatchEvent(new Event(OPEN_WHITEBOARD_MODAL_EVENT));
      }}
    >
      🎨 <span className={header ? 'sm:hidden 2xl:inline' : undefined}>{t('Bảng trắng')}</span>
      {!header && count > 0 && <strong><span className="sr-only"> · </span>{count}</strong>}
      {!header &&
      b &&
      (b.presenterName || b.isShared || (count && Date.now() - b.updatedAt < 15000)) ? (
        <i />
      ) : null}
    </button>
  );
}
export function WhiteboardRoom({ comms }: Pick<Props, 'comms'>) {
  const r = useRoom(), room = r.room, b = room?.whiteboard;
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).get('board') === '1');
  const onBoardOpen = comms?.onBoardOpen;
  useEffect(() => {
    onBoardOpen?.(open);
    return () => onBoardOpen?.(false);
  }, [open, onBoardOpen]);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_WHITEBOARD_MODAL_EVENT, show);
    return () => window.removeEventListener(OPEN_WHITEBOARD_MODAL_EVENT, show);
  }, []);
  const current = useRef(r);
  current.current = r;
  useEffect(() => {
    if (!room?.roomId || !r.socket) return;
    const peers = new Map<string, WhiteboardCursorBroadcastPayload>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function differs(peer: WhiteboardCursorBroadcastPayload) {
      const board = current.current.room?.whiteboard;
      if (!board) return false;
      const local = whiteboardDigest(board);
      return (peer.wbUpdatedAt ?? 0) > local.wbUpdatedAt ||
        (peer.wbElementCount !== undefined && peer.wbElementCount !== local.wbElementCount) ||
        (peer.wbIsShared !== undefined && peer.wbIsShared !== local.wbIsShared) ||
        (peer.wbActivePageId !== undefined && peer.wbActivePageId !== local.wbActivePageId);
    }
    function receive(peer: WhiteboardCursorBroadcastPayload) {
      if (differs(peer)) peers.set(peer.socketId, peer);
      else peers.delete(peer.socketId);
      if (!peers.size) {
        clearTimeout(timer);
        timer = undefined;
      } else if (!timer) {
        timer = setTimeout(() => {
          timer = undefined;
          if ([...peers.values()].some(differs)) void current.current.requestWhiteboardSync?.();
          peers.clear();
        }, 700);
      }
    }
    r.socket.on('whiteboard:cursor', receive);
    // Announce even while stationary, so a missed share can open a closed modal.
    const heartbeat = setInterval(() => {
      const board = current.current.room?.whiteboard;
      if (board && (open || board.isShared)) current.current.sendWhiteboardCursor?.({
        pageId: board.activePageId, x: 0, y: 0, digestOnly: true, ...whiteboardDigest(board),
      });
    }, 500);
    return () => {
      r.socket?.off('whiteboard:cursor', receive);
      clearInterval(heartbeat);
      clearTimeout(timer);
    };
  }, [r.socket, room?.roomId, open]);
  useEffect(() => {
    if (b?.isShared) setOpen(true);
  }, [b?.isShared, b?.sharedAt]);
  return (
    <>
      <WhiteboardLaunchButton />
      {!open &&
        b?.isShared &&
        createPortal(
          <button
            className="wb-launch wb-live"
            data-testid="whiteboard-live-shared-banner"
            onClick={() => setOpen(true)}
          >
            🎨 {b.sharedBy} {t('đang chia sẻ Bảng trắng tương tác — Nhấn để mở & cùng trao đổi')}
          </button>,
          document.body,
        )}
      <WhiteboardModal comms={comms} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
type Props = { comms?: WhiteboardCommsBridge; open: boolean; onClose: () => void };
export function WhiteboardModal({ open, onClose, comms }: Props) {
  return open ? createPortal(<Studio comms={comms} onClose={onClose} />, document.body) : null;
}
const DEFAULT_CHAT_SIDEBAR_WIDTH = 336;
const MIN_CHAT_SIDEBAR_WIDTH = 260;
const MAX_CHAT_SIDEBAR_WIDTH_CAP = 640;
const CHAT_WIDTH_KEY = 'nnc_wb_chat_width';

function readChatWidth() {
  try {
    const saved = localStorage.getItem(CHAT_WIDTH_KEY)?.trim();
    if (saved && Number.isFinite(Number(saved))) return Math.round(Number(saved));
  } catch { /* Storage may be disabled. */ }
  return DEFAULT_CHAT_SIDEBAR_WIDTH;
}

function Studio({ onClose, comms }: Omit<Props, 'open'>) {
  const r = useRoom(),
    { room, userId } = r,
    b = room?.whiteboard ?? createDefaultRoomWhiteboard(),
    page = b.pages.find((p) => p.id === b.activePageId) ?? b.pages[0],
    pageId = page.id;
  const sender = useFileSender('whiteboard', r.shareTeamFile);
  const members = room?.participants ?? [],
    role = resolveEffectiveParticipantRole(
      room,
      members.find(
        (m) => m.userId === userId || Boolean(r.socket?.id && m.socketId === r.socket.id),
      ),
    );
  const manage = role === 'host' || role === 'dj',
    control = manage || (b.isShared && b.sharedByUserId === userId),
    editable = canEditWhiteboard(b, role, userId).ok;
  const [tool, setTool] = useState<Tool>('pen'),
    [color, setColor] = useState(colors[b.background.includes('light') ? 7 : 0]),
    [width, setWidth] = useState(4),
    [v, setView] = useState(home),
    [editor, edit] = useState<Editor>(),
    [confirm, setConfirm] = useState(false),
    [toast, notify] = useState(''),
    [penOnly, toggle] = useState(() => {
      try {
        return localStorage.getItem('nnc_wb_pen_only') === 'true';
      } catch {
        return false;
      }
    });
  const pin = usePinFile(notify);
  const messages = comms?.messages ?? room?.messages ?? [];
  const { chatOpen, setChatOpen, unread, preview } = useBoardChat(messages, userId, r.socket?.id);
  const [colorOpen, setColorOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { recent, remember } = useRecentColors();
  useEffect(() => {
    if (!editable) setColorOpen(false);
  }, [editable]);
  function pick(hex: string) {
    setColor(hex);
    if (tool === 'eraser' || tool === 'pan' || tool === 'laser') setTool('pen');
  }
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferredWidth, setPreferredWidth] = useState(readChatWidth);
  const [drag, setDrag] = useState<{ id: number; x: number; width: number } | null>(null);
  const desktop = viewport >= 1024;
  const maxSidebarWidth = Math.max(MIN_CHAT_SIDEBAR_WIDTH, Math.min(MAX_CHAT_SIDEBAR_WIDTH_CAP, Math.floor(viewport * .52)));
  const clampWidth = (width: number) => Math.max(MIN_CHAT_SIDEBAR_WIDTH, Math.min(maxSidebarWidth, Math.round(width)));
  const sidebarWidth = clampWidth(preferredWidth);
  function resizeChat(width: number) {
    const next = clampWidth(width);
    setPreferredWidth(next);
    try { localStorage.setItem(CHAT_WIDTH_KEY, String(next)); } catch { /* Keep resizing in memory. */ }
  }
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    if (!desktop || !chatOpen) setDrag(null);
  }, [desktop, chatOpen]);
  // Only the visible chat owns file cards and the floating reaction overlay.
  const onSidebarChange = comms?.onSidebarChange;
  useEffect(() => {
    if (!chatOpen || !onSidebarChange) return;
    onSidebarChange(true);
    return () => onSidebarChange(false);
  }, [chatOpen, onSidebarChange]);
  const voice = comms?.voice;
  const speaking = voice?.speakingSocketIds.has('local') || !!(r.socket?.id && voice?.speakingSocketIds.has(r.socket.id));
  const stage = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (b.background.includes('light') && color === colors[0]) setColor(colors[7]);
    if (b.background.includes('dark') && color === colors[7]) setColor(colors[0]);
  }, [b.background]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement,
      body = document.body,
      overflow = body.style.overflow;
    body.style.overflow = 'hidden';
    dialog.current?.focus();
    return () => {
      body.style.overflow = overflow;
      prev?.focus();
    };
  }, []);
  useEffect(() => {
    if (!confirm) return;
    const timeout = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(timeout);
  }, [confirm]);
  useEffect(() => {
    edit(undefined);
    setConfirm(false);
    setView(home);
  }, [pageId]);
  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => notify(''), 3200);
      return () => clearTimeout(id);
    }
  }, [toast]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector('dialog[open][data-testid="team-files-vault-modal"]')) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (colorOpen) {
          setColorOpen(false);
          trigger.current?.focus({ preventScroll: true });
        } else if (editor) edit(undefined);
        else if (chatOpen && window.innerWidth < 1024) setChatOpen(false);
        else onClose();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z' &&
        editable &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        void r.undoWhiteboard?.({ pageId });
      }
      if (e.key === 'Tab') {
        const nodes = dialog.current?.querySelectorAll<HTMLElement>(
          'button:enabled,input,select,textarea',
        );
        if (nodes?.length) {
          const first = nodes[0],
            last = nodes[nodes.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  function zoom(k: number) {
    const z = clamp(v.zoom * k),
      s = stage.current!;
    k = z / v.zoom;
    setView({
      zoom: z,
      x: v.x * k + ((1 - k) * s.clientWidth) / 2,
      y: v.y * k + ((1 - k) * s.clientHeight) / 2,
    });
  }
  const close = () => edit(undefined);
  const statuses = [
    [members.some((m) => m.inVoice), 'Trò chuyện thoại'],
    [room?.meetingNotes?.isRecording, 'Ghi biên bản'],
    [room?.playback?.isPlaying, 'Nhạc'],
  ] as const;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('Bảng trắng tương tác')}
      tabIndex={-1}
      ref={dialog}
      className="wb"
      data-testid="whiteboard-modal"
      {...sender.events}
    >
      <div className="wb-top">
        <div>
          <b>🎨 {t('Bảng trắng')}</b>
          <small>
            #{room?.roomId} · {members.length} {t('trực tuyến')}{' '}
            {statuses.map(([on, label]) => (
              <span key={label} title={t(label)}>
                {on ? ' ● ' : ' ○ '}

              </span>
            ))}
          </small>
        </div>
        <button
          className="wb-primary"
          disabled={!editable || (b.isShared && !control)}
          data-testid="whiteboard-share-room-btn"
          title={t(b.isShared ? '🟢 Đang chia sẻ · Dừng' : '📢 Chia sẻ cho cả phòng')}
          onClick={() => r.setWhiteboardConfig?.({ isShared: !b.isShared })}
        >
          <Caption rank={3} text={t(b.isShared ? '🟢 Đang chia sẻ · Dừng' : '📢 Chia sẻ cho cả phòng')} />
        </button>
        <button
          data-testid="whiteboard-lock-toggle"
          title={t(b.locked ? '🔒 Chỉ người chia sẻ vẽ' : '🤝 Cho phép cùng vẽ & trao đổi')}
          disabled={!control}
          aria-pressed={!b.locked}
          onClick={() => r.setWhiteboardConfig?.({ locked: !b.locked })}
        >
          <Caption rank={2} text={t(b.locked ? '🔒 Chỉ người chia sẻ vẽ' : '🤝 Cho phép cùng vẽ & trao đổi')} />
        </button>
        <button
          data-testid="whiteboard-copy-link-btn"
          title={t('Link mời Bảng trắng')}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(
                location.origin + '/' + encodeURIComponent(room!.roomId) + '?board=1',
              );
              notify(t('Đã sao chép link mời vào thẳng Bảng trắng!'));
            } catch {
              notify(t('Không thể sao chép'));
            }
          }}
        >
          <Caption text={'🔗 ' + t('Link mời Bảng trắng')} />
        </button>

        {comms?.video && <VideoControls board video={comms.video} />}
        {voice && <QuickVoice voice={voice} speaking={speaking} />}
        <button data-testid="whiteboard-chat-toggle-btn" aria-expanded={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
          <Caption rank={3} text={'💬 ' + (chatOpen ? t('Ẩn Chat') : 'Chat')} />
          {!chatOpen && unread > 0 && <span data-testid="whiteboard-chat-unread-badge">{unread > 99 ? '99+' : unread}</span>}
        </button>
        <button data-testid="whiteboard-close-btn" title={t(b.isShared ? 'Thu nhỏ' : 'Đóng')} onClick={onClose}>
          <Caption rank={3} text={'✕ ' + t(b.isShared ? 'Thu nhỏ' : 'Đóng')} />
        </button>
      </div>
      {sender.feedback}
      <div className="wb-row">
        {(Object.keys(tools) as Tool[]).map((k) => {
          const Icon = icons[k];
          return (
            <Fragment key={k}>
              <button
                className="wb-tool"
                title={t(tools[k])}
                aria-label={t(tools[k])}
                aria-pressed={tool === k}
                disabled={!editable && k !== 'pan' && k !== 'laser'}
                data-testid={'whiteboard-tool-' + k}
                onClick={() => {
                  setTool(k);
                  close();
                }}
              >
                <Icon size={19} />
                {(k === 'pen' || k === 'highlighter') && (
                  <span
                    className="wb-ink"
                    data-testid={'whiteboard-' + k + '-color-indicator'}
                    style={{ background: color }}
                  />
                )}
              </button>
              {k === 'highlighter' && (
                <button
                  ref={trigger}
                  className="wb-color-trigger"
                  data-testid="whiteboard-color-picker-btn"
                  aria-haspopup="dialog"
                  aria-expanded={colorOpen}
                  disabled={!editable}
                  onClick={() => setColorOpen(!colorOpen)}
                >
                  <i data-testid="whiteboard-active-color-preview" style={{ background: color }} />
                  <span className="wb-label wb-label-2">{t('Màu')}</span>
                  <span className="wb-caret" aria-hidden>▾</span>
                </button>
              )}
            </Fragment>
          );
        })}
        <button
          disabled={!editable}
          data-testid="whiteboard-undo-btn"
          title={t('Hoàn tác')}
          onClick={() => r.undoWhiteboard?.({ pageId })}
        >
          <Caption text={'↩ ' + t('Hoàn tác')} />
        </button>
        <span className="wb-divider" />
        {colors.slice(0, 10).map((c, i) => (
          <button
            key={c}
            className="wb-swatch"
            disabled={!editable}
            data-testid={'whiteboard-color-' + i}
            aria-label={c}
            aria-pressed={color === c}
            onClick={() => pick(c)}
          >
            <i style={{ background: c }} />
          </button>
        ))}
        <span className="wb-divider" />
        {[2, 4, 8, 14].map((n) => (
          <button
            key={n}
            className="wb-width"
            data-testid={'whiteboard-width-' + n}
            aria-label={n + ' px'}
            aria-pressed={width === n}
            onClick={() => setWidth(n)}
          >
            <i style={{ height: n, width: n }} />
          </button>
        ))}
        <span className="wb-divider" />
        <button
          data-testid="whiteboard-pen-only-toggle"
          title={t('Chỉ bút cảm ứng')}
          aria-pressed={penOnly}
          onClick={() => {
            toggle(!penOnly);
            try {
              localStorage.setItem('nnc_wb_pen_only', String(!penOnly));
            } catch {
              /* Restricted storage still allows a session-only preference. */
            }
          }}
        >
          <Caption text={'✍️ ' + t('Chỉ bút cảm ứng')} />
        </button>
        <button
          data-testid="whiteboard-bg-toggle"
          title={t(b.background.includes('light') ? 'Lưới tối' : 'Lưới sáng')}
          disabled={!editable}
          onClick={() => {
            const light = b.background.includes('light');
            setColor(colors[light ? 0 : 7]);
            void r.setWhiteboardConfig?.({ background: light ? 'dark-grid' : 'light-grid' });
          }}
        >
          <Caption text={b.background.includes('light') ? '🌙 ' + t('Lưới tối') : '☀️ ' + t('Lưới sáng')} />
        </button>
      </div>
      <div className="wb-body">
        <div className="wb-main">
          {comms?.video && <VideoStageDock board video={comms.video} />}
          {editable && colorOpen && (
            <ColorPicker
              {...{ color, recent, remember, pick, trigger }}
              dismiss={() => setColorOpen(false)}
            />
          )}
          {!editable && (
            <div data-testid="whiteboard-locked-banner">
              {t('Đang ở chế độ xem thuyết trình — bạn vẫn có thể bình chọn 👍 các thẻ ý kiến')}
            </div>
          )}
          <div
            className="wb-stage"
            ref={stage}
            onPointerDownCapture={(e) => {
              if (
                editable &&
                e.target instanceof HTMLCanvasElement &&
                !['pan', 'laser', 'eraser', 'sticky'].includes(tool)
              )
                remember(color);
            }}
          >
            <Board
              key={pageId}
              {...{ page, background: b.background, v, setView, tool, color, width, penOnly, editable }}
              compose={(p) => edit({ ...p, category: tool === 'sticky' ? 'idea' : undefined })}
            />
            {page.elements.map(
              (c) =>
                c.kind === 'sticky' && (
                  <Card key={c.id} card={c} {...{ pageId, v, editable, manage, edit }} />
                ),
            )}
            {editor && editable && (
              <Composer
                key={editor.original?.id || editor.category || 'text'}
                {...{ editor, v, pageId, color, close }}
              />
            )}
            {toast && <div role="status">{toast}</div>}
            {!chatOpen && preview && <button className="wb-preview" data-testid="whiteboard-chat-preview-toast" onClick={() => setChatOpen(true)}>
              <span className="truncate">{preview.senderName}: {preview.text}</span>
            </button>}
          </div>
          <div className="wb-row wb-bottom">
            {(Object.keys(categories) as (keyof typeof categories)[]).map((category) => (
              <button
                key={category}
                title={t(categories[category])}
                disabled={!editable}
                data-testid={'whiteboard-add-sticky-' + category}
                onClick={() => {
                  const s = stage.current!,
                    n = page.elements.filter((e) => e.kind === 'sticky').length;
                  edit({
                    category,
                    x:
                      (16 - v.x) / v.zoom +
                      (n % Math.max(1, Math.floor(s.clientWidth / (280 * v.zoom)))) * 280,
                    y: (16 - v.y) / v.zoom + (n % 4) * 26,
                  });
                }}
              >
                <Caption rank={3} text={t(categories[category])} />
              </button>
            ))}
            <div className="wb-page-tools">
              <button onClick={() => zoom(0.8)}>−</button>
              <button data-testid="whiteboard-zoom-reset" onClick={() => setView(home)}>
                {Math.round(v.zoom * 100)}%
              </button>
              <button onClick={() => zoom(1.25)}>+</button>
              {b.pages.map((p, i) => (
                <button
                  key={p.id}
                  aria-pressed={page === p}
                  data-testid={'whiteboard-page-tab-' + i}
                  disabled={!editable}
                  onClick={() => r.selectWhiteboardPage?.(p.id)}
                >
                  {t('Trang')} {i + 1}
                </button>
              ))}
              <button
                data-testid="whiteboard-add-page-btn"
                title={t('Thêm trang')}
                disabled={!editable || b.pages.length >= 10}
                onClick={() => r.addWhiteboardPage?.()}
              >
                <Caption text={'+ ' + t('Thêm trang')} />
              </button>
              {b.pages.length > 1 && (
                <button disabled={!editable} onClick={() => r.deleteWhiteboardPage?.(pageId)}>
                  {t('Xoá trang hiện tại')}
                </button>
              )}
            </div>
            <div className="wb-board-actions">
            {sender.picker}
            <button data-testid="whiteboard-send-file-btn" title={t('Gửi file')} disabled={sender.busy} onClick={sender.pick}><Caption rank={2} text={'📎 ' + t('Gửi file')} /></button>
            <VaultButton board />
            <button
              data-testid="whiteboard-export-png-btn"
              title={t('Lưu ảnh PNG')}
              onClick={() => {
                const a = document.createElement('a');
                a.download =
                  'bang-trang-' + room?.roomId + '-trang-' + (b.pages.indexOf(page) + 1) + '.png';
                a.href = exportWhiteboardPageToPngDataUrl(page, b.background);
                a.click();
              }}
            >
              <Caption rank={2} text={'🖼️ ' + t('Lưu ảnh PNG')} />
            </button>
            <button
              data-testid="whiteboard-push-to-minutes-btn"
              title={t('Đẩy sang Biên bản')}
              disabled={!b.pages.some((p) => p.elements.some((e) => e.kind === 'sticky'))}
              onClick={async () => {
                const ack = await r.addMeetingTranscriptEntry?.({
                  text: formatWhiteboardIdeasForMeetingNotes(b),
                  source: 'manual',
                });
                notify(
                  t(
                    ack?.ok
                      ? 'Đã đẩy thẻ ý tưởng & hỏi đáp sang Biên bản họp!'
                      : 'Không thể lưu biên bản',
                  ),
                );
              }}
            >
              <Caption rank={2} text={'📋 ' + t('Đẩy sang Biên bản')} />
            </button>
            <button
              disabled={!editable}
              data-testid="whiteboard-clear-btn"
              title={t('Xoá trang')}
              onClick={() => {
                if (confirm) void r.clearWhiteboardPage?.(pageId);
                setConfirm(!confirm);
              }}
            >
              {confirm ? t('Xác nhận xoá?') : <Caption rank={2} text={'🧹 ' + t('Xoá trang')} />}
            </button>
            </div>
          </div>
        </div>
      {chatOpen && <>
        <div className="wb-backdrop" data-testid="whiteboard-chat-backdrop" onClick={() => setChatOpen(false)} />
        {desktop && <div role="separator" tabIndex={0} aria-orientation="vertical"
          data-testid="whiteboard-split-resizer" className={drag ? 'wb-split is-resizing' : 'wb-split'}
          aria-label={t('Kéo để co giãn khung Bảng trắng và khung Chat')}
          aria-valuemin={MIN_CHAT_SIDEBAR_WIDTH} aria-valuemax={maxSidebarWidth} aria-valuenow={sidebarWidth}
          onPointerDown={e => {
            if (drag || e.button !== 0) return;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            setDrag({ id: e.pointerId, x: e.clientX, width: sidebarWidth });
          }}
          onPointerMove={e => {
            if (!drag || drag.id !== e.pointerId) return;
            const raw = drag.width + drag.x - e.clientX;
            if (raw < 150) {
              resizeChat(drag.width);
              setChatOpen(false);
            } else resizeChat(raw);
          }}
          onPointerUp={e => { if (drag?.id === e.pointerId) setDrag(null); }}
          onPointerCancel={e => { if (drag?.id === e.pointerId) setDrag(null); }}
          onLostPointerCapture={e => { if (drag?.id === e.pointerId) setDrag(null); }}
          onDoubleClick={() => resizeChat(DEFAULT_CHAT_SIDEBAR_WIDTH)}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft') resizeChat(sidebarWidth + 24);
            else if (e.key === 'ArrowRight') resizeChat(sidebarWidth - 24);
            else if (e.key === 'Enter') resizeChat(DEFAULT_CHAT_SIDEBAR_WIDTH);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }} />}
        <aside className="wb-chat-sidebar" data-testid="whiteboard-chat-sidebar"
          style={desktop ? { width: sidebarWidth } : undefined}
          onDrop={e => e.stopPropagation()} onPaste={e => e.stopPropagation()} onDragOver={e => e.stopPropagation()}>
          <header><b>💬 {t('Trò chuyện & Tương tác')}</b>
            <button data-testid="whiteboard-chat-collapse-btn" aria-label={t('Thu gọn')} onClick={() => setChatOpen(false)}>✕</button>
          </header>
          <div className="wb-members">
            {voice?.inVoice && <span>🎙 {voice.connectedCount + 1}</span>}
            {members.map(m => <span key={m.socketId || m.userId} className={(m.userId === userId ? speaking : voice?.speakingSocketIds.has(m.socketId)) ? 'wb-speaking' : ''}>{m.inVoice ? '🎙 ' : '● '}{m.nickname}</span>)}
          </div>
          <ReactionOverlay reactions={comms?.floatingReactions ?? []} />
          <ChatBox compact testIdPrefix="whiteboard-" messages={messages} currentUserId={userId}
            currentSocketId={r.socket?.id} shareTeamFile={comms?.shareTeamFile ?? r.shareTeamFile}
            onPinToWhiteboard={editable ? pin : undefined}
            onSendMessage={comms?.onSendMessage ?? (text => r.socket?.emit('chat:send', { text }))}
            onSendReaction={comms?.onSendReaction ?? (emoji => r.socket?.emit('chat:react', { emoji }))} />
        </aside>
      </>}
      </div>
    </div>
  );
}
