export const SOUNDCLOUD_HOSTS = new Set([
  'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com',
]);

export const SOUNDCLOUD_ROUTE_ERROR =
  'Liên kết SoundCloud này là danh sách cá nhân hoá (Discover/You) hoặc trang danh mục cần đăng nhập riêng, không hỗ trợ nhúng phát chung. Hãy dán link bài hát hoặc playlist (Set) SoundCloud công khai.';
export const SOUNDCLOUD_EMBED_ERROR =
  'Bài nhạc hoặc playlist SoundCloud này ở chế độ riêng tư, không tồn tại hoặc không cho phép nhúng phát ngoài SoundCloud.';

const reservedRoutes = new Set([
  'discover', 'you', 'stream', 'search', 'charts', 'stations', 'settings', 'messages',
  'notifications', 'upload', 'people', 'pages', 'terms-of-use', 'imprint', 'privacy',
  'jobs', 'press', 'mobile', 'pro', 'creators', 'go',
]);
const profileTabs = new Set([
  'sets', 'tracks', 'albums', 'reposts', 'followers', 'following', 'likes', 'comments',
]);

export function isReservedSoundCloudPath(url: URL): boolean {
  const parts = url.pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part).toLowerCase();
    } catch {
      return part.toLowerCase();
    }
  });
  return parts.some((part) => part.includes('::')) ||
    (url.hostname !== 'on.soundcloud.com' && (
      reservedRoutes.has(parts[0]) ||
      (parts.length === 2 && profileTabs.has(parts[1]))
    ));
}

export function canonicalSoundCloudUrl(url: URL): string {
  const host = url.hostname === 'on.soundcloud.com' ? url.hostname : 'soundcloud.com';
  return `https://${host}${url.pathname.replace(/\/+$/, '')}`;
}
