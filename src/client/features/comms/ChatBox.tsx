import React, { useEffect, useRef, useState } from 'react';
import { MessageSquare, Paperclip, Send } from 'lucide-react';
import { SharedFileCard } from '../file-share/SharedFileCard.js';
import { useFileSender, type SendFile } from '../file-share/useFileSender.js';
import type { SharedFileAttachment, ChatMessage } from '../../../shared/types.js';

import { t } from '../../i18n/index.js';
export const QUICK_REACTION_EMOJIS = ['❤️', '🔥', '🎶', '🥰', '👏'] as const;

function formatTimestampHHmm(epochMs: number): string {
  try {
    const date = new Date(epochMs);
    if (Number.isNaN(date.getTime())) return '00:00';
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '00:00';
  }
}

export interface ChatBoxProps {
  testIdPrefix?: string;
  compact?: boolean;
  hideAttachments?: boolean;
  onPinToWhiteboard?: (file: SharedFileAttachment) => void;
  shareTeamFile?: SendFile;
  messages: ChatMessage[];
  currentUserId: string;
  currentSocketId?: string;
  onSendMessage: (text: string) => void;
  onSendReaction: (emoji: string) => void;
}

export function ChatBox({
  testIdPrefix = '', compact, onPinToWhiteboard, hideAttachments,
  shareTeamFile,
  messages,
  currentUserId,
  currentSocketId,
  onSendMessage,
  onSendReaction,
}: ChatBoxProps): React.ReactElement {
  const [draft, setDraft] = useState<string>('');
  // The sender uses its surface only as a DOM ID namespace.
  const surface = testIdPrefix === 'whiteboard-' ? 'whiteboard-chat' : 'chat';
  const sender = useFileSender(surface as Parameters<typeof useFileSender>[0], shareTeamFile && (async file => {
    const ack = await shareTeamFile(file, draft.trim() || undefined);
    if (ack.ok) setDraft(current => current === draft ? '' : current);
    return ack;
  }));
  const listRef = useRef<HTMLDivElement | null>(null);
  const needsScrollOnRevealRef = useRef<boolean>(true);

  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : null;

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    if (el.clientHeight === 0) {
      needsScrollOnRevealRef.current = true;
    } else {
      needsScrollOnRevealRef.current = false;
    }
  }, [messages.length, lastMessageId]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    let wasHidden = el.clientHeight === 0;

    const observer = new ResizeObserver(() => {
      const node = listRef.current;
      if (!node) return;
      if (node.clientHeight === 0) {
        wasHidden = true;
        return;
      }
      if (wasHidden || needsScrollOnRevealRef.current) {
        wasHidden = false;
        needsScrollOnRevealRef.current = false;
        node.scrollTop = node.scrollHeight;
      }
    });

    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  const submitCurrentDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendMessage(trimmed);
    setDraft('');
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitCurrentDraft();
  };

  return (
    <div {...sender.events} className={`flex min-w-0 flex-1 flex-col gap-3 ${compact ? "min-h-0" : "min-h-[210px] shrink-0 sm:min-h-[220px] lg:gap-1"}`}>
      {/* Scrollable Chat History */}
      <div
        ref={listRef}
        data-testid={testIdPrefix + 'chat-message-list'}
        className={`flex ${compact ? "min-h-[140px] p-2" : "min-h-[120px] p-3"} flex-1 flex-col gap-2.5 overflow-y-auto rounded-xl border border-slate-800/70 bg-slate-950/55 text-xs`}
      >
        {messages.length === 0 ? (
          <div className="my-auto flex flex-col items-center justify-center gap-1.5 py-6 text-center text-slate-500">
            <MessageSquare className="h-5 w-5 text-slate-600" />
            <p>{t('Chưa có tin nhắn nào trong phòng.')}</p>
            <p className="text-[11px] text-slate-600">{t('Hãy gửi lời chào hoặc thả cảm xúc cùng bạn nghe nhạc!')}</p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.kind === 'system') {
              return (
                <div
                  key={msg.id}
                  data-message-kind="system"
                  className="my-0.5 flex justify-center"
                >
                  <span className="rounded-full border border-slate-800/80 bg-slate-900/80 px-3 py-0.5 text-[11px] text-slate-400">
                    {t(msg.text)}
                  </span>
                </div>
              );
            }

            const isSelf =
              msg.senderId === currentUserId ||
              Boolean(currentSocketId && msg.senderId === currentSocketId);

            return (
              <div
                key={msg.id}
                data-message-kind="user"
                data-message-self={isSelf ? 'true' : 'false'}
                className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-0.5 flex items-center gap-1.5 px-1 text-[11px] text-slate-400">
                  <span className={`font-semibold ${isSelf ? 'text-indigo-300' : 'text-slate-300'}`}>
                    {msg.senderName}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {formatTimestampHHmm(msg.createdAt)}
                  </span>
                </div>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed break-words shadow-sm ${
                    isSelf
                      ? 'rounded-br-sm bg-gradient-to-br from-indigo-600 to-violet-600 text-white'
                      : 'rounded-bl-sm border border-slate-800 bg-slate-900 text-slate-100'
                  }`}
                >
                  {msg.text !== '📎 Đã chia sẻ tệp: ' + msg.attachment?.fileName && msg.text}
                  {!hideAttachments && msg.attachment && <SharedFileCard file={msg.attachment} onPinToWhiteboard={onPinToWhiteboard} />}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Quick Emoji Reaction Bar */}
      <div className="flex items-center justify-between gap-1.5 rounded-xl border border-slate-800/70 bg-slate-950/45 px-2.5 py-1.5">
        <span className="text-[11px] font-medium text-slate-400">{t('Thả cảm xúc:')}</span>
        <div className="flex items-center gap-1">
          {QUICK_REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              data-testid={`${testIdPrefix}reaction-btn-${emoji}`}
              aria-label={t(`Thả cảm xúc ${emoji}`)}
              onClick={() => onSendReaction(emoji)}
              className="flex min-h-[44px] min-w-[40px] cursor-pointer touch-manipulation items-center justify-center rounded-lg text-base transition hover:scale-115 hover:bg-slate-800 active:scale-95 sm:min-h-[32px] sm:min-w-[32px]"
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>

      {/* Chat Input Form */}
      {sender.feedback}
      <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
        {sender.picker}
        <button type="button" data-testid={testIdPrefix + 'chat-attach-file-btn'} aria-label={t('Gửi tệp cho cả phòng')}
          className="grid size-11 shrink-0 place-items-center rounded-xl bg-slate-800 text-indigo-100 hover:bg-slate-700"
          disabled={sender.busy} onClick={sender.pick}><Paperclip size={18} /></button>
        <input
          type="text"
          data-testid={testIdPrefix + 'chat-input'}
          maxLength={1000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('Nhập tin nhắn chắt chít...')}
          aria-label={t('Nhập tin nhắn trò chuyện')}
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-slate-950/90 px-3.5 py-2.5 text-base text-white placeholder-slate-500 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 sm:text-xs"
        />
        <button
          type="submit"
          data-testid={testIdPrefix + 'chat-send-btn'}
          disabled={!draft.trim()}
          aria-label={t('Gửi tin nhắn')}
          className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
          <span>{t('Gửi')}</span>
        </button>
      </form>
    </div>
  );
}

export default ChatBox;
