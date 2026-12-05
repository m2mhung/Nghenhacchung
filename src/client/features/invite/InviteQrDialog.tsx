import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, QrCode as QrIcon, Share2, X } from 'lucide-react';
import { QrCode } from './QrCode';

export function buildInviteUrl(roomId: string, origin: string = window.location.origin): string {
  return `${origin}/?room=${encodeURIComponent(roomId)}`;
}

export interface InviteQrButtonProps {
  roomId: string;
  roomName?: string;
  className?: string;
}

/** Header button that opens a big "scan to join" QR for the current room. */
export function InviteQrButton({ roomId, roomName, className = '' }: InviteQrButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="invite-qr-btn"
        onClick={() => setOpen(true)}
        title="Mã QR để bạn bè quét vào phòng"
        className={`inline-flex min-h-[44px] cursor-pointer touch-manipulation items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-indigo-500/40 hover:text-slate-100 sm:min-h-[36px] ${className}`.trim()}
      >
        <QrIcon className="h-3.5 w-3.5 text-indigo-400" />
        <span>Mã QR</span>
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
  const [copied, setCopied] = useState(false);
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
    try {
      await navigator.clipboard?.writeText(url);
    } catch {
      // clipboard may be blocked; the link is still shown for manual copy
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  };

  const share = async () => {
    try {
      await navigator.share({
        title: 'Nghe Nhạc Chung',
        text: `Vào phòng ${roomName ? `"${roomName}" ` : ''}nghe nhạc cùng mình nhé!`,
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
          aria-label="Đóng"
          data-testid="invite-qr-close"
          onClick={onClose}
          className="absolute right-3 top-3 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>

        <h2 id="invite-qr-title" className="pr-10 text-base font-semibold text-white">
          Quét để vào phòng
        </h2>
        <p className="mt-0.5 text-xs text-slate-400">
          Mở camera điện thoại, hướng vào mã — bấm vào link hiện ra là vào phòng ngay.
        </p>

        <div className="mx-auto mt-4 w-fit rounded-2xl p-3 shadow-inner" style={{ backgroundColor: '#ffffff' }}>
          <QrCode value={url} size={232} title={`Mã QR vào phòng ${roomId}`} />
        </div>

        <div className="mt-3 text-center">
          <span className="text-[11px] uppercase tracking-wider text-slate-500">Mã phòng</span>
          <p
            data-testid="invite-qr-room-code"
            className="break-all font-mono text-2xl font-bold tracking-wider text-amber-300"
          >
            {roomId}
          </p>
          <p className="mt-1 break-all text-[11px] text-slate-500">{url}</p>
        </div>

        <div className={`mt-4 grid gap-2 ${canShare ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <button
            type="button"
            data-testid="invite-qr-copy"
            onClick={copy}
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 text-sm font-medium text-slate-100 transition hover:bg-slate-700"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Đã sao chép' : 'Sao chép link'}
          </button>
          {canShare && (
            <button
              type="button"
              data-testid="invite-qr-share"
              onClick={share}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 text-sm font-semibold text-white transition hover:bg-indigo-500"
            >
              <Share2 className="h-4 w-4" />
              Chia sẻ
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
