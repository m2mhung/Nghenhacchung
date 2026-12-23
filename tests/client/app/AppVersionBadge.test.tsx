import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import packageJson from '../../../package.json';
import { AppVersionBadge } from '../../../src/client/features/AppVersionBadge';

it('renders a readable, non-interactive version badge', () => {
  render(<AppVersionBadge />);

  expect(screen.getByTestId('app-version')).toHaveTextContent(/\S/);
  expect(screen.getByTestId('app-version')).toHaveClass(
    'pointer-events-none',
    'rounded',
    'bg-slate-950/70',
    'font-mono',
    'text-[11px]',
    'text-slate-200/90',
  );
});

it('uses the Milestone M14 release version', () => {
  expect(packageJson.version).toBe('1.15.0');
});
