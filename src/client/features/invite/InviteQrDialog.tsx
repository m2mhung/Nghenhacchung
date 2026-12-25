import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, QrCode as QrIcon, Share2, X } from 'lucide-react';
import { QrCode } from './QrCode';

import { t } from '../../i18n/index.js';
import { copyText } from '../../lib/copyText.js';
export function buildInviteUrl(roomId: string, origin: string = window.location.origin): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/${encodeURIComponent(roomId)}`;
}

export interface InviteQrButtonProps {
  roomId: string;
  roomName?: string;
  className?: string;
  /** Icon-only square button (phone header). */
  compact?: boolean;
}

/** Header button that opens a big "scan to join" QR for the current room. */
export function InviteQrButton({ roomId, roomName, className = '', compact = false }: InviteQrButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid={compact ? 'invite-qr-btn-compact' : 'invite-qr-btn'}
        onClick={() => setOpen(true)}
        title={t('Mã QR để bạn bè quét vào phòng')}
        aria-label={compact ? t('Mã QR') : undefined}
        className={
          compact
            ? `inline-flex h-10 w-10 cursor-pointer touch-manipulation items-center justify-center rounded-xl border border-slate-800 bg-slate-900/90 text-indigo-300 transition hover:border-indigo-500/40 ${className}`.trim()
            : `inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/40 hover:text-slate-100 sm:min-h-[36px] ${className}`.trim()
        }
      >
        <QrIcon className={compact ? 'h-4 w-4' : 'h-3.5 w-3.5 text-indigo-400'} />
        {!compact && <span>{t('Mã QR')}</span>}
      </button>
      {open && <InviteQrDialog roomId={roomId} roomName={roomName} onClose={() => setOpen(false)} />}
    </>
  );
}

export interface InviteQrDialogProps {
  roomId: string;
  roomName?: string;
  onClose: () => void;
}

export function InviteQrDialog({ roomId, roomName, onClose }: InviteQrDialogProps) {
  const url = buildInviteUrl(roomId);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copied = copyState === 'copied';
  const closeRef = useRef<HTMLButtonElement>(null);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = async () => {
    setCopyState((await copyText(url)) ? 'copied' : 'failed');
    window.setTimeout(() => setCopyState('idle'), 2600);
  };

  const share = async () => {
    try {
      await navigator.share({
        title: t('Nghe Nhạc Chung'),
        text: roomName
          ? t('Vào phòng "{name}" nghe nhạc cùng mình nhé!', { name: roomName })
          : t('Vào phòng nghe nhạc cùng mình nhé!'),
        url,
      });
    } catch {
      // user cancelled
    }
  };

  // Portal to <body>: the room header uses backdrop-blur, which would otherwise
  // trap this `fixed` overlay inside the header box.
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-qr-title"
        data-testid="invite-qr-dialog"
        className="relative w-full max-w-sm rounded-3xl border border-slate-800 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-slate-100 shadow-2xl shadow-black/60"
      >
        <button
          ref={closeRef}
          type="button"
          aria-label={t('Đóng')}
          data-testid="invite-qr-close"
          onClick={onClose}
          className="absolute right-3 top-3 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>

        <h2 id="invite-qr-title" className="pr-10 text-base font-semibold text-white">{t('Quét để vào phòng')}</h2>
        <p className="mt-0.5 text-xs text-slate-400">{t('Mở camera điện thoại, hướng vào mã — bấm vào link hiện ra là vào phòng ngay.')}</p>

        <div className="mx-auto mt-4 w-fit rounded-2xl p-3 shadow-inner" style={{ backgroundColor: '#ffffff' }}>
          <QrCode value={url} size={232} title={t(`Mã QR vào phòng ${roomId}`)} />
        </div>

        <div className="mt-3 text-center">
          <span className="text-[11px] uppercase tracking-wider text-slate-500">{t('Mã phòng')}</span>
          <p
            data-testid="invite-qr-room-code"
            className="break-all font-mono text-2xl font-bold tracking-wider text-amber-300"
          >
            {roomId}
          </p>
          <p className="mt-1 break-all text-[11px] text-slate-500 select-all">{url}</p>
        </div>

        <div className={`mt-4 grid gap-2 ${canShare ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <button
            type="button"
            data-testid="invite-qr-copy"
            onClick={copy}
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 text-sm font-medium text-slate-100 transition hover:bg-slate-700"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {t(copied ? 'Đã sao chép' : copyState === 'failed' ? 'Không thể sao chép' : 'Sao chép link')}
          </button>
          {canShare && (
            <button
              type="button"
              data-testid="invite-qr-share"
              onClick={share}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 text-sm font-semibold text-white transition hover:bg-indigo-500"
            >
              <Share2 className="h-4 w-4" />
              {t('Chia sẻ')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
