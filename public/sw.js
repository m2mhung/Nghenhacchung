/* NgheNhacChung Safe App-Shell Service Worker */
const CACHE_NAME = 'nnc-shell-v23';
const CACHE_PREFIX = 'nnc-shell-';

const PRECACHE_SHELL_URLS = [
  '/assets/voice-dsp.wasm',
  '/assets/voice-dsp-worklet.js',
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

const STREAMING_CROSS_ORIGIN_HOSTS = [
  'youtube.com',
  'youtu.be',
  'googlevideo.com',
  'ytimg.com',
  'soundcloud.com',
  'sndcdn.com',
  'peerjs.com',
];

const BYPASS_PATH_PREFIXES = [
  '/api/',
  '/socket.io/',
  '/demo-tracks/',
  '/uploads/',
];

const BYPASS_EXACT_PATHS = new Set([
  '/api',
  '/socket.io',
  '/demo-tracks',
  '/uploads',
  '/sw.js',
]);

const STATIC_SHELL_PREFIXES = ['/assets/', '/icons/'];
const STATIC_SHELL_EXACT = new Set([
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/favicon.ico',
  '/favicon.png',
]);

function isStreamingOrExternalHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return STREAMING_CROSS_ORIGIN_HOSTS.some(
    (domain) => lower === domain || lower.endsWith(`.${domain}`)
  );
}

function hasRangeHeader(request) {
  if (!request || !request.headers) return false;
  if (typeof request.headers.has === 'function') {
    if (request.headers.has('range') || request.headers.has('Range')) {
      return true;
    }
  }
  if (typeof request.headers.get === 'function') {
    const val = request.headers.get('range') || request.headers.get('Range');
    return Boolean(val);
  }
  return false;
}

function shouldBypassRequest(request, selfOrigin) {
  if (!request) return true;

  // 1. Never intercept non-GET requests (POST /api/*, uploads, signaling, etc.)
  if (String(request.method || 'GET').toUpperCase() !== 'GET') {
    return true;
  }

  // 2. Never intercept HTTP Range audio/media byte-stream requests
  if (hasRangeHeader(request)) {
    return true;
  }

  // 3. Never intercept direct audio/video media element streams
  if (request.destination === 'audio' || request.destination === 'video') {
    return true;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(request.url, selfOrigin);
  } catch {
    return true;
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return true;
  }

  // 4. Never intercept cross-origin URLs (youtube.com, soundcloud.com, peerjs.com, CDNs)
  if (isStreamingOrExternalHost(parsedUrl.hostname) || parsedUrl.origin !== selfOrigin) {
    return true;
  }

  const { pathname } = parsedUrl;

  // 5. Never intercept live APIs, Socket.IO polling/WS, demo tracks, uploads, or SW script itself
  if (BYPASS_EXACT_PATHS.has(pathname)) {
    return true;
  }
  for (const prefix of BYPASS_PATH_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      return true;
    }
  }

  // 6. Never intercept Vite dev HMR endpoints if ever loaded in dev
  if (
    pathname.startsWith('/@vite/') ||
    pathname.startsWith('/@fs/') ||
    pathname.startsWith('/@id/') ||
    pathname === '/@react-refresh' ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/')
  ) {
    return true;
  }

  return false;
}

function isStaticShellAssetPath(pathname) {
  if (STATIC_SHELL_EXACT.has(pathname)) {
    return true;
  }
  return STATIC_SHELL_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isCacheableShellResponse(response) {
  return Boolean(
    response &&
      response.ok &&
      response.status === 200 &&
      (response.type === 'basic' || response.type === 'default')
  );
}

async function handleNavigationRequest(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const networkResponse = await fetch(request);
    if (isCacheableShellResponse(networkResponse)) {
      await cache.put('/index.html', networkResponse.clone());
    }
    return networkResponse;
  } catch (networkError) {
    const cachedIndex =
      (await cache.match('/index.html')) ||
      (await cache.match('/')) ||
      (await cache.match(request));
    if (cachedIndex) {
      return cachedIndex;
    }
    throw networkError;
  }
}

async function handleStaticShellRequest(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(request);

  const networkRefreshPromise = fetch(request)
    .then(async (networkResponse) => {
      if (isCacheableShellResponse(networkResponse)) {
        await cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch((err) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      throw err;
    });

  if (cachedResponse) {
    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(networkRefreshPromise.catch(() => undefined));
    }
    return cachedResponse;
  }

  return networkRefreshPromise;
}

async function precacheShell(cache) {
  const visited = new Set();
  async function visit(url) {
    if (visited.has(url)) return;
    visited.add(url);
    const response = await fetch(url, { cache: 'reload' });
    if (!isCacheableShellResponse(response)) return;

    let dependencies = [];
    if (url === '/index.html') {
      const html = await response.clone().text();
      dependencies = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), (match) => match[1]);
    } else if (url.endsWith('.js')) {
      // Vite emits module specifiers and preload paths as string literals.
      const module = await response.clone().text();
      dependencies = Array.from(
        module.matchAll(/["'](?:\/assets\/|assets\/|\.\/)([\w.-]+\.(?:js|css))["']/g),
        (match) => '/assets/' + match[1]
      );
    }
    await cache.put(url, response);
    await Promise.allSettled(dependencies.map(visit));
  }
  await Promise.allSettled(PRECACHE_SHELL_URLS.map(visit));
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(precacheShell));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((staleKey) => caches.delete(staleKey))
      );
      if (self.clients && typeof self.clients.claim === 'function') {
        await self.clients.claim();
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const selfOrigin = self.location ? self.location.origin : '';

  if (shouldBypassRequest(request, selfOrigin)) {
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(request.url, selfOrigin);
  } catch {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  if (isStaticShellAssetPath(parsedUrl.pathname)) {
    event.respondWith(handleStaticShellRequest(request, event));
  }
});
