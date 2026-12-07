# T-22: Mobile PlayerWorkspace UX Relayout — Clean Non-Truncated Track Title, Compact Status Strip, Balanced Transport/Volume & Updated Empty-State Copy

## Context & Dependency
Depends on **`T-19` being merged into `main` first** (both touch `src/client/features/player/PlayerWorkspace.tsx`). Must branch from `main` AFTER `T-19` merges.

Addresses items 3, 4, 5, and 6-empty-state from Owner's iPhone Safari UX review (`paste-20261207-121535.png`, `121547.png`, `121559.png`):

## Exact UX & Technical Fixes in `src/client/features/player/PlayerWorkspace.tsx`

1. **Item 3 — Fix Double-End Chopped Song Title (`paste-20261207-121547.png`):**
   - **Root cause:** Inside `<div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">`, the metadata child `<div className="min-w-0 flex-1 text-center sm:text-left">` lacked `w-full` (`max-w-full`). In a `flex-col items-center` container on mobile, `flex-1` applies to vertical height while horizontal width defaults to `max-content`, making a long song title wider than the card and chopping off **both** the left and right ends (`"ỳnh (Version Nữ Hot TikTok) | Trên một chiế"`).
   - **Fix:** Add `w-full max-w-full` to the metadata container (`className="w-full max-w-full min-w-0 flex-1 text-center sm:text-left"`), and change `<h3 data-testid="now-playing-title">` from single-line `truncate` to clean 2-line clamp (`line-clamp-2 break-words text-base font-bold leading-snug tracking-tight text-white sm:text-xl`) so full song titles wrap gracefully up to 2 lines with a proper trailing `…` only if >2 lines, and zero duplicate title elements in our DOM. Also make the vinyl emblem slightly more compact on phones (`h-20 w-20 sm:h-28 sm:w-28`) so metadata & video fit above the fold.

2. **Item 4 — Balanced Transport (`Phát/Tạm dừng` + `Bài tiếp`) & Non-Overlapping Volume Row (`paste-20261207-121535.png`, `121547.png`):**
   - Re-layout the transport & volume bar cleanly for `375px–430px` mobile and `>= 640px` tablet/desktop:
     - On mobile (`< 640px`): center or evenly balance `play-pause-btn` and `skip-next-btn` on a clean primary control row, and place `music-mute-btn` + `music-volume-slider` (`flex-1 min-w-0`) + percentage readout (`w-10 shrink-0 text-right font-mono tabular-nums text-xs`) on a dedicated full-width `flex-nowrap items-center gap-2.5` row (or on `>= 640px` keep transport left and compact volume right on 1 row) so `"85%"` NEVER wraps underneath the slider or gets clipped!

3. **Item 5 — Compact Top Status & Control Strip (`paste-20261207-121535.png`):**
   - Previously, the top header inside `PlayerWorkspace` took ~135px of vertical space on iPhone (icon + `"Trình phát nhạc đồng bộ"` + 2-line subtitle `"Hỗ trợ YouTube, SoundCloud..."` + 3 large wrapping pill rows for `Mọi thành viên được chọn bài`, `🌙 Hẹn giờ tắt`, and `Đồng bộ trực tiếp · RTT 0ms`).
   - **Fix:**
     - Hide the verbose subtitle `"Hỗ trợ YouTube, SoundCloud, MP3/WAV trực tiếp & tải tệp lên"` on mobile (`hidden sm:block`) and tighten card padding on mobile (`p-3.5 sm:p-6`, `gap-3.5 sm:gap-5`).
     - Arrange the status/action chips (`toggle-room-lock-btn` / `room-control-mode-badge`, `SleepTimerControl`, `sync-status-badge`, plus conditional `smooth-rate-badge` / `resync-indicator`) into a **compact, tidy single-row wrap/cluster** with concise padding (`px-2.5 py-1 text-[11px]`) so all 3 main chips fit cleanly without bloated vertical gaps, preserving every `data-testid` and `data-playback-rate` / `data-control-mode` attribute required by existing tests & E2E!

4. **Item 6 Follow-Up — Concise 1-Line Mobile URL Placeholder & Clean Empty-State Copy (`paste-20261207-121535.png`, `add-music-bar-375.png`):**
   - Shorten the `music-url-input` placeholder from the 86-char string (`"Dán link nhạc, YouTube Playlist (?list=...), SoundCloud Set hoặc nhiều link nhiều dòng..."`, which wraps/clips at `"(?"` on a 1-row `375px` mobile textarea!) to a crisp, concise string (~42 chars, e.g. `"Dán link YouTube, SoundCloud, MP3 hoặc Playlist..."`, with matching EN entry in `src/client/i18n/en.ts`) so the **entire placeholder fits on 1 single line at `375px`** without cutting off mid-parenthesis!
   - Confirm empty-state copy under `"Chưa có bài nhạc nào đang phát trong phòng"` does NOT mention `"nhạc mẫu"`.

## Files That MUST NOT Be Modified
- Do NOT touch `src/client/features/account/useCloudLibrarySync.ts` or `src/client/features/library/LibraryPanel.tsx`.
- Clean `dist/` and `test-results/` before `agrid ticket submit T-22` per `.agentgrid/LESSONS.md` §1. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria
1. On `375px`, `390px`, `430px`, `768px`, and `1280px` viewports: `now-playing-title` never clips on the left side (`titleBox.left >= cardBox.left + 8`), wraps up to 2 clean lines (`line-clamp-2`), volume percentage readout sits strictly on the same horizontal row as `music-volume-slider` (`|Δy| <= 4px`), status chips are compact, and empty-state copy no longer mentions `"nhạc mẫu"`.
2. Screenshots at `375px`, `390px`, `430px`, `768px`, and `1280px` attached via `agrid ticket evidence T-22 file ...` showing zero horizontal overflow (`scrollWidth <= clientWidth`) and zero overlapping elements.
3. `npm run typecheck && npm test` and `npm run verify:ui` (all 7 E2E scenarios) exit `0`, and `dist/` + `test-results/` are cleaned before submit.
