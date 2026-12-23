import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n/index.js';
import type { useRoomVideoMesh } from './useRoomVideoMesh.js';
import { computeCameraEncodingProfile, computeScreenEncodingProfile } from './videoBitrateLadder.js';

export type StudioVideo = ReturnType<typeof useRoomVideoMesh> & {
  self?: string;
  speakers: ReadonlySet<string>;
  pin: string | null;
  setPin: (id: string | null) => void;
};
type Props = { video: StudioVideo; board?: boolean };
const pill = 'shrink-0 rounded-lg bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 aria-pressed:bg-emerald-700 disabled:opacity-50';

export function VideoControls({ video: v, board }: Props) {
  const [dismissed, dismiss] = useState<string | null>(null);
  useEffect(() => { if (!v.error) dismiss(null); }, [v.error]);
  const camera = !!v.localCameraStream;
  const sharing = !!v.localScreenStream;
  const share = t(sharing ? 'Dừng chia sẻ' : 'Chia sẻ màn hình');
  const detail = v.screenMode === 'detail';
  return <>
    <span className={board ? "flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto" : "contents"} onClickCapture={() => dismiss(null)}>
      <button className={pill} data-testid={board ? 'whiteboard-toggle-camera-btn' : 'toggle-camera-btn'}
        aria-label="Camera" aria-pressed={camera} onClick={() => void v.toggleCamera()}>
        📷{!board && ' Camera'} {v.activeCameraCount > 0 && <strong>{v.activeCameraCount}</strong>}
      </button>
      {camera && <button className={pill + " flex-none"} title={t('Đổi cam')} data-testid="flip-camera-btn" aria-label={t('Đổi cam')}
        onClick={() => void v.flipCamera()}>🔄{!board && <span className="sr-only">{t('Đổi cam')}</span>}</button>}
      {(!board || v.canShareScreen || sharing) && <button className={pill} disabled={!v.canShareScreen && !sharing}
        data-testid={board ? 'whiteboard-toggle-screen-btn' : 'toggle-screen-share-btn'}
        aria-label={share} aria-pressed={sharing} onClick={() => void v.toggleScreenShare()}>
        {sharing ? '⏹️' : '🖥️'} {!board && share}
      </button>}
      {sharing && <button className={pill + " flex-none"} data-testid="screen-share-mode-toggle"
        onClick={() => v.setScreenShareMode(detail ? 'motion' : 'detail')}>
        {detail ? '📄 ' + t('Rõ chữ (15fps)') : '🎬 ' + t('Mượt (30fps)')}
      </button>}
    </span>
    {v.error && dismissed !== v.error && <span role="alert" className="flex items-center justify-between gap-2 text-xs text-rose-300" data-testid="video-error-banner">
      {t(v.error)} <button aria-label={t('Đóng')} onClick={() => dismiss(v.error)}>×</button>
    </span>}
  </>;
}

function Feed({ stream, id, self, large }: {
  stream?: MediaStream | null; id: string; self: boolean; large?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.srcObject = stream ?? null;
    let visible = true;
    const sync = () => {
      if (!stream || !visible || document.visibilityState === 'hidden') el.pause();
      else void el.play()?.catch(() => {});
    };
    const observer = typeof IntersectionObserver !== 'undefined' && new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    if (observer) observer.observe(el);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      if (observer) observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      el.pause();
      el.srcObject = null;
    };
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={self} data-testid={id} data-camera-self={self}
    className={large ? 'max-h-[38vh] w-full bg-slate-950 object-contain lg:max-h-[42vh]' : 'h-full w-full object-cover'} />;
}

