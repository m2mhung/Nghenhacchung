import { MAX_AVATAR_CHARS, cleanAvatar } from '../../../shared/avatar.js';

const SIDE_PX = 160;
const QUALITIES = [0.82, 0.7, 0.55, 0.4];

/**
 * A square JPEG of the middle of the picture, small enough to send to a whole room. Drawing it
 * again also drops what a phone writes into its photos, such as the place where one was taken.
 */
export async function makeSmallPicture(picture: Blob): Promise<string> {
  const image = await createImageBitmap(picture);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SIDE_PX;
    canvas.height = SIDE_PX;
    const pen = canvas.getContext('2d');
    if (!pen) throw new Error('No canvas');
    const side = Math.min(image.width, image.height);
    pen.fillStyle = '#ffffff';
    pen.fillRect(0, 0, SIDE_PX, SIDE_PX);
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIDE_PX, SIDE_PX);
    for (const quality of QUALITIES) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (url.length <= MAX_AVATAR_CHARS && cleanAvatar(url)) return url;
    }
    throw new Error('Too big');
  } finally {
    image.close();
  }
}

/** Google serves small pictures by default; ask for one that stays sharp. */
export function googlePictureUrl(photoURL: string): string {
  return photoURL.replace(/=s\d+(-c)?$/, '=s320-c');
}

/**
 * Turns the picture of a Google account into one of our own, so the others in the room never have
 * to ask Google for it.
 */
export async function copyGooglePicture(photoURL: string): Promise<string> {
  const response = await fetch(googlePictureUrl(photoURL), { referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return makeSmallPicture(await response.blob());
}
