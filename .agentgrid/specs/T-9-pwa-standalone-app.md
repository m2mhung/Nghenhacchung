# Ticket T-9 Spec — Installable PWA (`manifest.webmanifest`, `sw.js`, Icons & Install App UI)

## Context & Goal
Build the standalone **Progressive Web App (PWA)** assets, Service Worker, and Install Prompt UI module so **NgheNhacChung** can be installed directly onto the home screen / desktop dock like a native app on **Android Chrome**, **iOS Safari (iPhone/iPad)**, **Windows**, and **macOS**.

## Strict File Boundaries (100% Isolated for Parallel Execution alongside T-5, T-6, T-7, T-10)
- **ONLY create/modify**:
  - `public/manifest.webmanifest`
  - `public/sw.js`
  - `public/icons/**` (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` — generate clean, crisp real PNG binaries programmatically via a pure Node Buffer/zlib PNG encoder helper in tests or build script; do NOT leave broken/empty 0-byte images!)
  - `src/client/features/pwa/**` (`usePwaInstall.ts`, `InstallAppControl.tsx`, `registerServiceWorker.ts`, `index.ts`)
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
- **DO NOT touch** `index.html`, `package.json`, `vercel.json`, `src/client/App.tsx`, `src/client/features/player/**`, `src/client/features/comms/**`, or `src/server/**`! (`T-11` will wire `<InstallAppControl />` and `<link rel="manifest">` into `index.html` & `App.tsx` after `T-6`/`T-7` merge.)

## Functional & Technical Requirements

### 1. Web App Manifest (`public/manifest.webmanifest`)
- Valid JSON manifest in Vietnamese:
  - `"name": "Nghe Nhạc Chung — Phòng Nghe Đồng Bộ & Voice Chat"`
  - `"short_name": "NgheNhacChung"`
  - `"description": "Nghe nhạc đồng bộ thời gian thực cùng bạn bè qua YouTube, SoundCloud, MP3 kèm chat & WebRTC voice chat"`
  - `"start_url": "/"`
  - `"scope": "/"`
  - `"display": "standalone"`
  - `"orientation": "any"`
  - `"background_color": "#090b14"`
  - `"theme_color": "#6366f1"`
  - `"icons"`:
    - `/icons/icon-192.png` (`192x192`, `image/png`, `purpose: "any"`)
    - `/icons/icon-512.png` (`512x512`, `image/png`, `purpose: "any"`)
    - `/icons/icon-maskable-512.png` (`512x512`, `image/png`, `purpose: "maskable"`)
- Also generate `/icons/apple-touch-icon.png` (`180x180`, valid PNG with dark indigo vinyl/headphone graphic). Every PNG MUST have valid `\x89PNG\r\n\x1a\n` signature, `IHDR`, `IDAT`, `IEND` chunks at exact declared pixel dimensions!

### 2. Safe App-Shell Service Worker (`public/sw.js`)
- Versioned cache name `nnc-shell-v1`, cleans up older caches on `activate` + `self.clients.claim()`, supports `skipWaiting()`.
- **Routing rules (CRITICAL — never break live streaming or APIs!)**:
  - **Bypass (never intercept)**: non-`GET` requests, `/api/*`, `/socket.io/*`, `/demo-tracks/*`, `/uploads/*`, `Range` header audio requests, cross-origin URLs (`youtube.com`, `soundcloud.com`, `peerjs.com`).
  - **Navigation (`request.mode === 'navigate'`)**: Network-first, falling back to cached `/index.html` when offline.
  - **Static shell assets (`/assets/*`, `/icons/*`, `/manifest.webmanifest`)**: Stale-while-revalidate / Cache-first with background refresh.

### 3. Install App Hook & UI (`src/client/features/pwa/InstallAppControl.tsx`)
- Detects standalone mode (`window.matchMedia('(display-mode: standalone)').matches` or `(navigator as any).standalone === true`) -> hides install button when already installed as standalone app!
- **Android / Windows / macOS (Chromium `beforeinstallprompt`)**:
  - Captures and stores `BeforeInstallPromptEvent` (`e.preventDefault()`).
  - Renders compact studio button `"📲 Cài App"` (`data-testid="pwa-install-btn"`). Clicking calls `deferredPrompt.prompt()` and handles `userChoice`.
- **iOS Safari (`iPhone|iPad|iPod` when not standalone and no `beforeinstallprompt`)**:
  - Renders `"📲 Cài App"` (`data-testid="pwa-install-btn"`). Clicking opens a clean 1-tap Vietnamese guide modal/popover (`data-testid="ios-install-guide"`):
    `"Cài Nghe Nhạc Chung ra Màn hình chính iPhone/iPad: 1) Nhấn nút Chia sẻ (Share ⬆️) ở thanh trình duyệt Safari · 2) Chọn 'Thêm vào MH chính' (Add to Home Screen) · 3) Nhấn 'Thêm' để mở full màn hình như App thật!"` with a `"Đã hiểu"` close button.
- `registerServiceWorker.ts`: safely registers `/sw.js` in production (`'serviceWorker' in navigator`), no-op in test/unsupported environments.

## Acceptance Criteria
1. `npm run typecheck` and `npm run build` exit `0` (and Vite copies `public/manifest.webmanifest`, `public/sw.js`, and `public/icons/*.png` into `dist/client/`).
2. `npm test` (`vitest run`) exits `0`, including `tests/client/pwa/pwaInstallAndSw.test.tsx` verifying:
   - `public/manifest.webmanifest` JSON validity (`display: "standalone"`, icons `192x192`, `512x512`, `maskable`) and valid PNG header/dimensions on all 4 icon files in `public/icons/`.
   - `InstallAppControl` capturing `beforeinstallprompt` and invoking `.prompt()` on Android/Desktop click.
   - `InstallAppControl` showing the iOS Safari `"Thêm vào MH chính"` guide (`ios-install-guide`) on iPhone UA when not standalone, and hiding when `display-mode: standalone` is active.
   - Service Worker script syntax & bypass rules for `/api/*`, `/socket.io/*`, and `Range` requests.
3. `git diff --name-only main` touches ONLY `public/manifest.webmanifest`, `public/sw.js`, `public/icons/**`, `src/client/features/pwa/**`, and `tests/client/pwa/**`.
