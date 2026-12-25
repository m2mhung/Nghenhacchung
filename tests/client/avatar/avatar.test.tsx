import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountState } from '../../../src/client/features/account/accountStore';

const account = vi.hoisted(() => ({ state: {} as Record<string, unknown>, signIn: vi.fn() }));
vi.mock('../../../src/client/features/account/accountStore.js', () => ({
  useAccount: () => account.state,
  preloadAccount: vi.fn(),
  signInWithGoogle: account.signIn,
}));
const pictures = vi.hoisted(() => ({ google: vi.fn(), small: vi.fn() }));
vi.mock('../../../src/client/features/avatar/smallPicture.js', async (original) => ({
  ...(await original<object>()),
  copyGooglePicture: pictures.google,
  makeSmallPicture: pictures.small,
}));

import { RoomContext, type RoomContextValue } from '../../../src/client/context/RoomContext';
import { AvatarPicker } from '../../../src/client/features/avatar/AvatarPicker';
import {
  AVATAR_STORAGE_KEY,
  getMyAvatar,
  resetMyAvatarForTests,
  setMyAvatar,
  useShareMyAvatar,
} from '../../../src/client/features/avatar/avatarStore';
import { googlePictureUrl } from '../../../src/client/features/avatar/smallPicture';

const PHOTO = 'data:image/jpeg;base64,AAAA';
const signedIn = { uid: 'g', displayName: 'Hùng', email: 'a@b.c', photoURL: 'https://lh3.googleusercontent.com/a/x=s96-c' };
const setAccount = (more: Record<string, unknown> = {}) => {
  account.state = { configured: true, ready: true, busy: false, user: null, error: null, ...more } as unknown as AccountState & Record<string, unknown>;
};

beforeEach(() => {
  localStorage.clear();
  resetMyAvatarForTests();
  vi.clearAllMocks();
  setAccount();
});
afterEach(() => vi.unstubAllGlobals());

describe('your own picture', () => {
  it('is kept on this device, and nonsense in the storage is ignored', () => {
    setMyAvatar({ source: 'icon', value: 'icon:cat' });
    resetMyAvatarForTests();
    expect(getMyAvatar()).toEqual({ source: 'icon', value: 'icon:cat' });
    for (const bad of ['{', 'null', '{"source":"photo","value":"https://x.y/z.png"}', '{"source":"other","value":"icon:cat"}']) {
      localStorage.setItem(AVATAR_STORAGE_KEY, bad);
      resetMyAvatarForTests();
      expect(getMyAvatar(), bad).toBeNull();
    }
  });
});

describe('telling the room', () => {
  const setAvatar = vi.fn().mockResolvedValue(true);
  let value: Partial<RoomContextValue>;
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <RoomContext.Provider value={{ ...value } as RoomContextValue}>{children}</RoomContext.Provider>
  );
  const inRoom = (id: string, avatars = new Map<string, string>()) => {
    value = {
      socket: { id } as never,
      room: { participants: [{ socketId: id }] } as never,
      reconnecting: false,
      avatars,
      setAvatar,
    };
  };

  it('sends nothing when you chose nothing', () => {
    inRoom('s1');
    renderHook(() => useShareMyAvatar(), { wrapper });
    expect(setAvatar).not.toHaveBeenCalled();
  });

  it('sends your picture once on joining, on each change and again after a lost connection', () => {
    setMyAvatar({ source: 'icon', value: 'icon:cat' });
    inRoom('s1');
    const hook = renderHook(() => useShareMyAvatar(), { wrapper });
    expect(setAvatar.mock.calls).toEqual([['icon:cat']]);
    hook.rerender();
    expect(setAvatar).toHaveBeenCalledTimes(1);
    inRoom('s1', new Map([['s1', 'icon:cat']]));
    hook.rerender();
    expect(setAvatar).toHaveBeenCalledTimes(1);
    act(() => setMyAvatar(null));
    expect(setAvatar).toHaveBeenLastCalledWith(null);
    act(() => setMyAvatar({ source: 'icon', value: 'icon:dog' }));
    inRoom('s2');
    hook.rerender();
    expect(setAvatar).toHaveBeenLastCalledWith('icon:dog');
    expect(setAvatar).toHaveBeenCalledTimes(4);
  });

  it('takes the Google picture away when you sign out, and only that one', () => {
    inRoom('s1');
    setAccount({ user: signedIn });
    setMyAvatar({ source: 'google', value: PHOTO });
    const hook = renderHook(() => useShareMyAvatar(), { wrapper });
    setAccount();
    hook.rerender();
    expect(getMyAvatar()).toBeNull();
    setAccount({ user: signedIn });
    hook.rerender();
    act(() => setMyAvatar({ source: 'photo', value: PHOTO }));
    setAccount();
    hook.rerender();
    expect(getMyAvatar()?.source).toBe('photo');
  });
});

describe('choosing a picture', () => {
  const open = () => render(<AvatarPicker userId="u" onClose={vi.fn()} />);

  it('never uses the Google picture before you press it', async () => {
    setAccount({ user: signedIn });
    pictures.google.mockResolvedValue(PHOTO);
    open();
    expect(pictures.google).not.toHaveBeenCalled();
    expect(getMyAvatar()).toBeNull();
    fireEvent.click(screen.getByTestId('avatar-google'));
    await waitFor(() => expect(getMyAvatar()).toEqual({ source: 'google', value: PHOTO }));
    expect(pictures.google).toHaveBeenCalledWith(signedIn.photoURL);
    fireEvent.click(screen.getByTestId('avatar-face'));
    expect(getMyAvatar()).toBeNull();
  });

  it('offers to sign in when you are not, and says so when Google does not answer', async () => {
    const view = open();
    fireEvent.click(screen.getByTestId('avatar-google-signin'));
    expect(account.signIn).toHaveBeenCalled();
    view.unmount();
    setAccount({ user: signedIn });
    pictures.google.mockRejectedValue(new Error('offline'));
    open();
    fireEvent.click(screen.getByTestId('avatar-google'));
    expect(await screen.findByTestId('avatar-error')).toHaveTextContent('Chưa lấy được ảnh Google');
    expect(getMyAvatar()).toBeNull();
  });

  it('uses a photo from the device and explains when a file is no picture', async () => {
    open();
    const pick = (file: File) => fireEvent.change(screen.getByTestId('avatar-file'), { target: { files: [file] } });
    pictures.small.mockRejectedValueOnce(new Error('not a picture'));
    pick(new File(['x'], 'a.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không mở được ảnh này');
    pictures.small.mockResolvedValueOnce(PHOTO);
    pick(new File(['x'], 'a.jpg'));
    await waitFor(() => expect(getMyAvatar()).toEqual({ source: 'photo', value: PHOTO }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks Google for a sharper copy', () => {
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/x=s96-c')).toBe('https://lh3.googleusercontent.com/a/x=s320-c');
    expect(googlePictureUrl('https://lh3.googleusercontent.com/a/x')).toBe('https://lh3.googleusercontent.com/a/x');
  });
});
