# T-33: Bump App Version to `1.7.0` (Milestone M7 Semver), Improve `AppVersionBadge` Readability & Bump PWA SW `nnc-shell-v12`

## Goal
Make the deployed web version vs codebase version unmistakably clear at a glance:
1. Bump `version` in `package.json` (and root `version` fields in `package-lock.json`) from `"1.0.0"` to **`"1.7.0"`** (`1.<milestone>.<patch>`, matching Milestone `M7`) so `__APP_VERSION__` stamps `v1.7.0 · <gitHash> · <dd/MM HH:mm>`.
2. Refine `src/client/features/AppVersionBadge.tsx` (`data-testid="app-version"`) with a subtle high-legibility monospace pill (`pointer-events-none fixed bottom-1 right-2 z-50 select-none rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-slate-200/90 shadow-sm`) so the version badge is crisp and readable across all 12 room themes in both Dark and Light modes without obstructing any UI clicks.
3. Bump `CACHE_NAME` in `public/sw.js` from `'nnc-shell-v11'` to `'nnc-shell-v12'` (and update `tests/client/pwa/pwaInstallAndSw.test.tsx`) so installed PWAs and browsers immediately pick up the `v1.7.0` app shell.
4. Add unit test `tests/client/app/AppVersionBadge.test.tsx` verifying `AppVersionBadge` renders `data-testid="app-version"` and `package.json` version matches `^1\.7\.\d+$`.

## Files Allowed vs Forbidden
- **Allowed**:
  - `package.json`
  - `package-lock.json`
  - `src/client/features/AppVersionBadge.tsx`
  - `public/sw.js`
  - `tests/client/pwa/pwaInstallAndSw.test.tsx`
  - `tests/client/app/AppVersionBadge.test.tsx` (new)
- **Forbidden**:
  - Do NOT alter any other files, `vercel.json`, or `api/*.ts`.
  - Delete `dist/` and `test-results/` (if created during build checks) before `agrid ticket submit T-33`. Never run `git push` or `vercel --prod`.

## Acceptance Criteria & Verification Commands
1. `package.json` and `package-lock.json` root version are `"1.7.0"`; `AppVersionBadge` renders `data-testid="app-version"` with readable pill classes; `public/sw.js` `CACHE_NAME` is `'nnc-shell-v12'`.
   - Verify: `npx vitest run tests/client/app/AppVersionBadge.test.tsx tests/client/pwa/pwaInstallAndSw.test.tsx` exits `0`.
2. Full typecheck, unit test suite, and production build pass with zero errors (and `dist/` + `public/assets/ort/` are cleaned afterwards).
   - Verify: `npm run typecheck && npm test && npm run build` exits `0`.
