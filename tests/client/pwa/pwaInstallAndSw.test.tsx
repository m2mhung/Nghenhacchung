import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  IOS_INSTALL_GUIDE_TEXT,
  InstallAppControl,
  registerServiceWorker,
  type BeforeInstallPromptEvent,
} from '../../../src/client/features/pwa';

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function encodePngRgbaBuffer(width: number, height: number, rgba: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const outRow = y * (stride + 1);
    scanlines[outRow] = 0;
    rgba.copy(scanlines, outRow + 1, y * stride, (y + 1) * stride);
  }

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(scanlines)),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface ParsedPngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  chunkTypes: string[];
  decompressedScanlines: Buffer;
}

function parseAndVerifyPng(buf: Buffer): ParsedPngInfo {
  expect(buf.length).toBeGreaterThan(64);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const chunkTypes: string[] = [];
  const idatBuffers: Buffer[] = [];

  while (offset < buf.length) {
    expect(offset + 12).toBeLessThanOrEqual(buf.length);
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    expect(dataEnd + 4).toBeLessThanOrEqual(buf.length);

    const data = buf.subarray(dataStart, dataEnd);
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    expect(actualCrc).toBe(expectedCrc);

    chunkTypes.push(type);

    if (type === 'IHDR') {
      expect(length).toBe(13);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatBuffers.push(data);
    }

    offset = dataEnd + 4;
    if (type === 'IEND') {
      break;
    }
  }

  expect(offset).toBe(buf.length);
  expect(chunkTypes[0]).toBe('IHDR');
  expect(chunkTypes).toContain('IDAT');
  expect(chunkTypes[chunkTypes.length - 1]).toBe('IEND');

  const decompressedScanlines = zlib.inflateSync(Buffer.concat(idatBuffers));
  return {
    width,
    height,
    bitDepth,
    colorType,
    chunkTypes,
    decompressedScanlines,
  };
}

interface MockSwHarness {
  triggerInstall: () => Promise<void>;
  triggerActivate: () => Promise<void>;
  dispatchFetch: (reqInit: {
    url: string;
    method?: string;
    mode?: string;
    destination?: string;
    headers?: Record<string, string>;
  }) => Promise<{ intercepted: boolean; response?: MockResponse }>;
  cacheStore: Map<string, Map<string, MockResponse>>;
  skipWaitingSpy: ReturnType<typeof vi.fn>;
  clientsClaimSpy: ReturnType<typeof vi.fn>;
  networkFetchSpy: ReturnType<typeof vi.fn>;
}

interface MockResponse {
  ok: boolean;
  status: number;
  type: string;
  body: string;
  clone: () => MockResponse;
  text: () => Promise<string>;
}

function makeMockResponse(body: string, status = 200, type = 'basic'): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    type,
    body,
    clone: () => makeMockResponse(body, status, type),
    text: async () => body,
  };
}

