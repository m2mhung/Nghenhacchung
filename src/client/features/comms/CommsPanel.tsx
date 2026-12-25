import { createPortal } from 'react-dom';
import { useRoomVideoMesh } from './useRoomVideoMesh.js';
import { VideoControls, VideoStageDock } from './VideoStageDock.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crown, Disc3, Mic, MicOff, Radio, Users, VolumeX } from 'lucide-react';
import { useRoom } from '../../context/RoomContext.js';
import { usePinFile } from '../whiteboard/collaboration.js';
import { WhiteboardRoom } from '../whiteboard/index.js';
import { VaultButton } from '../file-share/TeamFilesVaultModal.js';
import {
  getParticipantRoleLabelVi,
  resolveEffectiveParticipantRole,
} from '../player/syncMath.js';
import { cloneRoomMeetingNotes } from '../../../shared/meetingMinutesEngine.js';
import type {
  ChatMessage,
  MeetingActionAck,
  MeetingEntryAddPayload,
  MeetingMinutesUpdatePayload,
  MeetingSpeechLang,
  Participant,
  ReactionEvent,
  RoomMeetingNotesState,
} from '../../../shared/types.js';
import {
  MeetingMinutesModal,
  type MeetingModalTab,
  MeetingNotesStrip,
  OPEN_MEETING_MINUTES_MODAL_EVENT,
} from '../meeting-notes/index.js';
import { useMultiSourceMeetingCapture } from '../meeting-notes/useMultiSourceMeetingCapture.js';
import { MeetingCaptureNotice } from '../meeting-notes/MeetingCaptureBar.js';
import { saveOfflineMeetingNotes } from '../meeting-notes/offlineNotesStore.js';
import { useSleepTimer } from '../sleep-timer/index.js';
import { ChatBox } from './ChatBox.js';
import { ReactionOverlay, type FloatingReactionBubble } from './ReactionOverlay.js';
import { useTabAudioShare } from './useTabAudioShare.js';
import { useVoiceChat } from './useVoiceChat.js';
import { detectPlatformCapabilities } from '../../lib/platformAudio.js';
import { TabShareButton, VoiceChatBar } from './VoiceChatBar.js';
import { usePublishToLivingRoom } from '../living-room/feed.js';

import { t } from '../../i18n/index.js';
const REACTION_TTL_MS = 2500;
const MAX_LOCAL_MESSAGE_BUFFER = 100;

