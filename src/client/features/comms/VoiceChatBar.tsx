import type { VoiceDspTelemetry } from './voiceDspPipeline.js';
import React, { useEffect } from 'react';
import {
  AlertCircle,
  Headphones,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Radio,
  RefreshCw,
  ScreenShare,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  applyInlineAudioAttributes,
  detectPlatformCapabilities,
  type PlatformCapabilities,
  unlockPlatformAudio,
} from '../../lib/platformAudio.js';
import type { VoicePeerConnectionStatus } from './useVoiceChat.js';

import { t } from '../../i18n/index.js';
export interface VoiceChatBarProps {
  inVoice: boolean;
  isJoining: boolean;
  voiceDspEnabled?: boolean;
  voiceDspMode?: 'idle' | VoiceDspTelemetry['mode'];
  voiceDspTelemetry?: VoiceDspTelemetry | null;
  onToggleVoiceDsp?: () => void;
  isMuted: boolean;
  isDeafened: boolean;
  voiceVolume: number;
  autoDuckEnabled: boolean;
  isDuckingActive: boolean;
  errorMessage: string | null;
  onClearError: () => void;
  peerStatuses: Record<string, VoicePeerConnectionStatus>;
  connectedCount: number;
  isRecoveringVoice?: boolean;
  recoveryFailed?: boolean;
  onJoinVoice: () => void;
  onLeaveVoice: () => void;
  onReconnectVoice?: () => void;
  onToggleMute: () => void;
  onToggleDeafen: () => void;
  onChangeVoiceVolume: (volume: number) => void;
  onToggleAutoDuck: () => void;
  audioContainerRef: React.RefObject<HTMLDivElement | null>;

  // Live Tab Audio Broadcast props
  isSharingLocalTab: boolean;
  isStartingShare: boolean;
  isReceivingRemoteTab: boolean;
  activeStreamerName: string | null;
  activeStreamTitle: string | null;
  tabHintMessage: string | null;
  onClearTabHint: () => void;
  onStartTabShare: () => void;
  onStopTabShare: () => void;
  remoteTabAudioRef: React.RefObject<HTMLAudioElement | null>;
  platformCapabilities?: PlatformCapabilities;
  hideTabShareButton?: boolean;
  meetingNotesSlot?: React.ReactNode;
}

export function TabShareButton({
  isSharingLocalTab, isStartingShare, onStartTabShare, onStopTabShare, compact = false,
}: Pick<VoiceChatBarProps, 'isSharingLocalTab' | 'isStartingShare' | 'onStartTabShare' | 'onStopTabShare'> & { compact?: boolean }) {
  // Compact tiles show a short word; the full wording stays in the tooltip and for screen readers.
  const label = (full: string, short: string) => compact
    ? <><span aria-hidden="true">{t(short)}</span><span className="sr-only">{t(full)}</span></>
    : <span className="truncate">{t(full)}</span>;
  return (
    <button
      type="button"
      data-testid="share-tab-audio-btn"
      data-sharing={isSharingLocalTab ? 'true' : 'false'}
      title={compact ? t(isSharingLocalTab ? 'Dừng chia sẻ Tab' : 'Chia sẻ âm thanh Tab') : undefined}
      disabled={isStartingShare}
      onClick={isSharingLocalTab ? onStopTabShare : onStartTabShare}
      className={`inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 lg:px-1.5 lg:text-[11px] text-xs font-semibold transition disabled:opacity-60 sm:min-h-[34px] ${
        isSharingLocalTab
          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
          : 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20'
      }`}
    >
      {isSharingLocalTab ? (
        <>
          <Square className="h-3 w-3 fill-current" />
          {label('Dừng chia sẻ Tab', 'Dừng')}
        </>
      ) : (
        <>
          <ScreenShare className="h-3.5 w-3.5" />
          {isStartingShare ? label('Đang chọn Tab...', 'Đang chọn') : label('Chia sẻ âm thanh Tab', 'Tiếng Tab')}
        </>
      )}
    </button>
  );
}

