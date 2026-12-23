import type { StudioVideo } from '../comms/VideoStageDock.js';
import { useState, useEffect, useRef } from 'react';
import type { ChatMessage, SharedFileAttachment } from '../../../shared/types.js';
import { formatFileSizeHuman } from '../../../shared/teamFileValidation.js';
import { createDefaultRoomWhiteboard } from '../../../shared/whiteboardEngine.js';
import { useRoom } from '../../context/RoomContext.js';
import { t } from '../../i18n/index.js';
import type { SendFile } from '../file-share/useFileSender.js';
import type { FloatingReactionBubble } from '../comms/ReactionOverlay.js';
import { base } from './Board.js';

export interface WhiteboardCommsBridge {
  video?: StudioVideo;
  onBoardOpen?: (open: boolean) => void;
  onSidebarChange?: (visible: boolean) => void;
  messages: ChatMessage[];
  floatingReactions?: FloatingReactionBubble[];
  onSendMessage: (text: string) => void;
  onSendReaction: (emoji: string) => void;
  shareTeamFile?: SendFile;
  voice?: {
    inVoice: boolean;
    isJoining: boolean;
    isMuted: boolean;
    isDeafened: boolean;
    connectedCount: number;
    speakingSocketIds: ReadonlySet<string>;
    onJoinVoice: () => void;
    onLeaveVoice: () => void;
    voiceDspEnabled?: boolean;
    voiceDspReductionDb?: number;
    onToggleVoiceDsp?: () => void;
    onToggleMute: () => void;
    onToggleDeafen: () => void;
  };
}

export function usePinFile(notify?: (message: string) => void) {
  const r = useRoom();
  return async (file: SharedFileAttachment) => {
    const board = r.room?.whiteboard ?? createDefaultRoomWhiteboard();
    const page = board.pages.find(p => p.id === board.activePageId) ?? board.pages[0];
    const n = page.elements.filter(e => e.kind === 'sticky').length;
    try {
      const ack = await r.upsertWhiteboardElement?.({
        pageId: page.id,
        element: {
          ...base(r), kind: 'sticky', category: 'idea', votes: [], resolved: false,
          width: 264, height: 240, x: 28 + (n % 3) * 280, y: 28 + Math.floor(n / 3) * 252,
          text: '📎 ' + file.fileName + ' (' + formatFileSizeHuman(file.sizeBytes) + ')',
        },
      });
      notify?.(ack?.ok ? t('Đã ghim thẻ tệp lên Bảng trắng!') : ack?.error || t('Không thể ghim tệp.'));
    } catch {
      notify?.(t('Không thể ghim tệp.'));
    }
  };
}

export function useBoardChat(messages: ChatMessage[], userId: string, socketId?: string) {
  const [chatOpen, setChatOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1024);
  const [unread, setUnread] = useState(0);
  const [preview, setPreview] = useState<ChatMessage>();
  const seen = useRef(new Set(messages.map(m => m.id)));
  useEffect(() => {
    for (const m of messages) {
      if (seen.current.has(m.id)) continue;
      seen.current.add(m.id);
      if (!chatOpen && m.kind === 'user' && m.senderId !== userId && (!socketId || m.senderId !== socketId)) {
        setUnread(n => n + 1);
        setPreview(m);
      }
    }
    if (chatOpen) {
      setUnread(0);
      setPreview(undefined);
    }
  }, [messages, chatOpen, userId, socketId]);
  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => setPreview(undefined), 4500);
    return () => clearTimeout(timer);
  }, [preview]);
  return { chatOpen, setChatOpen, unread, preview };
}

/** "🔗 Link mời" → icon + words. Bars hide the words (lowest rank first) when they run out of room. */
export function Caption({ text, rank = 1 }: { text: string; rank?: 1 | 2 | 3 }) {
  const cut = text.indexOf(' ');
  return <><span aria-hidden="true">{text.slice(0, cut)}</span>{' '}<span className={'wb-label wb-label-' + rank}>{text.slice(cut + 1)}</span></>;
}

export function QuickVoice({voice, speaking}: {voice: NonNullable<WhiteboardCommsBridge['voice']>; speaking: boolean}) {
  if (!voice.inVoice) return <button data-testid="whiteboard-voice-join-btn" title={t('Vào Voice')} disabled={voice.isJoining} onClick={voice.onJoinVoice}><Caption rank={3} text={'🎙 ' + t('Vào Voice')} /></button>;
  return <>
    <button data-testid="whiteboard-voice-mute-btn" aria-pressed={!voice.isMuted}
      className={voice.isMuted ? 'wb-muted' : speaking ? 'wb-speaking' : ''}
      title="Mic" onClick={voice.onToggleMute}><Caption rank={3} text={voice.isMuted ? '🔇 ' + t('Tắt mic') : '🎙 Mic'} /></button>
    {voice.onToggleVoiceDsp && <button type="button" data-testid="whiteboard-voice-dsp-toggle-btn"
      title={t('Khử ồn')} aria-pressed={voice.voiceDspEnabled} onClick={voice.onToggleVoiceDsp}>
      <Caption rank={2} text={'✨ ' + t('Khử ồn')} />
      {voice.voiceDspEnabled && voice.voiceDspReductionDb != null &&
        <span className="wb-label wb-label-1 tabular-nums"> · {Math.abs(voice.voiceDspReductionDb).toFixed(0)} dB</span>}
    </button>}
    <button data-testid="whiteboard-voice-deafen-btn" aria-pressed={voice.isDeafened}
      title={t('Loa')} onClick={voice.onToggleDeafen}><Caption rank={2} text={'🎧 ' + t('Loa')} /></button>
    <button data-testid="whiteboard-voice-leave-btn" title={t('Rời Voice')} onClick={voice.onLeaveVoice}><Caption rank={3} text={'📴 ' + t('Rời Voice')} /></button>
  </>;
}