export function CommsPanel({ videoHost }: { videoHost?: HTMLElement | null } = {}): React.ReactElement {
  const {
    socket,
    room,
    roomId,
    userId,
    nickname,
    setParticipantRole,
    startMeetingRecording,
    stopMeetingRecording,
    addMeetingTranscriptEntry,
    generateMeetingMinutes,
    updateMeetingMinutes,
    clearMeetingNotes,
    shareTeamFile,
  } = useRoom();
  const [boardChatActive, setBoardChatActive] = useState(false);
  const pinFile = usePinFile();
  const { isSleeping } = useSleepTimer();

  const voice = useVoiceChat();
  const [pin, setPin] = useState<string | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const mesh = useRoomVideoMesh(pin);
  const video = { ...mesh, pin, setPin, speakers: voice.speakingSocketIds, self: socket?.id };
  useEffect(() => {
    if (pin && !mesh.videoState.cameras[pin]) setPin(null);
  }, [mesh.videoState, pin]);
  const tabShare = useTabAudioShare();

  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  const [floatingReactions, setFloatingReactions] = useState<FloatingReactionBubble[]>([]);
  const [socketMeetingNotes, setSocketMeetingNotes] = useState<RoomMeetingNotesState | null>(null);
  const [meetingModalOpen, setMeetingModalOpen] = useState<boolean>(false);
  const [meetingModalTab, setMeetingModalTab] = useState<MeetingModalTab>('minutes');
  const [meetingBusy, setMeetingBusy] = useState<boolean>(false);

  const lastPropMeetingNotesRef = useRef<RoomMeetingNotesState | undefined>(room?.meetingNotes);
  const activeSocketOverride =
    room?.meetingNotes === lastPropMeetingNotesRef.current ? socketMeetingNotes : null;
  if (room?.meetingNotes !== lastPropMeetingNotesRef.current) {
    lastPropMeetingNotesRef.current = room?.meetingNotes;
    if (socketMeetingNotes !== null) {
      setSocketMeetingNotes(null);
    }
  }

  const effectiveMeetingNotes = useMemo<RoomMeetingNotesState>(
    () => cloneRoomMeetingNotes(activeSocketOverride ?? room?.meetingNotes, room?.name),
    [activeSocketOverride, room?.meetingNotes, room?.name]
  );

  const [selectedLang, setSelectedLang] = useState<MeetingSpeechLang>(
    () => effectiveMeetingNotes.lang
  );

  useEffect(() => {
    setSelectedLang(effectiveMeetingNotes.lang);
  }, [effectiveMeetingNotes.lang]);

  const reactionTimersRef = useRef<Set<number>>(new Set());
  const seenReactionIdsRef = useRef<Set<string>>(new Set());
  const lastOptimisticSelfReactionRef = useRef<{ emoji: string; at: number } | null>(null);
  const reactionCounterRef = useRef<number>(0);

  // Reset local buffers when switching rooms
  useEffect(() => {
    setLiveMessages([]);
    setFloatingReactions([]);
    setSocketMeetingNotes(null);
    setMeetingModalOpen(false);
    seenReactionIdsRef.current.clear();
    lastOptimisticSelfReactionRef.current = null;
  }, [roomId]);

  // Listen for header recording pill requests to open MeetingMinutesModal
  useEffect(() => {
    const handleOpenEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: MeetingModalTab }>).detail;
      setMeetingModalTab(detail?.tab === 'transcript' ? 'transcript' : 'minutes');
      setMeetingModalOpen(true);
    };
    window.addEventListener(OPEN_MEETING_MINUTES_MODAL_EVENT, handleOpenEvent);
    return () => {
      window.removeEventListener(OPEN_MEETING_MINUTES_MODAL_EVENT, handleOpenEvent);
    };
  }, []);

  // Clear pending reaction timers on unmount
  useEffect(() => {
    const timers = reactionTimersRef.current;
    return () => {
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const spawnReactionBubble = useCallback((id: string, emoji: string, senderName: string) => {
    if (seenReactionIdsRef.current.has(id)) return;
    seenReactionIdsRef.current.add(id);

    reactionCounterRef.current += 1;
    // Spread floating bubbles evenly across 18%..82% width
    const leftPercent = 18 + ((reactionCounterRef.current * 23) % 65);
    const bubble: FloatingReactionBubble = {
      id,
      emoji,
      senderName,
      leftPercent,
    };

    setFloatingReactions((prev) => [...prev.slice(-19), bubble]);

    const timerId = window.setTimeout(() => {
      reactionTimersRef.current.delete(timerId);
      setFloatingReactions((prev) => prev.filter((item) => item.id !== id));
    }, REACTION_TTL_MS);

    reactionTimersRef.current.add(timerId);
  }, []);

  // Subscribe directly to chat:message & chat:reaction so CommsPanel works both inside RoomProvider
  // and inside standalone RoomContext.Provider test harnesses, deduplicating cleanly by id.
  useEffect(() => {
    if (!socket) return;

    const handleChatMessage = (msg: ChatMessage) => {
      if (!msg?.id) return;
      setLiveMessages((prev) => {
        if (prev.some((existing) => existing.id === msg.id)) return prev;
        return [...prev, msg].slice(-MAX_LOCAL_MESSAGE_BUFFER);
      });
    };

    const handleReaction = (reaction: ReactionEvent) => {
      if (!reaction?.emoji) return;
      const isSelf =
        reaction.senderId === userId || Boolean(socket.id && reaction.senderId === socket.id);

      const recentOptimistic = lastOptimisticSelfReactionRef.current;
      if (
        isSelf &&
        recentOptimistic &&
        recentOptimistic.emoji === reaction.emoji &&
        Date.now() - recentOptimistic.at < 900
      ) {
        lastOptimisticSelfReactionRef.current = null;
        if (reaction.id) {
          seenReactionIdsRef.current.add(reaction.id);
        }
        return;
      }

      const id = reaction.id || `react-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      spawnReactionBubble(id, reaction.emoji, reaction.senderName || 'Bạn nghe nhạc');
    };

    const handleMeetingUpdated = (nextNotes: RoomMeetingNotesState) => {
      if (nextNotes && typeof nextNotes === 'object') {
        setSocketMeetingNotes(nextNotes);
      }
    };

    socket.on('chat:message', handleChatMessage);
    socket.on('chat:reaction', handleReaction);
    socket.on('meeting:updated', handleMeetingUpdated);

    return () => {
      socket.off('chat:message', handleChatMessage);
      socket.off('chat:reaction', handleReaction);
      socket.off('meeting:updated', handleMeetingUpdated);
    };
  }, [socket, spawnReactionBubble, userId]);

  const mergedMessages = useMemo<ChatMessage[]>(() => {
    const base = room?.messages ?? [];
    if (liveMessages.length === 0) return base;
    const seen = new Set(base.map((m) => m.id));
    const combined = [...base];
    for (const msg of liveMessages) {
      if (!seen.has(msg.id)) {
        seen.add(msg.id);
        combined.push(msg);
      }
    }
    return combined.slice(-MAX_LOCAL_MESSAGE_BUFFER);
  }, [liveMessages, room?.messages]);

  const handleSendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !socket) return;
      socket.emit('chat:send', { text: trimmed });
    },
    [socket]
  );

  const handleSendReaction = useCallback(
    (emoji: string) => {
      if (!emoji) return;
      const senderLabel = nickname?.trim() || 'Bạn';
      const localId = `local-react-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      lastOptimisticSelfReactionRef.current = { emoji, at: Date.now() };
      spawnReactionBubble(localId, emoji, senderLabel);

      if (socket) {
        socket.emit('chat:react', { emoji });
      }
    },
    [nickname, socket, spawnReactionBubble]
  );

  const participants = room?.participants ?? [];
  const mySocketId = socket?.id;
  const selfParticipant = useMemo(
    () =>
      participants.find(
        (p) => p.userId === userId || Boolean(mySocketId && p.socketId === mySocketId)
      ) ?? null,
    [mySocketId, participants, userId]
  );
  const isSelfHost = useMemo(
    () => Boolean(room && selfParticipant && resolveEffectiveParticipantRole(room, selfParticipant) === 'host'),
    [room, selfParticipant]
  );

  const handleToggleParticipantDj = useCallback(
    (targetSocketId: string, nextRole: 'dj' | 'member') => {
      if (setParticipantRole) {
        void setParticipantRole(targetSocketId, nextRole);
        return;
      }
      socket?.emit('room:set-role', { targetSocketId, role: nextRole });
    },
    [setParticipantRole, socket]
  );

  const handleStartMeeting = useCallback(
    async (langOverride?: MeetingSpeechLang): Promise<MeetingActionAck | void> => {
      const targetLang = langOverride ?? selectedLang;
      setMeetingBusy(true);
      try {
        if (startMeetingRecording) {
          return await startMeetingRecording(targetLang);
        }
        socket?.emit('meeting:start', { lang: targetLang }, (ack: MeetingActionAck) => {
          if (ack?.ok && ack.meetingNotes) {
            setSocketMeetingNotes(ack.meetingNotes);
          }
        });
      } finally {
        setMeetingBusy(false);
      }
    },
    [selectedLang, socket, startMeetingRecording]
  );

  const handleStopMeeting = useCallback(
    async (autoGenerate = true): Promise<MeetingActionAck | void> => {
      setMeetingBusy(true);
      try {
        if (stopMeetingRecording) {
          return await stopMeetingRecording(autoGenerate);
        }
        socket?.emit('meeting:stop', { autoGenerate }, (ack: MeetingActionAck) => {
          if (ack?.ok && ack.meetingNotes) {
            setSocketMeetingNotes(ack.meetingNotes);
          }
        });
      } finally {
        setMeetingBusy(false);
      }
    },
    [socket, stopMeetingRecording]
  );

  const handleAddMeetingEntry = useCallback(
    async (payload: MeetingEntryAddPayload): Promise<MeetingActionAck | void> => {
      if (addMeetingTranscriptEntry) {
        return addMeetingTranscriptEntry(payload);
      }
      socket?.emit('meeting:entry-add', payload, (ack: MeetingActionAck) => {
        if (ack?.ok && ack.meetingNotes) {
          setSocketMeetingNotes(ack.meetingNotes);
        }
      });
    },
    [addMeetingTranscriptEntry, socket]
  );

  const handleGenerateMeetingMinutes = useCallback(async (): Promise<MeetingActionAck | void> => {
    if (generateMeetingMinutes) {
      return generateMeetingMinutes();
    }
    socket?.emit('meeting:generate', {}, (ack: MeetingActionAck) => {
      if (ack?.ok && ack.meetingNotes) {
        setSocketMeetingNotes(ack.meetingNotes);
      }
    });
  }, [generateMeetingMinutes, socket]);

  const handleUpdateMeetingMinutes = useCallback(
    async (patch: MeetingMinutesUpdatePayload): Promise<MeetingActionAck | void> => {
      if (updateMeetingMinutes) {
        return updateMeetingMinutes(patch);
      }
      socket?.emit('meeting:minutes-update', patch, (ack: MeetingActionAck) => {
        if (ack?.ok && ack.meetingNotes) {
          setSocketMeetingNotes(ack.meetingNotes);
        }
      });
    },
    [socket, updateMeetingMinutes]
  );

  const handleClearMeetingNotes = useCallback(async (): Promise<MeetingActionAck | void> => {
    if (clearMeetingNotes) {
      return clearMeetingNotes();
    }
    socket?.emit('meeting:clear', {}, (ack: MeetingActionAck) => {
      if (ack?.ok && ack.meetingNotes) {
        setSocketMeetingNotes(ack.meetingNotes);
      }
    });
  }, [clearMeetingNotes, socket]);

  const handleChangeSpeechLang = useCallback(
    (nextLang: MeetingSpeechLang) => {
      setSelectedLang(nextLang);
      if (effectiveMeetingNotes.isRecording) {
        void handleStartMeeting(nextLang);
      }
    },
    [effectiveMeetingNotes.isRecording, handleStartMeeting]
  );

  const capture = useMultiSourceMeetingCapture({
    isRecording: effectiveMeetingNotes.isRecording,
    lang: effectiveMeetingNotes.isRecording ? effectiveMeetingNotes.lang : selectedLang,
    inVoice: voice.inVoice,
    isMuted: voice.isMuted,
    isSleeping,
    onStart: handleStartMeeting,
    onStop: handleStopMeeting,
    onTranscriptEntry: handleAddMeetingEntry,
    onAutoGenerateMinutes: handleGenerateMeetingMinutes,
  });

  useEffect(() => {
    if (roomId && (activeSocketOverride || room?.meetingNotes)) {
      void saveOfflineMeetingNotes(effectiveMeetingNotes, 'room:' + roomId).catch(() => {});
    }
  }, [roomId, effectiveMeetingNotes, activeSocketOverride, room?.meetingNotes]);

  async function stopRecording(autoGenerate = true) {
    await capture.stopCapture();
    return handleStopMeeting(autoGenerate);
  }

  const voiceStateOf = (p: Participant) => {
    const isSelf = p.userId === userId || Boolean(mySocketId && p.socketId === mySocketId);
    const peerOverride = voice.peerStateOverrides[p.socketId];

    const effectiveInVoice = isSelf ? voice.inVoice || p.inVoice : p.inVoice;
    const effectiveMuted = isSelf
      ? voice.inVoice
        ? voice.isMuted
        : p.isMuted
      : peerOverride
        ? peerOverride.isMuted
        : p.isMuted;
    const effectiveDeafened = isSelf
      ? voice.inVoice
        ? voice.isDeafened
        : p.isDeafened
      : peerOverride
        ? peerOverride.isDeafened
        : p.isDeafened;

    const isSpeaking =
      effectiveInVoice &&
      !effectiveMuted &&
      (voice.speakingSocketIds.has(p.socketId) ||
        (isSelf &&
          (voice.speakingSocketIds.has('local') ||
            Boolean(mySocketId && voice.speakingSocketIds.has(mySocketId)))));

    return { isSelf, effectiveInVoice, effectiveMuted, effectiveDeafened, isSpeaking };
  };

  usePublishToLivingRoom('comms', () => ({
    people: participants.map((p) => {
      const state = voiceStateOf(p);
      return {
        id: p.socketId,
        userId: p.userId,
        name: p.nickname,
        isSelf: state.isSelf,
        role: resolveEffectiveParticipantRole(room, p),
        inVoice: state.effectiveInVoice,
        isMuted: state.effectiveMuted,
        isSpeaking: state.isSpeaking,
      };
    }),
    messages: mergedMessages,
    reactions: floatingReactions,
    inVoice: voice.inVoice,
    isJoining: voice.isJoining,
    isMuted: voice.isMuted,
    isDeafened: voice.isDeafened,
    voiceError: voice.errorMessage,
    peerVolumes: voice.peerVolumes,
    joinVoice: () => void voice.joinVoice(),
    leaveVoice: voice.leaveVoice,
    toggleMute: voice.toggleMute,
    toggleDeafen: voice.toggleDeafen,
    clearVoiceError: voice.clearError,
    setPeerVolume: voice.setPeerVolume,
    send: handleSendMessage,
  }));

  const localDisplayName = nickname?.trim() || selfParticipant?.nickname || 'Bạn';

  return (
    <aside
      data-testid="comms-panel"
      aria-label={t('Giao tiếp phòng nghe nhạc')}
      className="relative flex min-h-full flex-col gap-2 rounded-2xl border border-slate-800/80 bg-slate-900/70 p-2.5 shadow-xl backdrop-blur lg:gap-1.5"
    >
      {/* Floating Emoji Reactions Overlay */}
      {!boardChatActive && <ReactionOverlay reactions={floatingReactions} />}

      {/* Header: below lg the page tabs already name this panel */}
      <div data-testid="comms-panel-header" className="flex shrink-0 max-lg:hidden flex-nowrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <Mic className="h-4 w-4 shrink-0 text-emerald-400" />
          <span className="truncate text-xs font-bold tracking-tight text-slate-100 sm:text-sm">{t('Voice & Trò chuyện')}</span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-slate-300">
          <Users className="h-3 w-3 text-indigo-400" />
          <span>{participants.length}{' '}{t('thành viên')}</span>
        </span>
      </div>

      {/* Online Room Participants Strip */}
      <div
        data-testid="participants-list"
        className="flex max-h-16 shrink-0 flex-wrap items-center gap-1 overflow-y-auto rounded-xl border border-slate-800/70 bg-slate-950/55 px-2 py-1"
      >
        {participants.map((p) => {
          const { isSelf, effectiveInVoice, effectiveMuted, effectiveDeafened, isSpeaking } = voiceStateOf(p);

          const isSharingTab = isSelf
            ? tabShare.isSharingLocalTab || p.isSharingTabAudio
            : p.isSharingTabAudio;

          const effectiveRole = resolveEffectiveParticipantRole(room, p);
          const roleLabel = t(getParticipantRoleLabelVi(effectiveRole));

          return (
            <span
              key={p.socketId}
              data-testid={`participant-chip-${p.socketId}`}
              data-participant-name={p.nickname}
              data-role={effectiveRole}
              data-in-voice={effectiveInVoice ? 'true' : 'false'}
              data-muted={effectiveMuted ? 'true' : 'false'}
              data-deafened={effectiveDeafened ? 'true' : 'false'}
              data-speaking={isSpeaking ? 'true' : 'false'}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-tight transition ${
                isSpeaking
                  ? 'border-emerald-400 bg-emerald-500/15 text-emerald-100 ring-2 ring-emerald-400/80 shadow-md shadow-emerald-500/25'
                  : effectiveInVoice
                    ? 'border-emerald-500/40 bg-slate-900 text-slate-100'
                    : 'border-slate-800 bg-slate-900/80 text-slate-300'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isSpeaking
                    ? 'animate-ping bg-emerald-400'
                    : effectiveInVoice
                      ? 'bg-emerald-400'
                      : 'bg-slate-500'
                }`}
              />
              <span className="max-w-[110px] truncate font-medium">{p.nickname}</span>

              <span
                data-testid={`participant-role-${p.socketId}`}
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  effectiveRole === 'host'
                    ? 'bg-amber-500/20 text-amber-300'
                    : effectiveRole === 'dj'
                      ? 'bg-violet-500/20 text-violet-300'
                      : 'bg-slate-800/90 text-slate-400'
                }`}
              >
                {effectiveRole === 'host' && <Crown className="h-2.5 w-2.5" />}
                {effectiveRole === 'dj' && <Disc3 className="h-2.5 w-2.5" />}
                <span>{roleLabel}</span>
              </span>

              {isSelfHost && !isSelf && effectiveRole !== 'host' && (
                <button
                  type="button"
                  data-testid={`toggle-dj-btn-${p.socketId}`}
                  data-target-nickname={p.nickname}
                  onClick={() =>
                    handleToggleParticipantDj(
                      p.socketId,
                      effectiveRole === 'dj' ? 'member' : 'dj'
                    )
                  }
                  title={
                    effectiveRole === 'dj'
                      ? t(`Thu hồi quyền DJ của ${p.nickname}`)
                      : t(`Cấp quyền DJ cho ${p.nickname}`)
                  }
                  className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
                    effectiveRole === 'dj'
                      ? 'border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                      : 'border border-indigo-500/40 bg-indigo-500/20 text-indigo-200 hover:bg-indigo-500/35'
                  }`}
                >
                  {effectiveRole === 'dj' ? t('Huỷ DJ') : '+ DJ'}
                </button>
              )}

              {effectiveInVoice && !effectiveMuted && (
                <Mic
                  aria-label={t('Đang bật mic')}
                  className="h-3 w-3 text-emerald-400"
                />
              )}

              {effectiveMuted && (
                <span
                  title={t('Đã tắt mic')}
                  aria-label={t(`${p.nickname} đã tắt mic`)}
                  className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1 py-0.5 text-[10px] font-medium text-amber-300"
                >
                  <MicOff className="h-2.5 w-2.5" />
                  <span>{t('Tắt mic')}</span>
                </span>
              )}

              {effectiveDeafened && (
                <span
                  title={t('Đã tắt loa Voice')}
                  aria-label={t(`${p.nickname} đã tắt loa Voice`)}
                  className="inline-flex items-center"
                >
                  <VolumeX className="h-3 w-3 text-rose-400" />
                </span>
              )}

              {isSharingTab && (
                <span
                  title={t('Đang phát âm thanh Tab')}
                  className="inline-flex items-center gap-0.5 rounded bg-indigo-500/20 px-1 py-0.5 text-[10px] font-medium text-indigo-300"
                >
                  <Radio className="h-2.5 w-2.5" />
                  <span>Tab</span>
                </span>
              )}
            </span>
          );
        })}
      </div>

      {/* WebRTC Voice Chat & Tab Audio Broadcast Controls */}
      {!boardOpen && videoHost && createPortal(<VideoStageDock video={video} />, videoHost)}
      <VoiceChatBar
        voiceDspEnabled={voice.voiceDspEnabled}
        voiceDspMode={voice.voiceDspMode}
        voiceDspTelemetry={voice.voiceDspTelemetry}
        onToggleVoiceDsp={voice.toggleVoiceDsp}
        inVoice={voice.inVoice}
        isJoining={voice.isJoining}
        isMuted={voice.isMuted}
        isDeafened={voice.isDeafened}
        voiceVolume={voice.voiceVolume}
        autoDuckEnabled={voice.autoDuckEnabled}
        isDuckingActive={voice.isDuckingActive}
        errorMessage={voice.errorMessage}
        onClearError={voice.clearError}
        peerStatuses={voice.peerStatuses}
        connectedCount={voice.connectedCount}
        isRecoveringVoice={voice.isRecoveringVoice}
        recoveryFailed={voice.recoveryFailed}
        onJoinVoice={() => {
          void voice.joinVoice();
        }}
        onLeaveVoice={voice.leaveVoice}
        onReconnectVoice={() => {
          void voice.reconnectVoice();
        }}
        onToggleMute={voice.toggleMute}
        onToggleDeafen={voice.toggleDeafen}
        onChangeVoiceVolume={voice.setVoiceVolume}
        onToggleAutoDuck={voice.toggleAutoDuck}
        audioContainerRef={voice.audioContainerRef}
        isSharingLocalTab={tabShare.isSharingLocalTab}
        isStartingShare={tabShare.isStartingShare}
        isReceivingRemoteTab={tabShare.isReceivingRemoteTab}
        activeStreamerName={tabShare.activeStreamerName}
        activeStreamTitle={tabShare.activeStreamTitle}
        tabHintMessage={tabShare.tabHintMessage}
        onClearTabHint={tabShare.clearTabHint}
        onStartTabShare={() => {
          void tabShare.startTabShare();
        }}
        onStopTabShare={tabShare.stopTabShare}
        remoteTabAudioRef={tabShare.remoteTabAudioRef}
        hideTabShareButton
      />

      <div data-testid="comms-tools" className="comms-tools flex shrink-0 flex-wrap gap-1.5 rounded-xl border border-slate-800/80 bg-slate-950/55 p-2">
        <div data-testid="comms-media-row" className="comms-media contents">
          {!boardOpen && <VideoControls video={video} />}
          {(detectPlatformCapabilities().canCaptureTabAudio || tabShare.isSharingLocalTab) && (
            <TabShareButton
              compact
              isSharingLocalTab={tabShare.isSharingLocalTab}
              isStartingShare={tabShare.isStartingShare}
              onStartTabShare={() => void tabShare.startTabShare()}
              onStopTabShare={tabShare.stopTabShare}
            />
          )}
        </div>
        <div data-testid="comms-workspace-row" className="comms-workspace contents">
          <WhiteboardRoom key={room?.roomId} comms={{
            video, onBoardOpen: setBoardOpen, messages: mergedMessages, floatingReactions, shareTeamFile,
            onSidebarChange: setBoardChatActive,
            onSendMessage: handleSendMessage, onSendReaction: handleSendReaction,
            voice: {
              inVoice: voice.inVoice, isJoining: voice.isJoining, isMuted: voice.isMuted,
              isDeafened: voice.isDeafened, connectedCount: voice.connectedCount,
              speakingSocketIds: voice.speakingSocketIds,
              onJoinVoice: () => void voice.joinVoice(), onLeaveVoice: voice.leaveVoice,
              voiceDspReductionDb: voice.voiceDspMode === 'wasm-worklet'
                ? voice.voiceDspTelemetry?.reductionDb : undefined,
              voiceDspEnabled: voice.voiceDspEnabled, onToggleVoiceDsp: voice.toggleVoiceDsp,
              onToggleMute: voice.toggleMute, onToggleDeafen: voice.toggleDeafen,
            },
          }} />
          <VaultButton key={'files-' + room?.roomId} />
        </div>
        <MeetingNotesStrip
          meetingNotes={effectiveMeetingNotes}
          inVoice={capture.usesOwnMic}
          isMuted={capture.isMuted}
          isListening={capture.isListening}
          interimText={capture.interimText}
          degradedNotice={capture.degradedNotice}
          localSpeakerName={localDisplayName}
          isBusy={meetingBusy}
          livestreamActive={capture.activeMode === 'livestream-tab'}
          offlineMicActive={capture.activeMode === 'offline-mic'}
          onRecordMyself={() => void capture.start('voice-mic')}
          onStartLivestream={capture.canCaptureTab ? () => void capture.start('livestream-tab') : undefined}
          captureFeedback={!meetingModalOpen && <MeetingCaptureNotice capture={capture} /> }
          onStartRecording={() => {
            void capture.start();
          }}
          onStopAndOpenMinutes={() => {
            setMeetingModalTab('minutes');
            setMeetingModalOpen(true);
            void stopRecording(true);
          }}
          onOpenModal={() => {
            setMeetingModalTab('minutes');
            setMeetingModalOpen(true);
          }}
        />
      </div>
      <MeetingMinutesModal
        open={meetingModalOpen}
        initialTab={meetingModalTab}
        capture={capture}
        onClose={() => setMeetingModalOpen(false)}
        roomId={room?.roomId ?? roomId}
        roomName={room?.name}
        participants={participants}
        meetingNotes={effectiveMeetingNotes}
        selectedLang={selectedLang}
        onChangeLang={handleChangeSpeechLang}
        interimText={capture.interimText}
        degradedNotice={capture.degradedNotice}
        localSpeakerName={localDisplayName}
        onStartRecording={() => capture.start()}
        onStopRecording={stopRecording}
        onAddManualNote={handleAddMeetingEntry}
        onGenerateMinutes={handleGenerateMeetingMinutes}
        onUpdateMinutes={handleUpdateMeetingMinutes}
        onClearNotes={async () => {
          await capture.stopCapture(true);
          return handleClearMeetingNotes();
        }}
      />

      {/* Real-Time Text Chat & Quick Reactions */}
      <ChatBox
        hideAttachments={boardChatActive}
        onPinToWhiteboard={pinFile}
        shareTeamFile={shareTeamFile}
        messages={mergedMessages}
        currentUserId={userId}
        currentSocketId={mySocketId}
        onSendMessage={handleSendMessage}
        onSendReaction={handleSendReaction}
      />
    </aside>
  );
}

export default CommsPanel;