function createServiceWorkerHarness(
  networkImpl?: (url: string, init?: unknown) => Promise<MockResponse>
): MockSwHarness {
  const swSource = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
  const listeners = new Map<string, Array<(event: any) => void>>();
  const cacheStore = new Map<string, Map<string, MockResponse>>();

  const getOrCreateBucket = (name: string) => {
    let bucket = cacheStore.get(name);
    if (!bucket) {
      bucket = new Map<string, MockResponse>();
      cacheStore.set(name, bucket);
    }
    return bucket;
  };

  const normalizeKey = (reqOrUrl: string | { url: string }) => {
    const raw = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
    return new URL(raw, 'https://nghenhacchung.app').href;
  };

  const cachesMock = {
    open: vi.fn(async (cacheName: string) => {
      const bucket = getOrCreateBucket(cacheName);
      return {
        put: vi.fn(async (reqOrUrl: string | { url: string }, res: MockResponse) => {
          bucket.set(normalizeKey(reqOrUrl), res);
        }),
        match: vi.fn(async (reqOrUrl: string | { url: string }) => {
          return bucket.get(normalizeKey(reqOrUrl));
        }),
      };
    }),
    keys: vi.fn(async () => Array.from(cacheStore.keys())),
    delete: vi.fn(async (cacheName: string) => cacheStore.delete(cacheName)),
  };

  const skipWaitingSpy = vi.fn();
  const clientsClaimSpy = vi.fn(async () => undefined);
  const networkFetchSpy = vi.fn(
    networkImpl ??
      (async (reqOrUrl: any) => {
        const u = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
        return makeMockResponse(`network:${u}`, 200, 'basic');
      })
  );

  const selfMock: Record<string, unknown> = {
    location: new URL('https://nghenhacchung.app/sw.js'),
    skipWaiting: skipWaitingSpy,
    clients: {
      claim: clientsClaimSpy,
    },
    addEventListener: (type: string, handler: (event: any) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(handler);
      listeners.set(type, arr);
    },
  };

  const sandbox = vm.createContext({
    self: selfMock,
    caches: cachesMock,
    fetch: networkFetchSpy,
    URL,
    Headers,
    Promise,
    Set,
    Map,
    console,
  });

  vm.runInContext(swSource, sandbox, { filename: 'sw.js' });

  return {
    cacheStore,
    skipWaitingSpy,
    clientsClaimSpy,
    networkFetchSpy,
    async triggerInstall() {
      const pending: Promise<unknown>[] = [];
      for (const fn of listeners.get('install') ?? []) {
        fn({
          waitUntil: (p: Promise<unknown>) => {
            pending.push(p);
          },
        });
      }
      await Promise.all(pending);
    },
    async triggerActivate() {
      const pending: Promise<unknown>[] = [];
      for (const fn of listeners.get('activate') ?? []) {
        fn({
          waitUntil: (p: Promise<unknown>) => {
            pending.push(p);
          },
        });
      }
      await Promise.all(pending);
    },
    async dispatchFetch(reqInit) {
      const headers = new Headers(reqInit.headers ?? {});
      const request = {
        url: reqInit.url,
        method: reqInit.method ?? 'GET',
        mode: reqInit.mode ?? 'cors',
        destination: reqInit.destination ?? '',
        headers,
      };

      let respondedPromise: Promise<MockResponse> | null = null;
      const waitTasks: Promise<unknown>[] = [];

      for (const fn of listeners.get('fetch') ?? []) {
        fn({
          request,
          respondWith: (p: Promise<MockResponse> | MockResponse) => {
            respondedPromise = Promise.resolve(p);
          },
          waitUntil: (p: Promise<unknown>) => {
            waitTasks.push(p);
          },
        });
      }

      if (!respondedPromise) {
        return { intercepted: false };
      }

      const response = await respondedPromise;
      await Promise.allSettled(waitTasks);
      return { intercepted: true, response };
    },
  };
}