export function VoiceChatBar({
  inVoice,
  isJoining,
  voiceDspEnabled, voiceDspMode, voiceDspTelemetry, onToggleVoiceDsp,
  isMuted,
  isDeafened,
  voiceVolume,
  autoDuckEnabled,
  isDuckingActive,
  errorMessage,
  onClearError,
  peerStatuses,
  connectedCount,
  isRecoveringVoice = false,
  recoveryFailed = false,
  onJoinVoice,
  onLeaveVoice,
  onReconnectVoice,
  onToggleMute,
  onToggleDeafen,
  onChangeVoiceVolume,
  onToggleAutoDuck,
  audioContainerRef,
  isSharingLocalTab,
  isStartingShare,
  isReceivingRemoteTab,
  activeStreamerName,
  activeStreamTitle,
  tabHintMessage,
  onClearTabHint,
  onStartTabShare,
  onStopTabShare,
  remoteTabAudioRef,
  platformCapabilities,
  hideTabShareButton = false,
  meetingNotesSlot,
}: VoiceChatBarProps): React.ReactElement {
  const capabilities = platformCapabilities ?? detectPlatformCapabilities();
  const showDesktopTabShareButton = capabilities.canCaptureTabAudio || isSharingLocalTab;
  const peerStatusEntries = Object.entries(peerStatuses);
  const connectingCount = peerStatusEntries.filter(([, s]) => s === 'connecting').length;
  const failedCount = peerStatusEntries.filter(([, s]) => s === 'failed').length;
  const isDegraded = inVoice && Boolean(recoveryFailed || failedCount > 0 || errorMessage);
  const volumePercent = Math.round(voiceVolume * 100);

  const dspButton = onToggleVoiceDsp && (
    <button type="button" data-testid="voice-dsp-toggle-btn" aria-pressed={voiceDspEnabled}
      title={t('Khử ồn & Cân bằng giọng')} onClick={onToggleVoiceDsp}
      className={`relative inline-flex min-w-0 cursor-pointer items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-lg border border-slate-700/90 bg-slate-900/90 py-1 text-[11px] text-slate-300 transition hover:border-slate-600 aria-pressed:border-teal-500/60 aria-pressed:bg-teal-500/15 aria-pressed:text-teal-200 ${
        inVoice ? 'min-h-[36px] px-1 font-semibold sm:min-h-[32px]' : 'min-h-[38px] max-w-[46%] shrink-0 px-2.5 font-medium sm:min-h-[34px]'
      }`}>
      <span aria-hidden="true" className="truncate"><span className="@max-[400px]:hidden">✨ </span>{t('Khử ồn')}</span>
      <span className="sr-only">{t('Khử ồn & Cân bằng giọng')}</span>
    </button>
  );

  useEffect(() => {
    applyInlineAudioAttributes(remoteTabAudioRef.current);
  }, [remoteTabAudioRef]);

  return (
    <section
      data-testid="voice-status-bar"
      data-voice-connected-peers={connectedCount}
      data-voice-recovering={isRecoveringVoice ? 'true' : 'false'}
      data-voice-degraded={isDegraded ? 'true' : 'false'}
      aria-label={t('Điều khiển Voice Chat và chia sẻ âm thanh Tab')}
      className="@container flex shrink-0 flex-col gap-1.5 rounded-xl border border-slate-800/90 bg-slate-950/65 p-2"
    >
      {/* Hidden WebRTC Audio Mounts */}
      <div ref={audioContainerRef} className="hidden" aria-hidden="true" />
      <audio
        ref={remoteTabAudioRef}
        autoPlay
        playsInline
        {...{ 'webkit-playsinline': 'true' }}
        data-testid="tab-audio-player"
        className="hidden"
      />

      {inVoice && (
        <>
          <div className="flex flex-nowrap items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="relative flex h-2.5 w-2.5">
                <span
                  className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                    isRecoveringVoice
                      ? 'bg-amber-400'
                      : isDegraded
                        ? 'bg-rose-400'
                        : 'bg-emerald-400'
                  }`}
                />
                <span
                  className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                    isRecoveringVoice
                      ? 'bg-amber-400'
                      : isDegraded
                        ? 'bg-rose-400'
                        : 'bg-emerald-400'
                  }`}
                />
              </span>
              <span
                className={`truncate text-xs font-semibold ${
                  isRecoveringVoice
                    ? 'text-amber-300'
                    : isDegraded
                      ? 'text-rose-300'
                      : 'text-emerald-300'
                }`}
              >
                {t('Voice trực tiếp')}
                {isRecoveringVoice ? (
                  <span data-testid="voice-recovery-status">
                    {' · '}
                    {t('Đang tự kết nối lại âm thanh...')}
                  </span>
                ) : connectedCount > 0 ? (
                  ' ' + t(`· đã kết nối ${connectedCount} người`)
                ) : connectingCount > 0 ? (
                  ' ' + t(`· Đang ghép nối (${connectingCount})...`)
                ) : failedCount > 0 || recoveryFailed ? (
                  ' ' + t('· Lỗi kết nối')
                ) : (
                  ' ' + t('· Sẵn sàng')
                )}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {!isDegraded && onReconnectVoice && (
                <button
                  type="button"
                  data-testid="voice-reconnect-btn"
                  title={t('Làm mới kết nối âm thanh Voice 1 chạm')}
                  onClick={() => {
                    void unlockPlatformAudio();
                    onReconnectVoice();
                  }}
                  className="inline-flex min-h-[30px] min-w-[34px] cursor-pointer touch-manipulation items-center justify-center gap-1 rounded-lg border border-slate-700/90 bg-slate-900/90 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-200"
                >
                  <RefreshCw
                    className={`h-3 w-3 text-emerald-400 ${isRecoveringVoice ? 'animate-spin' : ''}`}
                  />
                  <span className="@max-[420px]:sr-only">{t('Kết nối lại Voice')}</span>
                </button>
              )}

              <button
                type="button"
                data-testid="voice-leave-btn"
                onClick={onLeaveVoice}
                className="inline-flex min-h-[30px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/25"
              >
                <PhoneOff className="h-3.5 w-3.5" />
                <span>{t('Rời Voice')}</span>
              </button>
            </div>
          </div>

          {isDegraded && (
            <div
              role="status"
              data-testid="voice-degraded-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  {t('Âm thanh Voice bị gián đoạn — hãy bấm Kết nối lại Voice để khôi phục ngay.')}
                </span>
              </div>
              {onReconnectVoice && (
                <button
                  type="button"
                  data-testid="voice-reconnect-btn"
                  onClick={() => {
                    void unlockPlatformAudio();
                    onReconnectVoice();
                  }}
                  className="inline-flex min-h-[36px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-amber-400"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{t('Kết nối lại Voice')}</span>
                </button>
              )}
            </div>
          )}
        </>
      )}

      <div data-testid="voice-primary-row" className={inVoice
        ? `grid gap-1.5 ${onToggleVoiceDsp ? 'grid-cols-3' : 'grid-cols-2'}`
        : 'flex flex-nowrap items-center gap-1.5'}>
        {!inVoice ? (
          <button
            type="button"
            data-testid="voice-join-btn"
            disabled={isJoining}
            onClick={() => {
              void unlockPlatformAudio();
              onJoinVoice();
            }}
            className="inline-flex min-h-[38px] sm:min-h-[34px] min-w-0 flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 px-2 py-1.5 sm:px-3 text-xs font-semibold text-white shadow-sm shadow-emerald-500/20 transition hover:from-emerald-400 hover:to-teal-500 disabled:opacity-60"
          >
            <PhoneCall className="h-4 w-4" />
            <span className="truncate">{isJoining ? t('Đang kết nối micro...') : t('Tham gia Voice Chat')}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              data-testid="voice-mute-btn"
              aria-pressed={isMuted}
              onClick={onToggleMute}
              className={`inline-flex min-w-0 min-h-[36px] cursor-pointer touch-manipulation items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-1 py-1 sm:min-h-[32px] text-[11px] font-semibold transition @max-[290px]:[&>svg]:hidden ${
                isMuted
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                  : 'border-slate-700/90 bg-slate-900 text-slate-100 hover:border-slate-600'
              }`}
            >
              {isMuted ? (
                <>
                  <MicOff className="h-3.5 w-3.5 text-amber-400" />
                  <span className="truncate">{t('Đã tắt Mic')}</span>
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="truncate">{t('Mic đang bật')}</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="voice-deafen-btn"
              aria-pressed={isDeafened}
              onClick={onToggleDeafen}
              className={`inline-flex min-w-0 min-h-[36px] cursor-pointer touch-manipulation items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-1 py-1 sm:min-h-[32px] text-[11px] font-semibold transition @max-[290px]:[&>svg]:hidden ${
                isDeafened
                  ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                  : 'border-slate-700/90 bg-slate-900 text-slate-100 hover:border-slate-600'
              }`}
            >
              {isDeafened ? (
                <>
                  <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                  <span className="truncate">{t('Đã tắt loa Voice')}</span>
                </>
              ) : (
                <>
                  <Headphones className="h-3.5 w-3.5 text-indigo-400" />
                  <span className="truncate">Nghe Voice</span>
                </>
              )}
            </button>
          </>
        )}
        {dspButton}
      </div>
      {inVoice && onToggleVoiceDsp && (
        <div className="flex items-center justify-between px-0.5 text-[11px] leading-tight text-slate-400">
          <span data-testid="voice-dsp-status" className="truncate text-slate-300 tabular-nums">
            {!voiceDspEnabled ? t('Đã tắt khử ồn') : voiceDspMode !== 'wasm-worklet'
              ? t('Mic gốc') : <>Rust WASM{voiceDspTelemetry && (
                <> · {t('Khử ồn')} {Math.abs(voiceDspTelemetry.reductionDb).toFixed(0)} dB · AGC {voiceDspTelemetry.gainDb.toFixed(0)} dB</>
              )}</>}
          </span>
        </div>
      )}

      {/* Friendly Vietnamese Microphone Error Banner */}
      {errorMessage && (
        <div
          role="alert"
          data-testid="voice-error-banner"
          className="flex items-start justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span>{t(errorMessage)}</span>
          </div>
          <button
            type="button"
            aria-label={t('Đóng thông báo lỗi micro')}
            onClick={onClearError}
            className="cursor-pointer text-rose-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Voice-Chat Meeting Notes & Room-Wide Privacy Strip */}
      <div className="contents xl:[&>div]:flex-row xl:[&>div]:flex-wrap xl:[&>div>div:first-child]:flex-auto xl:[&>div>div:not(:first-child)]:w-full">{meetingNotesSlot}</div>

      {/* Independent Voice Volume Slider & Auto-Ducking Toggle */}
      <div data-testid="voice-mixer-row" className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-t border-slate-800/80 pt-1.5 sm:flex-nowrap">
        <div className="flex min-w-[130px] flex-1 items-center gap-1.5 text-[11px] text-slate-300">
          <Volume2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span className="hidden shrink-0 text-slate-400 @min-[380px]:inline">{t('Âm lượng Voice')}</span>
          <input
            type="range"
            data-testid="voice-volume-slider"
            aria-label={t('Âm lượng Voice Chat')}
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            onChange={(e) => onChangeVoiceVolume(Number(e.target.value) / 100)}
            className="nnc-touch-range h-1.5 min-w-[64px] flex-1 cursor-pointer touch-manipulation accent-indigo-500"
          />
          <span className="w-8 shrink-0 text-right font-mono text-[11px] text-slate-300">
            {volumePercent}%
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 lg:gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={autoDuckEnabled}
            data-testid="auto-duck-toggle"
            onClick={onToggleAutoDuck}
            className="inline-flex min-h-[30px] cursor-pointer touch-manipulation items-center gap-1.5 py-0.5 text-[11px] text-slate-300 transition hover:text-white"
          >
            <span
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                autoDuckEnabled ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
                  autoDuckEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
            {/* The status covers the label instead of sitting beside it, so the row never moves while people talk. */}
            <span className="relative whitespace-nowrap">
              <span className={isDuckingActive ? 'opacity-0' : undefined}>{t('Tự giảm nhạc khi nói')}</span>
              {isDuckingActive && (
                <span className="absolute inset-y-0 left-0 font-medium text-emerald-300">{t('Đang giảm nhạc')}</span>
              )}
            </span>
          </button>

          {/* Smart Live Browser Tab Audio Share UI (Desktop getDisplayMedia vs Mobile Info Note) */}
          {!hideTabShareButton && showDesktopTabShareButton && (
            <TabShareButton {...{ isSharingLocalTab, isStartingShare, onStartTabShare, onStopTabShare }} />
          )}
        </div>

      </div>
      {!showDesktopTabShareButton && (
        <details data-testid="mobile-tab-audio-note" className="text-[11px] leading-relaxed text-slate-400">
          <summary className="cursor-pointer touch-manipulation py-0.5">{t('Nghe âm thanh Tab trên điện thoại')}</summary>
          {t('Trên điện thoại, bạn vẫn nghe trực tiếp âm thanh Tab phát từ máy tính, dán mọi link nhạc YouTube/SoundCloud/MP3, tải file nhạc & Voice/Text chat.')}
        </details>
      )}

      {/* Tab Audio Share Active Banner */}
      {(isSharingLocalTab || isReceivingRemoteTab || activeStreamerName) && (
        <div
          data-testid="tab-audio-status"
          className="flex items-center gap-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs text-indigo-200"
        >
          <Radio className="h-3.5 w-3.5 shrink-0 animate-pulse text-indigo-400" />
          <span className="truncate">
            {isSharingLocalTab
              ? t(`Bạn đang phát trực tiếp: ${activeStreamTitle ?? 'Âm thanh Tab'}`)
              : t(`Đang nghe Tab trực tiếp từ ${activeStreamerName ?? 'bạn cùng phòng'}`)}
          </span>
        </div>
      )}

      {/* Tab Audio Missing Checkbox Hint */}
      {tabHintMessage && (
        <div
          role="alert"
          data-testid="tab-audio-hint"
          className="flex items-start justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>{tabHintMessage}</span>
          </div>
          <button
            type="button"
            aria-label={t('Đóng hướng dẫn chia sẻ Tab')}
            onClick={onClearTabHint}
            className="cursor-pointer text-amber-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}

export default VoiceChatBar;
