# T-48: Intuitive Whiteboard Pen Color Picker (`🎨 Màu`), Full-Spectrum Custom Hex Picker, Recent Colors & Active Ink Indicator

## Goal
Fulfill the Owner's request (`"phan but thi co cho chon mau nua nhe"`) by making ink color selection on the Collaborative Whiteboard unmistakable, ergonomic on both Desktop (`1280×800+`) and Mobile/Tablet (`375×812` – `820×1180`), and capable of picking **any custom color** (not just 8 fixed dots) while preserving Milestone M10's compact 2-row `100dvh` unclipped layout!

## Root Causes Diagnosed
1. Previously in `.wb-row`, 11 tool buttons + `↩ Hoàn tác` appeared *before* the 8 fixed color dots, pushing all color swatches off-screen to the right on `< 1024px` screens and visually separating colors from the Pen tool.
2. The `Pen` / `Highlighter` buttons had no active ink-color indicator on them, and active swatches used solid mint `background: #74ebc8` (`aria-pressed="true"`), washing out the actual ink dot color.
3. Users were limited to 8 hardcoded hex colors with no full-spectrum custom color picker, no `#RRGGBB` hex input, and no saved recent custom colors.

## Non-Goals (Handled in T-49)
- Do NOT bump `package.json` `"version"` or `public/sw.js` `CACHE_NAME`, and do NOT edit `e2e/*` or `README.md` in T-48 (all handled in T-49).

---

## Detailed Technical Specification

### 1. Backward-Compatible Preset Swatches & Distinct Active Ring
1. Keep the **first 8 preset colors at exact indices `0..7`** so all existing tests (`whiteboard-color-0..7`, specifically `whiteboard-color-2` = `#38bdf8` and `whiteboard-color-4` = `#f43f5e`) remain 100% compatible, and expand to **10 inline/quick presets** (plus 12 rich named presets inside the popover):
   - `0`: `#f8fafc` (`Trắng sáng`)
   - `1`: `#fbbf24` (`Vàng`)
   - `2`: `#38bdf8` (`Xanh dương`)
   - `3`: `#34d399` (`Xanh ngọc`)
   - `4`: `#f43f5e` (`Đỏ hồng`)
   - `5`: `#a78bfa` (`Tím`)
   - `6`: `#fb923c` (`Cam`)
   - `7`: `#0f172a` (`Đen mực`)
   - `8`: `#ef4444` (`Đỏ tươi`)
   - `9`: `#ec4899` (`Hồng`)
   *(Inside the popover grid, also include `#22c55e` `Xanh lá` and `#3b82f6` `Xanh lam` for a clean 12-swatch 6×2 grid!)*
2. **High-Contrast Swatch Active State (`studio.css`)**:
   - Add `.wb-swatch` styling on color swatch buttons so `.wb button.wb-swatch[aria-pressed='true']` keeps a dark neutral surface (`#1e293b`) instead of solid mint `#74ebc8`, and highlights the selected color dot with a crisp **double ring** (`border-color: #74ebc8; box-shadow: 0 0 0 2px #74ebc8;`) so every ink color (white, yellow, green, cyan, red, black) remains 100% true-to-color and unmistakably active!

### 2. Always-Visible Pen Color Trigger Right Beside Pen/Highlighter (Desktop & `375px` Mobile)
1. **Active Ink Indicator Dot on Pen & Highlighter**:
   - Inside `whiteboard-tool-pen` (and `whiteboard-tool-highlighter`), render a compact active-color indicator bar or dot (`data-testid="whiteboard-pen-color-indicator"`, `style={{ background: color }}`) so the user always sees the current ink color right on the Pen button.
2. **Immediate Color Picker Trigger Button (`data-testid="whiteboard-color-picker-btn"`)**:
   - Place `whiteboard-color-picker-btn` inside `.wb-row` **immediately after `whiteboard-tool-highlighter`** (before `line`/`arrow`/`rect`/etc.)!
   - Why right after `pen` & `highlighter`? At `x < 180px`, `pen`, `highlighter`, and `whiteboard-color-picker-btn` are **100% visible in the viewport on EVERY screen from `375×812` mobile up to `1920×1080` desktop with zero horizontal scrolling required**!
   - Render inside `whiteboard-color-picker-btn`:
     - A clear live color preview circle (`data-testid="whiteboard-active-color-preview"`, `style={{ background: color }}`)
     - Compact label `Màu` (`t('Màu')`) + subtle `▾` caret (`aria-expanded={colorOpen}`, `aria-haspopup="dialog"`, `disabled={!editable}`).
   - Keep the inline quick swatches `whiteboard-color-0..9` in `.wb-row` right after `whiteboard-undo-btn` (just as before) so desktop one-click swatch access and all existing tests continue working seamlessly!

### 3. Full-Spectrum Color Picker Popover (`data-testid="whiteboard-color-popover"`) & Recent Custom Colors
When `whiteboard-color-picker-btn` is clicked (`colorOpen === true` and `editable === true`), render an accessible anchored floating panel `data-testid="whiteboard-color-popover"` (`role="dialog"`, `aria-label={t('Chọn màu bút vẽ')}`) positioned cleanly below `.wb-row` (clamped inside the viewport so it never overflows `375px` mobile screens or clips the bottom bar, `z-index: 40`):
1. **12 Named Preset Swatches Grid**:
   - Renders the 12 studio presets (`data-testid={'whiteboard-popover-color-' + idx}`, `aria-pressed={color.toLowerCase() === preset.hex}`, `title={t(preset.name) + ' (' + preset.hex + ')'}`).
