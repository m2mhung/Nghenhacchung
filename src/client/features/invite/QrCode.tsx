import React, { useMemo } from 'react';
import qrcode from 'qrcode-generator';

import { t } from '../../i18n/index.js';
export interface QrCodeProps {
  value: string;
  /** Rendered size in CSS pixels. */
  size?: number;
  /** Quiet zone, in modules. The QR spec asks for 4; 2 is fine on a white card. */
  margin?: number;
  className?: string;
  title?: string;
}

/** Build one SVG path ("M x y h1 v1 h-1 z" per dark module run) for a QR value. */
export function buildQrPath(value: string): { count: number; path: string } {
  const qr = qrcode(0, 'L');
  qr.addData(value, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row += 1) {
    let col = 0;
    while (col < count) {
      if (!qr.isDark(row, col)) {
        col += 1;
        continue;
      }
      const start = col;
      while (col < count && qr.isDark(row, col)) col += 1;
      path += `M${start} ${row}h${col - start}v1h-${col - start}z`;
    }
  }
  return { count, path };
}

/**
 * Locally generated QR code (no network). Always black on white so phone
 * cameras can read it whatever theme is active.
 */
export function QrCode({ value, size = 232, margin = 2, className = '', title }: QrCodeProps) {
  const { count, path } = useMemo(() => buildQrPath(value), [value]);
  const box = count + margin * 2;
  return (
    <svg
      role="img"
      aria-label={title ?? t('Mã QR')}
      data-testid="qr-code"
      data-qr-value={value}
      width={size}
      height={size}
      viewBox={`${-margin} ${-margin} ${box} ${box}`}
      shapeRendering="crispEdges"
      className={className}
      style={{ background: '#ffffff', display: 'block' }}
    >
      <rect x={-margin} y={-margin} width={box} height={box} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
