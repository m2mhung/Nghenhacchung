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
  meetingNotesSlot?: React.ReactNode;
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
  meetingNotesSlot,
}: VoiceChatBarProps): React.ReactElement {
  const capabilities = platformCapabilities ?? detectPlatformCapabilities();
  const showDesktopTabShareButton = capabilities.canCaptureTabAudio || isSharingLocalTab;
  const peerStatusEntries = Object.entries(peerStatuses);
  const connectingCount = peerStatusEntries.filter(([, s]) => s === 'connecting').length;
  const failedCount = peerStatusEntries.filter(([, s]) => s === 'failed').length;
  const isDegraded = inVoice && Boolean(recoveryFailed || failedCount > 0 || errorMessage);
  const volumePercent = Math.round(voiceVolume * 100);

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
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-slate-800/90 bg-slate-950/65 p-2.5 sm:p-3 lg:gap-1.5 lg:p-2"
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

      {onToggleVoiceDsp && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" data-testid="voice-dsp-toggle-btn" aria-pressed={voiceDspEnabled}
            onClick={onToggleVoiceDsp}
            className="rounded-lg border border-slate-700 min-h-[44px] px-2.5 py-1.5 sm:min-h-[34px] font-medium text-slate-300 aria-pressed:border-teal-500/60 aria-pressed:bg-teal-500/10 aria-pressed:text-teal-200">
            ✨ {t('Khử ồn & Cân bằng giọng')}
          </button>
          {inVoice && <span data-testid="voice-dsp-status" className="text-slate-300 tabular-nums">
            {!voiceDspEnabled ? t('Đã tắt khử ồn') : voiceDspMode !== 'wasm-worklet'
              ? t('Mic gốc') : <>Rust WASM{voiceDspTelemetry && (
                <> · {t('Khử ồn')} {Math.abs(voiceDspTelemetry.reductionDb).toFixed(0)} dB · AGC {voiceDspTelemetry.gainDb.toFixed(0)} dB</>
              )}</>}
          </span>}
        </div>
      )}

      {/* Primary Voice Join / Active Controls Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 lg:gap-1">
        {!inVoice ? (
          <button
            type="button"
            data-testid="voice-join-btn"
            disabled={isJoining}
            onClick={() => {
              void unlockPlatformAudio();
              onJoinVoice();
            }}
            className="inline-flex min-h-[44px] flex-1 cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3.5 py-2.5 text-xs font-semibold text-white shadow-md shadow-emerald-500/20 transition hover:from-emerald-400 hover:to-teal-500 disabled:opacity-60"
          >
            <PhoneCall className="h-4 w-4" />
            <span>{isJoining ? t('Đang kết nối micro...') : 'Tham gia Voice Chat'}</span>
          </button>
        ) : (
          <div className="flex w-full flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 lg:gap-1">
              <div className="flex items-center gap-2">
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
                  className={`text-xs font-semibold ${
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
                    t(` · ${connectedCount} peer đã kết nối`)
                  ) : connectingCount > 0 ? (
                    t(` · Đang ghép nối (${connectingCount})...`)
                  ) : failedCount > 0 || recoveryFailed ? (
                    t(' · Lỗi kết nối P2P')
                  ) : (
                    t(' · Sẵn sàng')
                  )}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {!isDegraded && onReconnectVoice && (
                  <button
                    type="button"
                    data-testid="voice-reconnect-btn"
                    title={t('Làm mới kết nối âm thanh Voice 1 chạm')}
                    onClick={() => {
                      void unlockPlatformAudio();
                      onReconnectVoice();
                    }}
                    className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-900/90 px-2.5 py-1.5 lg:px-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-200 sm:min-h-[34px]"
                  >
                    <RefreshCw
                      className={`h-3 w-3 text-emerald-400 ${isRecoveringVoice ? 'animate-spin' : ''}`}
                    />
                    <span>{t('Kết nối lại Voice')}</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="voice-leave-btn"
                  onClick={onLeaveVoice}
                  className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 lg:px-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/25 sm:min-h-[34px]"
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

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="voice-mute-btn"
                aria-pressed={isMuted}
                onClick={onToggleMute}
                className={`inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 sm:min-h-[34px] text-xs font-semibold transition ${
                  isMuted
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                    : 'border-slate-700/90 bg-slate-900 text-slate-100 hover:border-slate-600'
                }`}
              >
                {isMuted ? (
                  <>
                    <MicOff className="h-3.5 w-3.5 text-amber-400" />
                    <span>{t('Đã tắt Mic')}</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{t('Mic đang bật')}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="voice-deafen-btn"
                aria-pressed={isDeafened}
                onClick={onToggleDeafen}
                className={`inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 sm:min-h-[34px] text-xs font-semibold transition ${
                  isDeafened
                    ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                    : 'border-slate-700/90 bg-slate-900 text-slate-100 hover:border-slate-600'
                }`}
              >
                {isDeafened ? (
                  <>
                    <VolumeX className="h-3.5 w-3.5 text-rose-400" />
                    <span>{t('Đã tắt loa Voice')}</span>
                  </>
                ) : (
                  <>
                    <Headphones className="h-3.5 w-3.5 text-indigo-400" />
                    <span>Nghe Voice</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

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
      <div className="flex flex-col gap-2 border-t border-slate-800/80 pt-2.5">
        <div className="flex items-center gap-2.5 text-xs text-slate-300">
          <Volume2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span className="shrink-0 text-slate-400">{t('Âm lượng Voice')}</span>
          <input
            type="range"
            data-testid="voice-volume-slider"
            aria-label={t('Âm lượng Voice Chat')}
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            onChange={(e) => onChangeVoiceVolume(Number(e.target.value) / 100)}
            className="nnc-touch-range h-1.5 min-w-0 flex-1 cursor-pointer touch-manipulation accent-indigo-500"
          />
          <span className="w-9 text-right font-mono text-[11px] text-slate-300">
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
            className="inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-2 py-1.5 text-xs text-slate-300 lg:gap-1 lg:text-[11px] transition hover:text-white sm:min-h-[34px]"
          >
            <span
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition ${
                autoDuckEnabled ? 'bg-emerald-500' : 'bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
                  autoDuckEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
            <span>{t('Tự giảm nhạc khi nói')}</span>
            {isDuckingActive && (
              <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">{t('Đang giảm nhạc')}</span>
            )}
          </button>

          {/* Smart Live Browser Tab Audio Share UI (Desktop getDisplayMedia vs Mobile Info Note) */}
          {showDesktopTabShareButton && (
            <button
              type="button"
              data-testid="share-tab-audio-btn"
              data-sharing={isSharingLocalTab ? 'true' : 'false'}
              disabled={isStartingShare}
              onClick={isSharingLocalTab ? onStopTabShare : onStartTabShare}
              className={`inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-lg border px-2.5 py-1.5 lg:px-1.5 lg:text-[11px] text-xs font-semibold transition disabled:opacity-60 sm:min-h-[34px] ${
                isSharingLocalTab
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20'
              }`}
            >
              {isSharingLocalTab ? (
                <>
                  <Square className="h-3 w-3 fill-current" />
                  <span>{t('Dừng chia sẻ Tab')}</span>
                </>
              ) : (
                <>
                  <ScreenShare className="h-3.5 w-3.5" />
                  <span>{isStartingShare ? t('Đang chọn Tab...') : t('Chia sẻ âm thanh Tab')}</span>
                </>
              )}
            </button>
          )}
        </div>

        {!showDesktopTabShareButton && (
          <p
            data-testid="mobile-tab-audio-note"
            className="rounded-xl border border-indigo-500/25 bg-indigo-500/10 px-3 py-2 text-[11px] leading-relaxed text-slate-300"
          >{t('Trên điện thoại, bạn vẫn nghe trực tiếp âm thanh Tab phát từ máy tính, dán mọi link nhạc YouTube/SoundCloud/MP3, tải file nhạc & Voice/Text chat.')}</p>
        )}
      </div>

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
