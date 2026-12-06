import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const cfg = vi.hoisted(() => ({ on: true }));
vi.mock('../../../src/client/features/account/firebaseConfig.js', () => ({
  FIREBASE_CONFIG: { apiKey: 'k', authDomain: 'x', projectId: 'p', storageBucket: '', messagingSenderId: '', appId: 'a' },
  isCloudConfigured: () => cfg.on,
}));

import { AccountButton } from '../../../src/client/features/account/AccountButton';
import { resetAccountForTests } from '../../../src/client/features/account/accountStore';
import { decideInitialSync } from '../../../src/client/features/account/useCloudLibrarySync';
import { createEmptyLibraryState } from '../../../src/client/features/library/libraryStorage';
import type { MusicLibraryState, SavedPlaylist } from '../../../src/client/features/library/types';

const pl = (id: string, name: string, at: number): SavedPlaylist => ({
  id,
  name,
  trackKeys: [],
  createdAt: at,
  updatedAt: at,
  createdBy: 'Minh',
});
const lib = (playlists: SavedPlaylist[], updatedAt: number): MusicLibraryState => ({
  ...createEmptyLibraryState(),
  playlists,
  updatedAt,
});

describe('cloud library sync decisions', () => {
  it('uploads the local library when the account has nothing yet', () => {
    const local = lib([pl('a', 'Chill', 1)], 10);
    expect(decideInitialSync(local, null, true)).toEqual({ apply: null, push: local });
  });

  it('first sign-in on a device merges both sides so nothing is lost', () => {
    const local = lib([pl('a', 'Chill', 1)], 10);
    const remote = { state: lib([pl('b', 'Gym', 2)], 20), updatedAt: 20, deviceId: 'other' };
    const d = decideInitialSync(local, remote, true);
    expect(d.apply?.playlists.map((p) => p.id).sort()).toEqual(['a', 'b']);
    expect(d.push).toBe(d.apply);
  });

  it('later, the newer side wins whole, so a playlist deleted elsewhere stays deleted', () => {
    const local = lib([pl('a', 'Chill', 1), pl('b', 'Gym', 2)], 10);
    const remote = { state: lib([pl('a', 'Chill', 1)], 30), updatedAt: 30, deviceId: 'other' };
    const d = decideInitialSync(local, remote, false);
    expect(d.apply?.playlists.map((p) => p.id)).toEqual(['a']);
    expect(d.push).toBeNull();
    const newerLocal = lib([pl('c', 'New', 3)], 40);
    expect(decideInitialSync(newerLocal, remote, false)).toEqual({ apply: null, push: newerLocal });
  });
  it('listening history from both devices is kept even when one side is newer', () => {
    const h = (trackKey: string, playedAt: number) => ({
      trackKey,
      title: trackKey,
      url: `https://x/${trackKey}`,
      sourceType: 'youtube' as const,
      addedBy: 'Minh',
      playedAt,
    });
    const desktop = { ...lib([], 50), recentHistory: [h('old-song', 5)] };
    const phone = { ...lib([], 90), recentHistory: [h('new-song', 80)] };
    const d = decideInitialSync(phone, { state: desktop, updatedAt: 50, deviceId: 'pc' }, false);
    expect(d.apply?.recentHistory.map((e) => e.trackKey)).toEqual(['new-song', 'old-song']);
    expect(d.push?.recentHistory.map((e) => e.trackKey)).toEqual(['new-song', 'old-song']);
    const back = decideInitialSync(desktop, { state: phone, updatedAt: 90, deviceId: 'ph' }, false);
    expect(back.apply?.recentHistory.map((e) => e.trackKey)).toEqual(['new-song', 'old-song']);
  });
});

describe('AccountButton', () => {
  afterEach(() => {
    cfg.on = true;
    resetAccountForTests();
  });

  it('is hidden until Firebase is configured', () => {
    cfg.on = false;
    resetAccountForTests();
    const { container } = render(<AccountButton variant="card" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers Google sign-in when signed out', () => {
    resetAccountForTests();
    render(<AccountButton variant="card" />);
    expect(screen.getByTestId('google-signin-btn')).toHaveTextContent('Đăng nhập Google để lưu playlist');
  });

  it('shows the signed-in user with a sign-out button', () => {
    resetAccountForTests({ user: { uid: 'u1', displayName: 'Ngô Minh', email: 'minh@example.com', photoURL: null } });
    render(<AccountButton variant="chip" />);
    expect(screen.getByTestId('account-chip')).toHaveTextContent('Ngô Minh');
    expect(screen.getByTestId('account-signout')).toBeInTheDocument();
  });
});