export function VideoStageDock({ video: v, board }: Props) {
  const [collapsed, collapse] = useState(false);
  const [preview, expand] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const { cameras, screenShare } = v.videoState;
  const pin = v.pin ? cameras[v.pin] : null;
  const screen = pin ? null : screenShare;
  const cameraStream = (id: string) => id === v.self ? v.localCameraStream : v.remoteCameraStreams[id];
  if (!v.activeCameraCount && !screenShare) return null;
  const summary = [v.activeCameraCount ? '📷 ' + v.activeCameraCount + ' Camera' : '',
    screenShare ? '🖥️ ' + screenShare.presenterName + ' ' + t('đang chia sẻ màn hình') : ''].filter(Boolean).join(' · ');
  const tier = screen ? computeScreenEncodingProfile(screen.mode, 0) : computeCameraEncodingProfile(v.activeCameraCount, !!pin);
  const compact = board && !preview;
  return <section data-testid={board ? 'whiteboard-video-strip' : 'video-stage-dock'}
    className="min-w-0 shrink-0 rounded-xl bg-slate-900 text-xs text-white">
    {collapsed ? <button data-testid="video-collapsed-bar" className="flex h-9 w-full items-center justify-between gap-2 px-3"
      onClick={() => collapse(false)}><span className="truncate">{board ? '📷 / 🖥️' : summary}</span>{t('Mở rộng')}</button> :
      <>
        <div className="flex h-9 items-center gap-2 px-2">
          <span className="min-w-0 flex-1 truncate">{pin ? '📌 ' + pin.nickname : summary}</span>
          <span className="shrink-0 text-[11px] text-indigo-200" data-testid="video-bitrate-tier-badge">{t(tier.tierLabel)}</span>
          {(screen || pin) && <>
            {board && <button className={pill} onClick={() => expand(!preview)}>{t(preview ? 'Thu nhỏ' : 'Mở rộng')}</button>}
            <button data-testid="video-fullscreen-btn" className={pill} aria-label={t('Toàn màn hình')}
              onClick={() => void stage.current?.requestFullscreen?.().catch(() => {})}>⛶</button>
          </>}
          <button className={pill} data-testid="video-collapse-btn" aria-label={t('Thu gọn video')}
            onClick={() => collapse(true)}>⌃ <span className="hidden xl:inline">{t('Thu gọn video')}</span></button>
        </div>
        <div className={compact ? 'flex min-w-0 gap-1 overflow-x-auto' : ''}>
          {(screen || pin) && <div ref={stage} className={'grid place-items-center overflow-hidden bg-slate-950 fullscreen:h-screen fullscreen:w-screen fullscreen:[&>video]:h-full fullscreen:[&>video]:max-h-none ' +
            (compact ? 'h-20 w-36 shrink-0 [&>video]:h-20' : '')}>
            <Feed large self={(screen?.presenterSocketId ?? pin?.socketId) === v.self}
              id={screen ? 'screen-share-video' : 'pinned-camera-video'}
              stream={screen ? (screen.presenterSocketId === v.self ? v.localScreenStream : v.remoteScreenStream?.stream) : cameraStream(pin!.socketId)} />
          </div>}
          {!!v.activeCameraCount && <div className="flex min-w-0 gap-2 overflow-x-auto p-1">
            {Object.values(cameras).map(({ socketId, nickname }) =>
              <button key={socketId} data-testid="video-pin-btn" aria-label={t(pin?.socketId === socketId ? 'Bỏ ghim' : 'Ghim') + ' ' + nickname}
                aria-pressed={pin?.socketId === socketId} onClick={() => v.setPin(pin?.socketId === socketId ? null : socketId)}
                className={'relative h-[72px] w-32 shrink-0 overflow-hidden rounded-lg bg-slate-950 lg:h-[81px] lg:w-36 ' +
                  (v.speakers.has(socketId) ? 'ring-2 ring-emerald-400' : 'aria-pressed:ring-2 aria-pressed:ring-indigo-400')}>
                <Feed id={'camera-tile-' + socketId} self={socketId === v.self} stream={cameraStream(socketId)} />
                <span className="absolute inset-x-1 bottom-1 truncate rounded bg-black/70 px-1 text-left">📌 {nickname}</span>
              </button>)}
          </div>}
        </div>
      </>}
  </section>;
}