2. **Full-Spectrum Custom Color Picker + Hex Input**:
   - Native color picker input `<input type="color" data-testid="whiteboard-custom-color-input" aria-label={t('Bảng chọn màu tuỳ ý')} value={normalizedHex6(color)} />` — `onChange` immediately updates `color` in real time so Pen, Highlighter, Line, Arrow, Rectangle, Ellipse, and Text can draw in any custom color!
   - Paired `#RRGGBB` text input `<input type="text" data-testid="whiteboard-custom-hex-input" aria-label={t('Mã màu HEX')} maxLength={7} />` + apply button `data-testid="whiteboard-custom-color-apply-btn"` (`t('Chọn màu')`) (also applies on `Enter`):
     - Accepts `3`-digit (`#f0a` -> `#ff00aa`) or `6`-digit (`#12abef` or `12abef` -> `#12abef`) hex codes, validates via `isValidWhiteboardColor`, updates `color`, records into recent colors, and ignores invalid hex strings safely without crashing.
3. **Recent Custom Colors (`localStorage` `'nnc_wb_recent_colors'`, max 8)**:
   - Persist up to `8` deduplicated custom `#rrggbb` colors in `localStorage` under `'nnc_wb_recent_colors'` whenever the user commits/applies a custom color (via `whiteboard-custom-color-apply-btn`, `Enter` in hex input, `change`/`blur` on `whiteboard-custom-color-input`, or when starting a stroke/shape/text on `Board` with a custom color not in the 12 presets!).
   - Render recent color chips (`data-testid={'whiteboard-recent-color-' + idx}`, `aria-label={hex}`, `aria-pressed={color.toLowerCase() === hex}`) inside `whiteboard-color-popover` whenever at least 1 recent color exists.
4. **Smart Auto-Switch to Pen & Popover Dismissal**:
   - Whenever the user picks a color (inline swatch, popover preset, recent color, or custom color) while `tool` is a non-ink tool (`'eraser'`, `'pan'`, or `'laser'`), automatically switch `tool` to `'pen'`! If `tool` is already an ink/shape/text tool (`'pen'`, `'highlighter'`, `'line'`, `'arrow'`, `'rect'`, `'ellipse'`, `'text'`), preserve that active tool and apply the new color!
   - Pressing `Escape` while `colorOpen` is true closes `whiteboard-color-popover` **without** closing `WhiteboardModal`! Clicking/tapping on the canvas (`Board` pointerdown) or outside the popover/trigger also closes `whiteboard-color-popover` cleanly so it never blocks drawing.
   - Maintain the compact 2-row toolbar height (`100dvh`) so bottom bar controls (`whiteboard-add-sticky-idea`, `whiteboard-page-tab-0`) remain 100% unclipped inside the viewport on both `1280×800` and `375×812`.

### 4. Bilingual `src/client/i18n/en.ts`
- Add complete English translations in `src/client/i18n/en.ts` for all new Vietnamese UI strings (`Màu`, `Chọn màu bút vẽ`, `Bảng màu nhanh`, `Bảng chọn màu tuỳ ý`, `Mã màu HEX`, `Chọn màu`, `Màu gần đây`, color names, etc.).

---

## Files Allowed vs Forbidden
- **Allowed**:
  - `src/client/features/whiteboard/ColorPicker.tsx` (new, recommended modular helper to keep `WhiteboardModal.tsx` clean and maintainable!)
  - `src/client/features/whiteboard/WhiteboardModal.tsx`
  - `src/client/features/whiteboard/studio.css`
  - `src/client/i18n/en.ts`
  - `tests/client/whiteboard/whiteboardColorPicker.test.tsx` (new)
- **Forbidden**:
  - Do NOT touch `package.json`, `public/sw.js`, `src/server/*`, `rust/*`, `e2e/*`, or delete/weaken any existing tests.

## Acceptance Criteria & Verification Commands
1. **Pen Color Indicator, Always-Visible `🎨 Màu` Trigger & Preset Compatibility (`whiteboardColorPicker.test.tsx`)**:
   - `whiteboard-tool-pen` displays `whiteboard-pen-color-indicator` reflecting active `color`; `whiteboard-color-picker-btn` sits immediately beside `pen`/`highlighter` with `whiteboard-active-color-preview`; inline `whiteboard-color-0..9` preserve exact hex values for indices `0..7` (`color-2` = `#38bdf8`, `color-4` = `#f43f5e`).
   - Picking any color while on `eraser`/`pan`/`laser` auto-switches `tool` to `'pen'`, while preserving `'highlighter'` / shape / `'text'` when already active.
2. **Custom Full-Spectrum Picker, `#RRGGBB` Hex Input, Recent Colors Persistence & `Escape` Dismissal**:
   - Opening `whiteboard-color-picker-btn` renders `whiteboard-color-popover`; changing `whiteboard-custom-color-input` or submitting `whiteboard-custom-hex-input` (e.g. `#ff00aa` or `12abef`) updates stroke/shape/text color emitted to `upsertWhiteboardElement` and persists `'nnc_wb_recent_colors'` (deduplicated, max 8) across modal remounts; `Escape` closes the popover without closing `WhiteboardModal`.
   - Verify: `npx vitest run tests/client/whiteboard/whiteboardColorPicker.test.tsx tests/client/whiteboard/` exits `0`.
3. **Bilingual `en.ts`, Typecheck, Full Unit Test Suite & Build Gate**:
   - `npm run typecheck && npm test && npm run build` exits `0` across all Vitest files, UTF-8 Vietnamese diacritics are intact, and temporary `dist/` / `test-results/` are cleaned before `agrid ticket submit T-48`.
