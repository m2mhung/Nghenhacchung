import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  InviteQrButton,
  buildInviteUrl,
  buildQrPath,
} from '../../../src/client/features/invite';

describe('invite QR (Mã QR vào phòng)', () => {
  it('builds the same invite link the landing screen understands', () => {
    expect(buildInviteUrl('AB12CD', 'https://nghe-nhac-chung.vercel.app')).toBe(
      'https://nghe-nhac-chung.vercel.app/?room=AB12CD'
    );
  });

  it('produces a valid QR matrix with dark modules and finder patterns', () => {
    const { count, path } = buildQrPath('https://nghe-nhac-chung.vercel.app/?room=AB12CD');
    expect(count).toBeGreaterThanOrEqual(21);
    expect((count - 17) % 4).toBe(0); // QR versions are 17 + 4n modules wide
    // Top-left finder pattern starts with a 7-module dark run on row 0.
    expect(path.startsWith('M0 0h7v1h-7z')).toBe(true);
  });

  it('opens a dialog with the QR, room code, and copy / close actions', async () => {
    const user = userEvent.setup();
    render(<InviteQrButton roomId="AB12CD" roomName="Phòng test" />);
    await user.click(screen.getByTestId('invite-qr-btn'));

    const dialog = screen.getByTestId('invite-qr-dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId('invite-qr-room-code')).toHaveTextContent('AB12CD');
    expect(screen.getByTestId('qr-code')).toHaveAttribute(
      'data-qr-value',
      `${window.location.origin}/?room=AB12CD`
    );

    await user.click(screen.getByTestId('invite-qr-copy'));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/?room=AB12CD`);
    expect(screen.getByTestId('invite-qr-copy')).toHaveTextContent('Đã sao chép');

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('invite-qr-dialog')).toBeNull();
  });
});
