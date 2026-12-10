# T-32: [bug] Fix Async Microtask Timing Race in `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx`

## Goal
Eliminate an intermittent parallel-load microtask timing race in `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` (lines 62–70) introduced in `T-31`.

## Root Cause
`resolveTranscription(text)` resolves a 4-microtask async chain (`OfflineWhisperEngine.transcribePcm16k` -> `transcribeAudioVideoFile` -> `onTranscriptEntry` -> `onAutoGenerateMinutes` -> `saveOfflineMeetingNotes`). Under heavy 35-file parallel Vitest CPU contention, `await act(async () => resolveTranscription(text))` can return after the first microtask tick before React paints `'📁 File ghi âm'` and before `saveOfflineMeetingNotes` finishes writing the generated decisions/tasks.

## Exact Fix
In `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` (lines 63–70):
1. Replace synchronous `expect(screen.getByText('📁 File ghi âm')).toBeVisible();` with `expect(await screen.findByText('📁 File ghi âm')).toBeVisible();`.
2. Wrap the `loadOfflineMeetingNotes()` assertions in `await waitFor(async () => { ... });` so both React render and dual-storage persistence settle deterministically across all CPU loads.

## Files Allowed vs Forbidden
- **Allowed**: `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` ONLY.
- **Forbidden**: Any other file. Do NOT run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. `tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` uses `await screen.findByText('📁 File ghi âm')` and `await waitFor(async () => { ... })` around `loadOfflineMeetingNotes()`, and passes 5 consecutive runs with exit `0`.
   - Verify: `npx vitest run tests/client/meeting-notes/offlineAndLivestreamUi.test.tsx` (run 5 times) exits `0`.
2. Full typecheck and test suite pass with zero regressions and clean working tree.
   - Verify: `npm run typecheck && npm test` exits `0`.
