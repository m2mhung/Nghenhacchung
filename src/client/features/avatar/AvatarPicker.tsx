import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ImageUp, X } from 'lucide-react';
import { AVATAR_ICON_IDS, type AvatarIconId } from '../../../shared/avatar.js';
import { preloadAccount, signInWithGoogle, useAccount } from '../account/accountStore.js';
import { t } from '../../i18n/index.js';
import { Head } from './Head.js';
import { setMyAvatar, useMyAvatar, type MyAvatar } from './avatarStore.js';
import { copyGooglePicture, makeSmallPicture } from './smallPicture.js';

const ICON_NAMES: Record<AvatarIconId, string> = {
  cat: 'Mèo',
  dog: 'Cún',
  bear: 'Gấu',
  rabbit: 'Thỏ',
  fox: 'Cáo',
  panda: 'Gấu trúc',
  frog: 'Ếch',
  penguin: 'Chim cánh cụt',
  pig: 'Heo',
  chick: 'Gà con',
  koala: 'Gấu túi',
  lion: 'Sư tử',
};
/** Phones have photos of 5 to 15 MB; far beyond that the browser could run out of memory. */
const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Choose how the others see you: one of our pictures, your Google picture or one of your own. */
export function AvatarPicker({ userId, onClose }: { userId: string; onClose: () => void }): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const mine = useMyAvatar();
  const account = useAccount();
  const [busy, setBusy] = useState<'google' | 'photo' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const node = dialog.current!;
    if (node.showModal) node.showModal();
    else node.open = true;
    preloadAccount();
    return () => node.close?.();
  }, []);

  const use = async (source: 'google' | 'photo', make: () => Promise<string>, failed: string) => {
    setError('');
    setBusy(source);
    try {
      setMyAvatar({ source, value: await make() });
    } catch {
      setError(failed);
    } finally {
      setBusy(null);
    }
  };

  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picture = event.target.files?.[0];
    event.target.value = '';
    if (!picture) return;
    void use(
      'photo',
      () => (picture.size > MAX_FILE_BYTES ? Promise.reject(new Error('Too big')) : makeSmallPicture(picture)),
      'Không mở được ảnh này. Hãy chọn một ảnh JPG hoặc PNG khác.'
    );
  };

  const choice = (chosen: boolean) => `nnc-ap-choice ${chosen ? 'is-chosen' : ''}`;
  const pickIcon = (next: MyAvatar | null) => {
    setError('');
    setMyAvatar(next);
  };
  const googlePhoto = account.user?.photoURL;

  return createPortal(
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="avatar-picker-title"
      data-testid="avatar-picker"
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
      className="nnc-ap"
    >
      <div className="nnc-ap-body">
        <div className="nnc-ap-top">
          <Head userId={userId} avatar={mine?.value} className="nnc-ap-now" />
          <div>
            <h2 id="avatar-picker-title">{t('Hình của bạn')}</h2>
            <p>{t('Mọi người trong phòng sẽ thấy hình này.')}</p>
          </div>
          <button type="button" className="nnc-ap-close" aria-label={t('Đóng')} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>

        <div role="group" aria-label={t('Hình có sẵn')} className="nnc-ap-grid">
          <button type="button" data-testid="avatar-face" className={choice(!mine)} aria-pressed={!mine} onClick={() => pickIcon(null)}>
            <Head userId={userId} />
            <span>{t('Hình vẽ')}</span>
          </button>
          {AVATAR_ICON_IDS.map((id) => {
            const value = `icon:${id}`;
            const chosen = mine?.value === value;
            return (
              <button
                key={id}
                type="button"
                data-testid={`avatar-icon-${id}`}
                className={choice(chosen)}
                aria-pressed={chosen}
                onClick={() => pickIcon({ source: 'icon', value })}
              >
                <Head userId={userId} avatar={value} />
                <span>{t(ICON_NAMES[id])}</span>
              </button>
            );
          })}
        </div>

        <div className="nnc-ap-own">
          {account.configured && (
            googlePhoto ? (
              <button
                type="button"
                data-testid="avatar-google"
                aria-pressed={mine?.source === 'google'}
                disabled={busy !== null}
                onClick={() => void use(
                  'google',
                  () => copyGooglePicture(googlePhoto),
                  'Chưa lấy được ảnh Google. Hãy thử lại, hoặc đưa ảnh từ máy lên.'
                )}
              >
                <img src={googlePhoto} alt="" referrerPolicy="no-referrer" />
                <span>{busy === 'google' ? t('Đang lấy ảnh…') : t('Dùng ảnh Google')}</span>
                {mine?.source === 'google' && <Check aria-hidden="true" />}
              </button>
            ) : account.user ? null : (
              <button
                type="button"
                data-testid="avatar-google-signin"
                disabled={account.busy || !account.ready}
                onClick={() => void signInWithGoogle()}
              >
                <span>{t('Đăng nhập để lấy ảnh Google')}</span>
              </button>
            )
          )}
          <button
            type="button"
            data-testid="avatar-upload"
            aria-pressed={mine?.source === 'photo'}
            disabled={busy !== null}
            onClick={() => file.current?.click()}
          >
            <ImageUp aria-hidden="true" />
            <span>{busy === 'photo' ? t('Đang chuẩn bị ảnh…') : t('Đưa ảnh từ máy lên')}</span>
            {mine?.source === 'photo' && <Check aria-hidden="true" />}
          </button>
          <input ref={file} type="file" accept="image/*" hidden data-testid="avatar-file" onChange={onFile} />
        </div>
        {(error || account.error) && (
          <p role="alert" data-testid="avatar-error" className="nnc-ap-error">{t(error || account.error!)}</p>
        )}
      </div>
    </dialog>,
    document.body
  );
}
