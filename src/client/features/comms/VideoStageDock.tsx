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
        <span aria-hidden="true">📷</span>{!board && <span>Camera</span>} {v.activeCameraCount > 0 && <strong>{v.activeCameraCount}</strong>}
      </button>
      {camera && <button className={pill + " flex-none"} title={t('Đổi cam')} data-testid="flip-camera-btn" aria-label={t('Đổi cam')}
        onClick={() => void v.flipCamera()}>🔄{!board && <span className="sr-only">{t('Đổi cam')}</span>}</button>}
      {(!board || v.canShareScreen || sharing) && <button className={pill} disabled={!v.canShareScreen && !sharing}
        data-testid={board ? 'whiteboard-toggle-screen-btn' : 'toggle-screen-share-btn'}
        aria-label={share} title={share} aria-pressed={sharing} onClick={() => void v.toggleScreenShare()}>
        <span aria-hidden="true">{sharing ? '⏹️' : '🖥️'}</span>{!board && <span>{t(sharing ? 'Dừng' : 'Màn hình')}</span>}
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

function Feed({ stream, id, self, large, full }: {
  stream?: MediaStream | null; id: string; self: boolean; large?: boolean; full?: boolean;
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
    className={full ? 'h-full max-h-none w-full bg-slate-950 object-contain' : large ? 'max-h-[38vh] w-full bg-slate-950 object-contain lg:max-h-[42vh]' : 'h-full w-full object-cover'} />;
}

export type VideoZoomLevel = 1 | 2 | 3 | 4;
const ZOOM_LEVELS: readonly VideoZoomLevel[] = [1, 2, 3, 4];

function clampPan(x: number, y: number, zoom: VideoZoomLevel, el: HTMLElement | null) {
  if (!el || zoom === 1) return { x: 0, y: 0 };
  const limit = (value: number, size: number) => {
    const max = (zoom - 1) * size / 2;
    return Math.max(-max, Math.min(max, value));
  };
  return { x: limit(x, el.clientWidth || 320), y: limit(y, el.clientHeight || 180) };
}

export function VideoStageDock({ video: v, board }: Props) {
  const [collapsed, collapse] = useState(false);
  const [preview, expand] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const { cameras, screenShare } = v.videoState;
  const pin = v.pin ? cameras[v.pin] : null;
  const screen = pin ? null : screenShare;
  const cameraStream = (id: string) => id === v.self ? v.localCameraStream : v.remoteCameraStreams[id];
  const section = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState<VideoZoomLevel>(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isFullView, setFull] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const target = screen ? 'screen:' + screen.presenterSocketId : pin ? 'pin:' + pin.socketId : '';

  function selectZoom(level: VideoZoomLevel) {
    if (board && level > 1) expand(true);
    drag.current = null;
    setZoom(level);
    setPan(p => clampPan(p.x, p.y, level, stage.current));
  }

  React.useLayoutEffect(() => {
    drag.current = null;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    if (!target || collapsed) setFull(false);
  }, [target, collapsed]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // React's passive wheel listener cannot suppress browser zoom.
    function wheel(e: WheelEvent) {
      if (!(isFullView || e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      selectZoom(ZOOM_LEVELS[Math.max(0, Math.min(3, zoom - 1 - Math.sign(e.deltaY)))]);
    }
    el.addEventListener('wheel', wheel, { passive: false });
    const observer = typeof ResizeObserver !== 'undefined' && zoom > 1 && new ResizeObserver(() =>
      setPan(p => clampPan(p.x, p.y, zoom, el)));
    if (observer) observer.observe(el);
    return () => {
      el.removeEventListener('wheel', wheel);
      if (observer) observer.disconnect();
    };
  }, [target, collapsed, zoom, isFullView, board]);

  // Register before the whiteboard's window capture listener, even when Full opens later.
  React.useLayoutEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || stage.current?.dataset.fullView !== 'true') return;
      e.stopImmediatePropagation();
      setFull(false);
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, []);

  useEffect(() => {
    if (!isFullView) return;
    const root = section.current;
    function sync() {
      if (document.fullscreenElement !== root) setFull(false);
    }
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      if (root && document.fullscreenElement === root) void document.exitFullscreen?.()?.catch(() => {});
    };
  }, [isFullView]);

  function toggleFull() {
    setFull(!isFullView);
    if (isFullView) return;
    if (board) expand(true);
    void section.current?.requestFullscreen?.()?.catch(() => {});
  }

  if (!v.activeCameraCount && !screenShare) return null;
  const summary = [v.activeCameraCount ? '📷 ' + v.activeCameraCount + ' Camera' : '',
    screenShare ? '🖥️ ' + screenShare.presenterName + ' ' + t('đang chia sẻ màn hình') : ''].filter(Boolean).join(' · ');
  const tier = screen ? computeScreenEncodingProfile(screen.mode, 0) : computeCameraEncodingProfile(v.activeCameraCount, !!pin);
  const compact = board && !preview;
  return <section ref={section} data-testid={board ? 'whiteboard-video-strip' : 'video-stage-dock'}
    className={isFullView ? 'fixed inset-0 z-[95] flex h-[100dvh] w-[100vw] flex-col rounded-none bg-slate-950 text-xs text-white' :
      'min-w-0 shrink-0 rounded-xl bg-slate-900 text-xs text-white'}>
    {collapsed ? <button data-testid="video-collapsed-bar" className="flex h-9 w-full items-center justify-between gap-2 px-3"
      onClick={() => collapse(false)}><span className="truncate">{board ? '📷 / 🖥️' : summary}</span>{t('Mở rộng')}</button> :
      <>
        <div className="flex min-h-9 flex-wrap items-center gap-1.5 px-2 py-1">
          <span className="min-w-0 flex-1 truncate">{pin ? '📌 ' + pin.nickname : summary}</span>
          <span className="shrink-0 text-[11px] text-indigo-200" data-testid="video-bitrate-tier-badge">{t(tier.tierLabel)}</span>
          {(screen || pin) && <>
            {board && !isFullView && <button className={pill} onClick={() => expand(!preview)}>{t(preview ? 'Thu nhỏ' : 'Mở rộng')}</button>}
            <div data-testid="video-zoom-controls" className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-700 bg-slate-950/80 p-0.5">
              {ZOOM_LEVELS.map(level => <button key={level} type="button" data-testid={`video-zoom-${level}x`}
                aria-label={t('Phóng to') + ' ' + level + 'x'} aria-pressed={zoom === level} onClick={() => selectZoom(level)}
                className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800 aria-pressed:bg-indigo-600 aria-pressed:text-white">
                {level}x
              </button>)}
              <button type="button" data-testid="video-fullscreen-btn" aria-pressed={isFullView}
                className="cursor-pointer rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold hover:bg-slate-700 aria-pressed:bg-emerald-700"
                aria-label={t(isFullView ? 'Thoát toàn màn hình' : 'Toàn màn hình')} onClick={toggleFull}>
                {isFullView ? '✕ ' + t('Thoát Full') : '⛶ Full'}
              </button>
            </div>
          </>}
          <button className={pill} data-testid="video-collapse-btn" aria-label={t('Thu gọn video')}
            onClick={() => collapse(true)}>⌃ <span className="hidden xl:inline">{t('Thu gọn video')}</span></button>
        </div>
        <div className={isFullView ? 'flex min-h-0 flex-1 flex-col' : compact ? 'flex min-w-0 gap-1 overflow-x-auto' : ''}>
          {(screen || pin) && <div ref={stage} data-testid="video-zoom-viewport" data-zoom={zoom} data-full-view={isFullView}
            className={'relative grid place-items-center overflow-hidden bg-slate-950 select-none ' +
              (zoom > 1 ? 'cursor-grab active:cursor-grabbing touch-none ' : 'cursor-zoom-in ') +
              (isFullView ? 'min-h-0 w-full flex-1 grid-rows-1' : compact ? 'h-20 w-36 shrink-0 grid-rows-1 [&_video]:h-20' : '')}
            onDoubleClick={e => { if (!(e.target as Element).closest('button')) selectZoom(zoom === 1 ? 2 : 1); }}
            onPointerDown={e => {
              if (zoom === 1 || e.button !== 0 || e.isPrimary === false || (e.target as Element).closest('button')) return;
              drag.current = { id: e.pointerId, x: pan.x - e.clientX, y: pan.y - e.clientY };
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={e => {
              const d = drag.current;
              if (d && d.id === e.pointerId) setPan(clampPan(d.x + e.clientX, d.y + e.clientY, zoom, stage.current));
            }}
            onPointerUp={e => { if (drag.current?.id === e.pointerId) drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}
            onLostPointerCapture={() => { drag.current = null; }}>
            <div data-testid="video-zoom-content" className="flex h-full w-full min-w-0 items-center justify-center will-change-transform"
              style={{ transform: `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0) scale(${zoom})`, transformOrigin: 'center center' }}>
              <Feed large={!isFullView} full={isFullView} self={(screen?.presenterSocketId ?? pin?.socketId) === v.self}
              id={screen ? 'screen-share-video' : 'pinned-camera-video'}
              stream={screen ? (screen.presenterSocketId === v.self ? v.localScreenStream : v.remoteScreenStream?.stream) : cameraStream(pin!.socketId)} />
            </div>
            {zoom > 1 && <button type="button" data-testid="video-zoom-reset-pill" onClick={() => selectZoom(1)}
              className="absolute right-2 bottom-2 z-10 cursor-pointer rounded-full border border-slate-700 bg-slate-950/85 px-2.5 py-1 text-[11px] font-semibold shadow-lg">
              {zoom}x · {t('Đặt lại 1x')}
            </button>}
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
