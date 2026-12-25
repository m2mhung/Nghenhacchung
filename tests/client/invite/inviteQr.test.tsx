import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  InviteQrButton,
  buildInviteUrl,
  buildQrPath,
} from '../../../src/client/features/invite';

describe('invite QR (Mã QR vào phòng)', () => {
  it('builds ultra-short /<roomId> invite links and strips trailing origin slashes', () => {
    expect(buildInviteUrl('r-7k2', 'https://nghenhacchung.vercel.app')).toBe(
      'https://nghenhacchung.vercel.app/r-7k2'
    );
    expect(buildInviteUrl('r-7k2', 'https://nghenhacchung.vercel.app///')).toBe(
      'https://nghenhacchung.vercel.app/r-7k2'
    );
    expect(buildInviteUrl('phong-ab12cd', 'https://nghenhacchung.vercel.app')).toBe(
      'https://nghenhacchung.vercel.app/phong-ab12cd'
    );
  });

  it('produces a valid, sparser QR matrix (ECC level L) for short /r-7k2 URLs than legacy /?room=phong-ab12cd', () => {
    const shortLocal = buildQrPath('http://localhost:3000/r-7k2');
    const legacyLocal = buildQrPath('http://localhost:3000/?room=phong-ab12cd');
    expect(shortLocal.count).toBeGreaterThanOrEqual(21);
    expect((shortLocal.count - 17) % 4).toBe(0); // QR versions are 17 + 4n modules wide
    expect(shortLocal.count).toBeLessThan(legacyLocal.count);
    // Top-left finder pattern starts with a 7-module dark run on row 0.
    expect(shortLocal.path.startsWith('M0 0h7v1h-7z')).toBe(true);

    const shortProd = buildQrPath('https://nghenhacchung-app.vercel.app/r-7k2');
    const legacyProd = buildQrPath('https://nghenhacchung-app.vercel.app/?room=phong-ab12cd');
    expect(shortProd.count).toBeLessThan(legacyProd.count);
  });

  it('opens a dialog with the short QR URL, room code, and copy / close actions', async () => {
    const user = userEvent.setup();
    render(<InviteQrButton roomId="r-7k2" roomName="Phòng test" />);
    await user.click(screen.getByTestId('invite-qr-btn'));

    const dialog = screen.getByTestId('invite-qr-dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId('invite-qr-room-code')).toHaveTextContent('r-7k2');
    expect(screen.getByTestId('qr-code')).toHaveAttribute(
      'data-qr-value',
      `${window.location.origin}/r-7k2`
    );

    await user.click(screen.getByTestId('invite-qr-copy'));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/r-7k2`);
    expect(screen.getByTestId('invite-qr-copy')).toHaveTextContent('Đã sao chép');

    // A browser that refuses must not be reported as copied.
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByTestId('invite-qr-copy'));
    expect(screen.getByTestId('invite-qr-copy')).toHaveTextContent('Không thể sao chép');

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('invite-qr-dialog')).toBeNull();
  });
});