describe('T-9 — Installable PWA Manifest, PNG Icons, Service Worker & InstallAppControl', () => {
  const originalMatchMedia = window.matchMedia;
  const originalUserAgent = window.navigator.userAgent;
  const originalMaxTouchPoints = window.navigator.maxTouchPoints;
  const originalServiceWorker = Object.getOwnPropertyDescriptor(
    window.navigator,
    'serviceWorker'
  );

  function mockEnvironment(opts: {
    userAgent?: string;
    standaloneMatchMedia?: boolean;
    iosStandaloneNavigator?: boolean;
    maxTouchPoints?: number;
  }) {
    Object.defineProperty(window.navigator, 'userAgent', {
      value:
        opts.userAgent ??
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      configurable: true,
    });

    Object.defineProperty(window.navigator, 'maxTouchPoints', {
      value: opts.maxTouchPoints ?? 0,
      configurable: true,
    });

    Object.defineProperty(window.navigator, 'standalone', {
      value: opts.iosStandaloneNavigator,
      configurable: true,
    });

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(display-mode: standalone)' ? Boolean(opts.standaloneMatchMedia) : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  }

  beforeEach(() => {
    mockEnvironment({});
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window.navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(window.navigator, 'maxTouchPoints', {
      value: originalMaxTouchPoints,
      configurable: true,
    });
    delete (window.navigator as Navigator & { standalone?: boolean }).standalone;
    if (originalServiceWorker) {
      Object.defineProperty(window.navigator, 'serviceWorker', originalServiceWorker);
    } else {
      delete (window.navigator as unknown as Record<string, unknown>).serviceWorker;
    }
    vi.restoreAllMocks();
  });

  describe('1. Web App Manifest & Crisp Valid PNG Icons', () => {
    it('validates public/manifest.webmanifest standalone Vietnamese metadata and icons', () => {
      const manifestPath = path.join(PUBLIC_DIR, 'manifest.webmanifest');
      expect(fs.existsSync(manifestPath)).toBe(true);

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      expect(manifest.name).toBe('Nghe Nhạc Chung — Phòng Nghe Đồng Bộ & Voice Chat');
      expect(manifest.short_name).toBe('NgheNhacChung');
      expect(manifest.description).toBe(
        'Nghe nhạc đồng bộ thời gian thực cùng bạn bè qua YouTube, SoundCloud, MP3 kèm chat & WebRTC voice chat'
      );
      expect(manifest.start_url).toBe('/');
      expect(manifest.scope).toBe('/');
      expect(manifest.display).toBe('standalone');
      expect(manifest.orientation).toBe('any');
      expect(manifest.background_color).toBe('#090b14');
      expect(manifest.theme_color).toBe('#6366f1');

      expect(manifest.icons).toEqual(
        expect.arrayContaining([
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ])
      );
    });

    it('verifies PNG signature, IHDR/IDAT/IEND CRC-32 chunks, exact dimensions, and rich pixel data on all 4 icons', () => {
      const expectedIcons = [
        { file: 'icon-192.png', width: 192, height: 192, opaqueCorners: false },
        { file: 'icon-512.png', width: 512, height: 512, opaqueCorners: false },
        { file: 'icon-maskable-512.png', width: 512, height: 512, opaqueCorners: true },
        { file: 'apple-touch-icon.png', width: 180, height: 180, opaqueCorners: true },
      ];

      for (const spec of expectedIcons) {
        const iconPath = path.join(PUBLIC_DIR, 'icons', spec.file);
        expect(fs.existsSync(iconPath)).toBe(true);

        const buf = fs.readFileSync(iconPath);
        const parsed = parseAndVerifyPng(buf);
        expect(parsed.width).toBe(spec.width);
        expect(parsed.height).toBe(spec.height);
        expect(parsed.bitDepth).toBe(8);
        expect(parsed.colorType).toBe(6); // RGBA

        const expectedDecompressedBytes = spec.height * (1 + spec.width * 4);
        expect(parsed.decompressedScanlines.length).toBe(expectedDecompressedBytes);

        // Verify corner alpha behavior (maskable & apple-touch-icon are full-bleed opaque)
        const topLeftAlpha = parsed.decompressedScanlines[1 + 3];
        if (spec.opaqueCorners) {
          expect(topLeftAlpha).toBe(255);
        } else {
          expect(topLeftAlpha).toBe(0);
        }

        // Verify multi-color artwork (not solid blank image)
        const sampledColors = new Set<string>();
        const rowLen = 1 + spec.width * 4;
        for (let y = 0; y < spec.height; y += 12) {
          for (let x = 0; x < spec.width; x += 12) {
            const p = y * rowLen + 1 + x * 4;
            sampledColors.add(
              `${parsed.decompressedScanlines[p]},${parsed.decompressedScanlines[p + 1]},${parsed.decompressedScanlines[p + 2]}`
            );
          }
        }
        expect(sampledColors.size).toBeGreaterThan(25);
      }

      // Also verify pure Node Buffer/zlib PNG encoder round-trip
      const tinyRgba = Buffer.from([99, 102, 241, 255, 9, 11, 20, 255, 245, 158, 11, 255, 255, 255, 255, 255]);
      const encoded = encodePngRgbaBuffer(2, 2, tinyRgba);
      const decoded = parseAndVerifyPng(encoded);
      expect(decoded.width).toBe(2);
      expect(decoded.height).toBe(2);
    });
  });

  describe('2. InstallAppControl — Chromium beforeinstallprompt, iOS Guide & Standalone Mode', () => {
    it('captures beforeinstallprompt on Android/Desktop, invokes .prompt() on click, and hides after acceptance', async () => {
      render(<InstallAppControl />);

      // Hidden before beforeinstallprompt is fired on non-iOS desktop/Android browser
      expect(screen.queryByTestId('pwa-install-btn')).not.toBeInTheDocument();

      const promptMock = vi.fn().mockResolvedValue(undefined);
      const installEvent = new Event('beforeinstallprompt', {
        cancelable: true,
      }) as BeforeInstallPromptEvent;
      Object.assign(installEvent, {
        platforms: ['web'],
        prompt: promptMock,
        userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
      });

      act(() => {
        window.dispatchEvent(installEvent);
      });
      expect(installEvent.defaultPrevented).toBe(true);

      const installBtn = await screen.findByTestId('pwa-install-btn');
      expect(installBtn).toHaveTextContent('📲');
      expect(installBtn).toHaveTextContent('Cài App');

      fireEvent.click(installBtn);

      await waitFor(() => {
        expect(promptMock).toHaveBeenCalledTimes(1);
      });

      await waitFor(() => {
        expect(screen.queryByTestId('pwa-install-btn')).not.toBeInTheDocument();
      });
    });

    it('captures early beforeinstallprompt fired before InstallAppControl mounts and handles dismissed outcome', async () => {
      const promptMock = vi.fn().mockResolvedValue(undefined);
      const earlyEvent = new Event('beforeinstallprompt', {
        cancelable: true,
      }) as BeforeInstallPromptEvent;
      Object.assign(earlyEvent, {
        platforms: ['web'],
        prompt: promptMock,
        userChoice: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
      });

      window.dispatchEvent(earlyEvent);
      expect(earlyEvent.defaultPrevented).toBe(true);

      render(<InstallAppControl />);

      const installBtn = await screen.findByTestId('pwa-install-btn');
      fireEvent.click(installBtn);

      await waitFor(() => {
        expect(promptMock).toHaveBeenCalledTimes(1);
      });

      await waitFor(() => {
        expect(screen.queryByTestId('pwa-install-btn')).not.toBeInTheDocument();
      });
    });

    it('shows iOS Safari Add-to-Home-Screen guide modal on iPhone UA and closes via "Đã hiểu"', async () => {
      mockEnvironment({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        standaloneMatchMedia: false,
        iosStandaloneNavigator: false,
      });

      render(<InstallAppControl />);

      const installBtn = screen.getByTestId('pwa-install-btn');
      expect(installBtn).toHaveTextContent('Cài App');
      expect(screen.queryByTestId('ios-install-guide')).not.toBeInTheDocument();

      fireEvent.click(installBtn);

      const guideModal = screen.getByTestId('ios-install-guide');
      expect(guideModal).toBeInTheDocument();
      expect(guideModal).toHaveTextContent('Thêm vào MH chính');
      expect(guideModal).toHaveTextContent(IOS_INSTALL_GUIDE_TEXT);

      const closeBtn = screen.getByRole('button', { name: 'Đã hiểu' });
      fireEvent.click(closeBtn);

      expect(screen.queryByTestId('ios-install-guide')).not.toBeInTheDocument();
    });

    it('hides install button when running in standalone mode (display-mode: standalone or navigator.standalone)', () => {
      // Case A: CSS display-mode: standalone active (Android / Desktop installed PWA)
      mockEnvironment({
        standaloneMatchMedia: true,
      });
      const { unmount } = render(<InstallAppControl />);

      const promptEvent = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(promptEvent, {
        prompt: vi.fn().mockResolvedValue(undefined),
        userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
      });
      act(() => {
        window.dispatchEvent(promptEvent);
      });

      expect(screen.queryByTestId('pwa-install-btn')).not.toBeInTheDocument();
      unmount();

      // Case B: iOS Safari Home Screen standalone mode (navigator.standalone === true)
      mockEnvironment({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
        standaloneMatchMedia: false,
        iosStandaloneNavigator: true,
      });
      render(<InstallAppControl />);
      expect(screen.queryByTestId('pwa-install-btn')).not.toBeInTheDocument();
    });

    it('safely skips SW registration in test mode and registers /sw.js when enabled', async () => {
      const registerSpy = vi.fn().mockResolvedValue({ scope: '/' });
      Object.defineProperty(window.navigator, 'serviceWorker', {
        value: { register: registerSpy },
        configurable: true,
      });

      // Default no-op in Vitest test environment
      const skipped = await registerServiceWorker();
      expect(skipped).toBeNull();
      expect(registerSpy).not.toHaveBeenCalled();

      // Explicit production-equivalent invocation
      const reg = await registerServiceWorker({ forceEnable: true });
      expect(registerSpy).toHaveBeenCalledWith('/sw.js', { scope: '/' });
      expect(reg).toEqual({ scope: '/' });

      // Never throws on registration rejection
      registerSpy.mockRejectedValueOnce(new Error('SW blocked'));
      const onError = vi.fn();
      const failed = await registerServiceWorker({ forceEnable: true, onError });
      expect(failed).toBeNull();
      expect(onError).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Safe App-Shell Service Worker (public/sw.js)', () => {
    it('precaches built entrypoints and nested JavaScript chunks on first install', async () => {
      const assets: Record<string, string> = {
        '/index.html': '<script type="module" src="/assets/app-hash.js"></script>',
        '/assets/voice-dsp.wasm': 'wasm',
        '/assets/voice-dsp-worklet.js': 'registerProcessor',
        '/assets/app-hash.js': 'import("./nested-hash.js");',
        '/assets/nested-hash.js': 'import "./app-hash.js";',
      };
      const harness = createServiceWorkerHarness(async (url) => makeMockResponse(assets[url] ?? ''));
      await harness.triggerInstall();
      const cached = harness.cacheStore.get('nnc-shell-v23');
      for (const url of Object.keys(assets)) expect(cached?.has(new URL(url, 'https://nghenhacchung.app').href)).toBe(true);
      expect(harness.networkFetchSpy.mock.calls.filter(([url]) => url === '/assets/app-hash.js')).toHaveLength(1);
    });

    it('precaches shell on install, deletes stale caches on activate, and claims clients', async () => {
      const harness = createServiceWorkerHarness();
      harness.cacheStore.set('nnc-shell-v0-legacy', new Map());
      harness.cacheStore.set('nnc-shell-v6', new Map());
      harness.cacheStore.set('nnc-shell-v7', new Map());
      harness.cacheStore.set('nnc-shell-v15', new Map());
      harness.cacheStore.set('nnc-shell-v16', new Map());
      harness.cacheStore.set('nnc-shell-v17', new Map());
      harness.cacheStore.set('transformers-cache', new Map());

      await harness.triggerInstall();
      expect(harness.skipWaitingSpy).toHaveBeenCalledTimes(1);
      expect(harness.cacheStore.has('nnc-shell-v23')).toBe(true);

      await harness.triggerActivate();
      expect(harness.cacheStore.has('nnc-shell-v0-legacy')).toBe(false);
      expect(harness.cacheStore.has('nnc-shell-v6')).toBe(false);
      expect(harness.cacheStore.has('nnc-shell-v7')).toBe(false);
      expect(harness.cacheStore.has('nnc-shell-v15')).toBe(false);
      expect(harness.cacheStore.has('nnc-shell-v16')).toBe(false);
      expect(harness.cacheStore.has('nnc-shell-v17')).toBe(false);
      expect(harness.cacheStore.has('transformers-cache')).toBe(true);
      expect(harness.cacheStore.has('nnc-shell-v23')).toBe(true);
      expect(harness.clientsClaimSpy).toHaveBeenCalledTimes(1);
    });

    it('strictly bypasses non-GET, /api/*, /socket.io/*, /demo-tracks/*, /uploads/*, Range headers, and cross-origin streaming URLs', async () => {
      const harness = createServiceWorkerHarness();

      const bypassedRequests = [
        { url: 'https://nghenhacchung.app/api/rooms', method: 'POST' },
        { url: 'https://nghenhacchung.app/api/demo-tracks', method: 'GET' },
        { url: 'https://nghenhacchung.app/api/proxy-audio?url=https%3A%2F%2Fexample.com%2Fa.mp3' },
        { url: 'https://nghenhacchung.app/socket.io/?EIO=4&transport=polling' },
        { url: 'https://nghenhacchung.app/demo-tracks/dem-mua-sai-gon.wav' },
        { url: 'https://nghenhacchung.app/uploads/track-upload.mp3' },
        {
          url: 'https://nghenhacchung.app/assets/sample-audio.mp3',
          headers: { Range: 'bytes=0-65535' },
        },
        { url: 'https://www.youtube.com/iframe_api' },
        { url: 'https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/1' },
        { url: 'https://0.peerjs.com/peerjs/id' },
      ];

      for (const req of bypassedRequests) {
        const res = await harness.dispatchFetch(req);
        expect(res.intercepted).toBe(false);
      }
    });

    it('handles navigate with network-first + offline /index.html fallback, and static shell assets with stale-while-revalidate', async () => {
      let offline = false;
      const harness = createServiceWorkerHarness(async (reqOrUrl: any) => {
        if (offline) {
          throw new Error('Network offline');
        }
        const rawUrl = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url;
        if (rawUrl.includes('/index.html') || rawUrl.endsWith('/?room=abc')) {
          return makeMockResponse('<!doctype html><title>NgheNhacChung Shell</title>', 200);
        }
        return makeMockResponse(`fresh-asset:${rawUrl}`, 200);
      });

      await harness.triggerInstall();

      // Online navigation updates shell and serves fresh HTML
      const onlineNav = await harness.dispatchFetch({
        url: 'https://nghenhacchung.app/?room=abc',
        mode: 'navigate',
      });
      expect(onlineNav.intercepted).toBe(true);
      expect(onlineNav.response?.body).toContain('NgheNhacChung Shell');

      // Offline navigation falls back to cached /index.html
      offline = true;
      const offlineNav = await harness.dispatchFetch({
        url: 'https://nghenhacchung.app/?room=offline-room',
        mode: 'navigate',
      });
      expect(offlineNav.intercepted).toBe(true);
      expect(offlineNav.response?.body).toContain('NgheNhacChung Shell');

      // Static shell asset stale-while-revalidate
      offline = false;
      const firstAsset = await harness.dispatchFetch({
        url: 'https://nghenhacchung.app/assets/index-bundle.js',
      });
      expect(firstAsset.intercepted).toBe(true);
      expect(firstAsset.response?.body).toBe(
        'fresh-asset:https://nghenhacchung.app/assets/index-bundle.js'
      );

      // Even when offline afterwards, cached static asset is served immediately
      offline = true;
      const cachedAsset = await harness.dispatchFetch({
        url: 'https://nghenhacchung.app/assets/index-bundle.js',
      });
      expect(cachedAsset.intercepted).toBe(true);
      expect(cachedAsset.response?.body).toBe(
        'fresh-asset:https://nghenhacchung.app/assets/index-bundle.js'
      );
    });
  });
});
