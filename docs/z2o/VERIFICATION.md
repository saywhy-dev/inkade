# Inkade Verification Ledger (`z2o` Gate 5 · Offline Sync Engine & Cross-Platform)

- **Branch**: `main` (merged from `feat/offline-sync-engine`, updated with Desktop Tauri standalone pure-offline cold-start closure, Android 15 Release APK full-surface UI/UX verification, and Pre-Release Exhaustive Online/Offline/Boundary & Human-Like Live Audit)
- **Verified Date**: `2026-12-07`
- **Overall Verdict**: **PASS** for Web (Desktop `1440×900` + Mobile `390×844`), Server/Sync, macOS Desktop Tauri GUI, Android 15 Release APK (`g1scan`), Browser Clipper MV3, and CLI/ADE Bridges (with 2 explicit host/release manual boundaries documented in Section 5)

---

## 1. Multi-Platform Live Runtime Verification Matrix

| Surface / Carrier | Build Mode & Runtime Driver | Real-Runtime Flows Probed | Result |
| :--- | :--- | :--- | :--- |
| **Web / PWA (`apps/web`)** | Production `apps/web/dist` · Real Chromium (Playwright) + Workbox SW + IndexedDB (`Dexie`) + Web Locks + MiniSearch Worker | Offline cold reload (`AuthGate` session snapshot + instant 401/403 wipe), SW transitive prewarm (`inkade-lazy-assets`) serving unvisited cold-reloaded routes (`/library`, `/tasks`, `/inbox?tab=clips`, `/trash`, `/docs/:id`) + offline Cmd+K CJK search, offline `/docs/new` CJK title & post-materialization offline meta edits + 3× rapid flapping convergence, HTTP 413 push DLQ isolation & Retry recovery, HTTP 500 error-state + Retry recovery, extreme payload / XSS / 60-tag collapsible strip / Space A↔B scope isolation / readonly embed lock, `pagehide` 60ms zero-loss flush, 18× viewport×theme×skin craft & WCAG 2.1 AA contrast/ARIA, mobile `390×844` 1-tap `TaskDetailDrawer`. Human-like live audit Round 4: **31/31 PASS** + delegated Visual QA **`0 P0 / 0 P1 / 0 P2`** | **PASS** (99/99 Playwright E2E + WCAG AA + Round 4 Live QA) |
| **Server Sync Engine & L5 Security (`apps/server`, `packages/core`, `packages/db`)** | Isolated live Bun server + SQLite WAL/FTS5 + Scoped Agent Tokens | Cross-space `pdf_annotation` IDOR, cross-doc attachment rebinding hijack, `document.create` out-of-scope existence oracle, zero-space bootstrap/template/blob-staging isolation + per-principal quota, `highlight_comment.delete` secondary-ref IDOR, `highlight.create` idempotency collision leak, principal-bound `cvrPlanCache`/`bootstrapCache`, `allowedKinds`/`tagAllowlist` tombstone filtering, Mode C 9-entity 12-char REST nanoid sync push, permanent `SyncPushErrorCode` SSOT, `merge3` lone-CR/trailing-`\n` auto-merge, constant-time `X-Inkade-Sidecar-Secret` + trusted native shell origin exemption under `INKADE_SANDBOX_SAME_SITE` | **PASS** (10/10 L5 security repros + 16/16 AST mutation targets) |
| **Desktop Tauri v2 + `$bunfs` Sidecar (`apps/desktop`, `apps/server`, `apps/web`)** | Standalone `inkade-desktop` (`--features tauri/custom-protocol`, embeds `apps/web/dist` on `tauri://localhost`, zero dev server / zero external server) + `83.89 MiB` `$bunfs` Sidecar (`cwd=/`) · Real macOS arm64 GUI driven via Cua Driver | **Cold-start fresh profile** (`~/Library/Application Support/app.inkade.desktop` empty) → `DesktopModeOnboarding` 1-click Local Standalone auto-spawns Sidecar & enters `/daily`; **Relaunch** auto-starts Sidecar with zero modal → `/daily` with green SSE `"实时同步"` & green SyncEngine `"已同步"`; **Cross-origin write** (`tauri://localhost` → `http://127.0.0.1:<port>`) creates & auto-saves `"Mac Offline Side"` persisted in SQLite `inkade.db`; **`Cmd+R` reload** re-hydrates Sidecar secret via `get_sidecar_status` (zero 403, doc intact); **Quit** stdin EOF watchdog exits Sidecar with zero orphan processes; 4 GUI screenshots passed read-only visual QA (`0 P0 / 0 P1`) | **PASS** (`cargo test 6/6`, `--smoke`, live macOS GUI verified) |
| **Mobile Android Native + WebView (`apps/mobile`, `apps/web`)** | Real standalone **`arm64-v8a` Release APK** (`./gradlew assembleRelease`, bundled Hermes JS + 296 `web-dist` assets, zero Metro) on **Android 15 Pixel 7 ARM64 emulator** (`g1scan`, **hardware GPU `-gpu host`**) | **All 4 native screens** (`connect.tsx`, `capture.tsx`, `shell.tsx`, `web.tsx`) + **all 6 populated WebView routes** (`/daily`, `/docs/:id`, `/library`, `/tasks`, `/inbox`, `/settings`) across Light/Dark OS toggle, Gboard IME open, Share Intent (`ACTION_SEND` incl. oversize payload sticky CTA), true Airplane Mode + force-stop cold relaunch (2.5s, single offline banner), offline FTS5 search → tap hit → WebView `/docs/:id`, 1-tap `TaskDetailDrawer`, Mermaid v11 `htmlLabels: false` + `getScreenCTM()` self-healing `viewBox` (all 3 nodes + arrows centered & unclipped) + KaTeX `E = mc²`, reconnect outbox flush, Server A → Server B zero-leak isolation, and `0` logcat crashes. Human-like live audit Round 6: **16/16 PASS** + delegated Visual QA **13/13 screenshots `PASS (0 P0 / 0 P1 / 0 P2)`** | **PASS** (Release APK + hardware GPU + Round 6 Visual QA 13/13) |
| **CLI & ADE Bridges (`packages/cli`, `dist/ade-plugins`)** | Live Sidecar + `local-server.json` discovery + stdio MCP transport | Origin-pinned `X-Inkade-Sidecar-Secret` + `lstatSync` symlink check, strict JSON-RPC 2.0 error framing on stdout, unified discovery across `mcp`/`doctor`/`hook`/`watch`, 7 ADE plugin bundle builds | **PASS** |
| **Browser Clipper (`apps/clipper`)** | MV3 build verification + real Chromium extension E2E (`e2e/clipper-real-extension.spec.ts`) | `chrome`/`firefox`/`root` runtime split (`content-loader.js <= 15KB`), one-click `/clipper/pair` pairing, highlight/mirror roundtrip, offline queue policy mutation tests | **PASS** |

---

## 2. Live Runtime Bugs Uncovered & Fixed in Standalone Desktop & Android Release Audits

### Desktop Tauri Standalone GUI Audit (macOS arm64)
1. **Cold-start pure-offline gap (`apps/web/src/components/AuthGate.tsx`, `apps/web/src/lib/desktop-runtime.ts`)**: Wired Tauri cold-start mode detection, `DesktopModeOnboarding` first-run flow, returning `"local"` auto-start, `Cmd+R` Sidecar secret re-hydration, and `pwa-update.ts` Tauri SW exclusion.
2. **Cross-origin mutation 403 (`apps/server/src/routes/sandbox-host.ts`, `apps/server/src/app.ts`)**: `INKADE_SANDBOX_SAME_SITE` rejected all `tauri://localhost` mutations even with valid `X-Inkade-Sidecar-Secret`. Added constant-time secret + trusted native shell origin exemption and exposed chunked-upload headers in CORS.
3. **Split-origin SSE broken (`apps/web/src/components/shell/useAppShellLifecycle.ts`)**: Removed hardcoded `baseUrl: getAppBasePath()` override on `useInkadeRealtimeSync` so SSE inherits the active SDK connection config (Sidecar, remote desktop, or web).

### Android 15 Release APK Full-Surface UI/UX Audit (Run 1 → Run 3)
1. **Release cleartext policy block (`apps/mobile/plugins/with-android-offline-webview.js`)**: Added `withAndroidManifest` `android:usesCleartextTraffic="true"` so Release APKs connect to self-hosted LAN/Tailscale/loopback HTTP servers.
2. **Native Dark Mode permanently stuck in Light (`packages/core/src/mobile-bridge.ts`, `apps/web/src/lib/mobile-shell.ts`, `apps/mobile/src/shell/useWebShellController.ts`, `apps/mobile/app/web.tsx`)**: Preserved `theme_sync.preference: "system"` across WebView → Native bridge and removed duplicate `<StatusBar>` in `web.tsx`.
3. **Android 15 edge-to-edge IME occlusion & status bar bleed (`apps/mobile/src/shell/useKeyboardInset.ts`, `apps/mobile/app/{connect,capture,shell}.tsx`)**: Added live Android IME inset avoidance, outer `paddingTop: insets.top` clipping on `connect.tsx`, auto-scroll on error/search focus, and `keyboardShouldPersistTaps="handled"`.
4. **Bundled RPC SSE 8s timeout storm (`apps/web/src/lib/mobile-shell.ts`, `apps/web/src/components/shell/useAppShellLifecycle.ts`)**: Disabled browser SSE when `isBundledMobileRpcBridge()` is active so native `SyncEngine` owns sync without false reconnect banners.
5. **Native visual/a11y/state polish (`apps/mobile/src/theme/tokens.ts`, `MobileShellPrimitives.tsx`, `HoldConfirmButton.tsx`, `ToastHost.tsx`, `errors.ts`, `useOfflineSearch.ts`, `shell.tsx`)**: Upgraded WCAG AA semantic colors & input/button borders, raised touch targets to `>= 46–48dp`, fixed dark-mode `Switch` thumb/track contrast, hid resting `HoldConfirmButton` bottom rail, fixed offline vs `"同步中…"` contradiction, added friendly transport error hints, and surfaced FTS5 search status/errors/clear button.
6. **Web mobile UX polish & `/tasks` resilience (`apps/web/src/features/shared/task-presenters.ts`, `TasksFilterBar.tsx`, `TaskItemRowActions.tsx`, `AppShell.tsx`, `WorkspaceLayout.tsx`, `AppearanceSettings.tsx`, `InboxView.tsx`, `MobileNavChrome.tsx`)**: Added defensive `getTaskPriorityStyle` across 9 callers, unhid mobile 1-tap `TaskDetailDrawer` button, localized Tasks filter chips, hid `MobileNavChrome` and desktop Shell Style card on mobile `/settings`, hid desktop `C` `<Kbd>` on narrow `/inbox`, and bumped `+` FAB to `size-10`.

### Pre-Release Exhaustive Online/Offline/Boundary & Human-Like Live Audit (Web Round 1–4 & Android 15 Round 1–6)
1. **Inline title caret-jump & CJK truncation P0 (`apps/web/src/features/shell/InlineDocumentTitle.tsx`, `useDocumentTocAndScroll.ts`, `apps/clipper/src/ui/popup/usePopupDraftPersistence.ts`)**: `useDebounceCallback` (`usehooks-ts` v3) memoizes on `[func, delay, options]`; passing an inline arrow changed `scheduleCommit` on every render and re-ran `useLayoutEffect`, resetting DOM text and caret to offset `0`. Stabilized callbacks via `useCallback` + wired offline `useLocalFirstPatchDocumentMeta` / `useLocalFirstTrashRestoreDocument` across `useDocumentSaveAndOutlineMutations.ts` and `useDocumentMetaMutations.ts`.
2. **In-flight `/docs/new` materialization body drop (`apps/web/src/features/docs/useDocumentLocalDraftLifecycle.ts`, `document-draft-persistence.ts`)**: Stopped passing pre-`await` `persistedContent` into `finalizeCreatedDocument`; now reads live `editorRef.current?.flushMarkdown() ?? latestDraftRef.current` so body text typed while `POST /api/v1/documents` is in flight is preserved and persisted immediately.
3. **AuthGate ↔ WebSyncProvider reachability & non-clobber online hydration (`apps/web/src/components/AuthGate.tsx`, `WebSyncProvider.tsx`, `lib/auth-reachability.ts`, `packages/sdk/src/react/sync-query-bridge.ts`, `sync-provider.tsx`)**: Kept a consistent wrapper across online/offline transitions (preventing React remount of `WebSyncProvider`/editors), symmetrically reconciled `engine.setOnline(!isAuthOfflineFallbackActive() && browserOnline)`, suppressed duplicate WebView offline banners inside native mobile shell, exposed `data-sync-bootstrapped` on `SyncStatusPill`, and guarded online `hydrateQueryClientFromReplica` so pre-pull local replicas never clobber live REST `savedViews`, `spaces`, `templates`, `tasks`, `dailyOutline`, or server-paginated `/trash` infinite queries.
4. **Android 15 WebView Mermaid SVG micro-speck & `getBBox()` shift/clip P0 (`packages/editor/src/core/mermaid-theme.ts`, `MermaidZoomView.tsx`, `CodeBlockNodeView.tsx`, `MermaidBlock.tsx`)**: Switched Mermaid v11 to top-level `htmlLabels: false` (eliminating `<foreignObject>` & offscreen GPU tile blowup) and added `fitMountedMermaidSvgViewBox` (self-healing corrupted `viewBox` via `getBoundingClientRect()` + `getScreenCTM().inverse()` when Chromium/WebView `getBBox()` ignores ancestor `<g transform>`). Verified all 3 nodes + arrows + rounded bottom border centered and unclipped on real Android 15 WebView (`05b-webview-doc-detail-scrolled.png`).
5. **Mobile 1-tap `TaskDetailDrawer` & 60-tag strip viewport fit (`apps/web/src/features/tasks/TasksVirtualList.tsx`, `apps/web/src/features/docs/InlineTagPillEditor.tsx`)**: Enabled 1-tap `TaskDetailDrawer` on `< md` mobile viewports and tightened `STRIP_COLLAPSED_TAG_LIMIT` to `5` so `+N` and `+ 添加标签` never clip at `1280px`.
6. **Two permanent complex-scenario E2E suites (`e2e/pre-release-offline-chaos.spec.ts`, `e2e/pre-release-boundary-security-mobile.spec.ts`)**: Added 7 deterministic zero-`waitForTimeout` tests covering SW transitive prewarm cold-offline unvisited routes + CJK search, offline `/docs/new` CJK typing + post-materialization offline title edit + 3× flapping convergence, HTTP 413 DLQ isolation & Retry recovery, extreme payload / XSS / Mermaid + KaTeX + 60-tag strip, HTTP 500 error-state + Retry recovery, Space A↔B scope isolation + readonly embed lockdown, and mobile `390×844` online/offline zero overflow + 1-tap `TaskDetailDrawer`.

---

## 3. Automated Verification Gate Evidence

All workspace gates re-executed end-to-end and passed on `main` after all fixes:
- `bun run check:static`: **9/9 PASS** (`licenses`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps` — 0 cycles)
- `bun run typecheck`: **3/3 PASS** (`workspaces`, `scripts`, `e2e`)
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors)
- `bun run test`: **1583 pass, 0 fail** across `348/348` files (6 parallel shards + 4 isolated perf suites)
- `bun run check:coverage`: **8/8 core coverage ratchet baselines PASS** (`core` 90.66%, `db/repositories` 92.21%, `server/auth` 87.22%, `server/mcp` 87.24%, `server/realtime` 98.47%, `clipper-core` 83.53%, `mobile` 82.43%, `sync-engine/core` 77.53%)
- `bun run test:mutation`: **531/583 killed (91.08%)** across **16/16** security/core targets
- `bun run test:e2e`: **99/99 PASS** (`2.0m`, including `a11y-contrast-gates`, `layout-craft-gates`, `offline-sync-chaos`, `pre-release-offline-chaos`, and `pre-release-boundary-security-mobile`)
- `bun run scripts/check-web-bundle-budget.ts`: **PASS** (0 hard guardrail violations)
- `bun run build:plugins`: **PASS** (7 ADE plugin bundles)
- `bun run scripts/build-sidecar.ts --smoke` & `cargo test`: **PASS** (`$bunfs` 83.89 MiB smoke + 6/6 Rust tests)
- Android Release APK (`./gradlew assembleRelease`) & Round 6 live audit: **16/16 functional PASS** + **13/13 screenshots `PASS (0 P0 / 0 P1 / 0 P2)`**

---

## 4. Defect Playbook & External Memory Compounding

- Recorded durable cross-platform pitfalls (Tauri `INKADE_SANDBOX_SAME_SITE` cross-origin secret exemption, Android Release `usesCleartextTraffic`, Android 15 edge-to-edge IME inset, WebView `theme_sync` `preference` preservation, bundled RPC SSE exclusion, and dark-mode Android `Switch` contrast) into BB Evolve external project memory (`evolve_record`).
- Authored Skill evolution proposal addressing the 4 multi-carrier Gate 5 verification blind spots (awaiting human review before mutating `SKILL.md`).

---

## 5. Honest Remaining Manual / Release Boundaries

1. **Physical iOS Xcode Archive & Device Run**: iOS native Swift module (`InkadeOfflineShellModule.swift`) and Expo config plugin (`with-ios-web-dist.js`) are statically verified and unit-tested (including `clearWebViewStorage` and defensive `<base href="/" />` injection), while signed `.ipa` archiving and physical/simulator WKWebView testing require an Apple signing identity & Xcode release environment (`mobile_ios`: `blocked`).
2. **Signed Desktop Installers & Round 3 `.app` GUI Rebuild**: `apps/desktop/src/markdown-mirror.ts` containment, `$bunfs` Sidecar runtime (`apps/server`), and `<base href="/" />` asset resolution were re-verified in Round 3, while a full macOS `.app` GUI rebuild/relaunch and signed `.dmg`/`.msi`/`.nsis` release installers remain outside Round 3 (`desktop_macos`: `partial` for Round 3; baseline GUI verified in Round 1).

---

## 6. Gate 5 Round 3 · All-20 Cross-Platform Blind Audit & Remediation (`fix/g5-all-20-remediation`, `2026-12-08`)

- **Base Commit**: `main@8228557a` (integrating 27 valid code fixes from `fix/g5-round2-remediation@892545b5` + independent root-cause & variant remediation for all 20 confirmed defect families)
- **Overall Round 3 Verdict**: **PASS** across `web_desktop`, `web_mobile_390`, `server_sync_sidecar_mcp`, `clipper_mv3`, and `mobile_android` (real Android 15 Release APK on isolated `emulator-5556`, physical phone `833d282b` untouched); **partial** on `desktop_macos`; **blocked** on `mobile_ios` (no Xcode Simulator/device run).

### 6.1 20/20 Defect Family Remediation & Permanent Gate Ledger

| # | Severity | Defect Family | Root Cause & Fix Summary | Permanent Test / CI Gate | Revert Proof |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **#1** | **P0** | `SYNC-D1` conflict resolution stuck forever & `pruneAppliedMutationsOlderThan` dead code | `resolveConflictKeepLocal`/`resolveConflictManualMerge` reused original `mutationId` (re-hitting cached conflict); server cached `conflict`/`rejected` rows and never pruned `sync_applied_mutations`. Fixed by minting fresh `mutationId` in `packages/sync-engine/src/core/engine.ts`, excluding `conflict`/`rejected` from server idempotency cache, and wiring periodic `pruneAppliedMutationsOlderThan` in `apps/server/src/services/sync/sync-push-service.ts`. | `packages/sync-engine/src/core/engine.test.ts`, `apps/server/src/services/sync/sync-push.test.ts` | **RP-1 PROVEN** (`1 -> 0`) |
| **#2** | **P0** | `CP-CLIPPER-01` Clipper offline queue cross-server/account replay | `inkade:clipper:offline-queue` lacked target connection scope binding. Added leaf `apps/clipper/src/shared/storage/scope.ts`, tagged items with `targetScope`, blocked foreign-scope replay in `flushOfflineQueue`/`retryOfflineQueueItem`, and purged foreign items on re-pair in `saveClipperSettings`. | `apps/clipper/src/core/offline-queue.test.ts`, `apps/clipper/scripts/verify-bundles.ts` (`content-page-ui.js=1432.7KB`) | **RP-5 PROVEN** (`1 -> 0`) |
| **#3** | **P0** | `CP-WEB-07`/`08` Web `AuthGate` stale snapshot & `sync-runtime` `lastActive` fallback | Added non-secret `inkade_session_hint` cookie binding on `GET /api/v1/whoami` (cleared on `/api/auth/sign-out`), strict `authBinding` verification in `apps/web/src/lib/session-snapshot.ts`, and removed blind `lastActive` namespace inheritance in `apps/web/src/lib/sync-runtime.ts`. | `apps/web/src/components/AuthGate.test.tsx`, `apps/web/src/lib/sync-runtime.test.ts` | **RP-6 PROVEN** (`1 -> 0`) |
| **#4** | **P1** | Cross-carrier nested cold-start deep-link blank screen (`/docs/<id>`, `/docs/new`, `/settings/*`) | `apps/web/index.html` emitted `./assets/*` without `<base href="/" />`. Added canonical `<base href="/" />` in `apps/web/index.html`, deduplicated `<base>` in `apps/server/src/routes/static-spa.ts`, and added defensive `<base href="/" />` injection in Android/iOS native offline shell modules; rebuilt `apps/web/dist` and Android Release APK. | `apps/server/src/sidecar-runtime.test.ts`, Android 15 `emulator-5556` `repro-d1.sh` (`exit=0`, `uniq=179`, `/docs/new` `uniq=102`) | Verified via `repro-W2B-1`/`2` & Android cold-start flip (`1 -> 0`) |
| **#5** | **P1** | `SYNC-D2` Batch HTTP 400 infinite retry loop | Transport-level HTTP 400 failed the entire batch with backoff instead of isolating the poison mutation. Added binary bisection on batch HTTP 400 in `packages/sync-engine/src/core/engine.ts` so only the single malformed mutation dead-letters while siblings apply cleanly. | `packages/sync-engine/src/core/engine.test.ts` | Covered by `engine.test.ts` + `repro-SYNC-D2` (`exit=0`) |
| **#6** | **P1** | `CP-IOS-04` iOS missing `clearWebViewStorage` | Added `AsyncFunction("clearWebViewStorage")` wiping `WKWebsiteDataStore.default()` and `HTTPCookieStorage.shared` in `apps/mobile/modules/inkade-offline-shell/ios/InkadeOfflineShellModule.swift` and updated `clearOfflineShellWebViewStorage()` to return `Promise<boolean>`. | `apps/mobile/src/__tests__/mobile-offline-sync.test.ts` | Runtime wrapper locked (`mobile-offline-sync.test.ts`); Swift static-only (`mobile_ios: blocked`) |
| **#7** | **P1** | Command Palette active item `bg-accent` contrast collapse (`xp`, `modern-apple`, `windows-98`) | Removed hardcoded `text-foreground` override on `CommandEntryRow` titles and enforced `--cui-popup-item-highlight-foreground` inheritance across highlighted command/popup items in `packages/ui/src/control-ui/control-ui.css`. | `e2e/a11y-contrast-gates.spec.ts` (opened Command Palette active item across all 10 skins × light/dark) | Verified via zero-exemption `test:e2e:a11y` (FAIL -> PASS) |
| **#8** | **P1** | `windows-98` dark-mode contrast failures (wikilink, inline `code`, `SegmentedControl`, Shiki tokens, muted labels) | Darkened `--muted-foreground` in `packages/ui/src/vendor/skins/windows-98/theme.css`, added fixed-light `.dark [data-skin="windows-98"]` overrides in `control-ui.css` and `packages/ui/src/theme/shiki.css`, and integrated Round 2 surface-aware foreground tokens. | `bun run check:css-tokens`, `e2e/a11y-contrast-gates.spec.ts` (zero exemptions) | Verified via zero-exemption `test:e2e:a11y` (FAIL -> PASS) |
| **#9** | **P1** | `SB-01` Mobile Native Bridge `/api/auth/*` allowlist widening | Restricted `isAllowedBridgeApiPath` in `apps/mobile/src/api/native-http-bridge.ts` to `/api/v1/*` and exact `/api/auth/sign-out` and rejected embedded `//` paths. | `apps/mobile/src/__tests__/mobile-offline-sync.test.ts` | Locked in `mobile-offline-sync.test.ts` |
| **#10** | **P2** | `G5A-06` Blank `/docs` parent route | Added `/docs` index redirect to `/library` in `apps/web/src/router.tsx`. | `e2e/a11y-contrast-gates.spec.ts` (`/docs` redirect assertion) | Verified via `repro-W2B-3` (`exit=0`) & E2E |
| **#11** | **P2** | Android D2 native `shell.tsx` IME 46px occlusion of `"立即同步队列"` | Android 15 edge-to-edge `Keyboard.keyboardDidShow` omitted `insets.bottom` (~24dp). Extracted pure `resolveAndroidKeyboardInset` in `apps/mobile/src/shell/keyboard-inset.ts` adding `bottomSafeAreaInset` + `4dp` safety margin, wired `useKeyboardInset.ts`, and added focus re-scroll in `apps/mobile/app/shell.tsx`. | `apps/mobile/src/__tests__/mobile-offline-sync.test.ts`, Android 15 `emulator-5556` `repro-d2.sh` (`overlap=0px`, 46px clearance) | **RP-7 PROVEN** (`1 -> 0`) |
| **#12** | **P2** | `SYNC-D3` Proxy HTTP 413 dead-lettered tiny healthy mutations on attempt #1 | Distinguished genuinely oversized single mutations (`>= 16 KiB`) from proxy-level 413 rejections in `packages/sync-engine/src/core/engine.ts`, keeping small mutations pending with retry backoff instead of immediate DLQ. | `packages/sync-engine/src/core/engine.test.ts`, `e2e/pre-release-offline-chaos.spec.ts` | Covered by `engine.test.ts` + E2E chaos suite |
| **#13** | **P2** | `CP-CLIPPER-03` Clipper `tag-cache` & popup draft cross-account leakage | Scope-tagged `apps/clipper/src/shared/storage/tag-cache.ts` and cleared foreign tag cache & popup/ADE drafts on server/token change in `apps/clipper/src/shared/storage/settings.ts`. | `apps/clipper/src/core/offline-queue.test.ts` | **RP-5 PROVEN** (`1 -> 0`) |
| **#14** | **P2** | Web A11y & minor contrast (`InlineMath`, `MathBlock`, `TasksSavedViewsBar`, `DailyDateNavPopover`, `CommandSearchHeader`, `modern-apple` light, `github-light` Shiki) | Replaced overriding `aria-label` with `.sr-only` labels on math views & search mode toggle, aligned `TasksSavedViewsBar` `aria-label` (removing unused `tasks.savedViewsLabel` i18n key), remapped sub-4.5:1 `github-light` Shiki colors in `packages/editor/src/core/shiki-highlighter.ts`, fixed `modern-apple` muted foreground & `CommandEntryRow`/`<Kbd>` contrast, and **removed `RATCHET_RULE_CAPS` exemptions** from `e2e/a11y-contrast-gates.spec.ts`. | `e2e/a11y-contrast-gates.spec.ts` (0 critical/serious WCAG 2.1 AA exemptions), `bun run check:i18n` | Verified via zero-exemption `test:e2e:a11y` (FAIL -> PASS) |
| **#15** | **P2** | `CP-MOB-01`/`03` & `CP-ASYM-02` Mobile cross-process SQLite orphan DBs & stale `whoamiCache` | Added durable cross-process SQLite namespace registry (`inkade-mobile-sync-registry.db`) + KV mirror in `apps/mobile/src/storage/sync-sqlite-store.ts` so `purgeAllMobileSyncStores` enumerates and purges all prior namespaces across restarts; cleared `whoamiCache` on `purgeMobileLocalSessionData` and `setConnectionError`. | `apps/mobile/src/__tests__/mobile-offline-sync.test.ts` | Verified via `repro-CLIENT-PURGE-MOBILE-03` (`exit=0`) & unit suite |
| **#16** | **P2** | `CP-WEB-05`/`06`/`01` Weak snapshot schema & cross-account localStorage draft/queue leakage | Added strict `validateCachedWhoAmI`, `clearAllUserScopedLocalStorage()` (including prefix sweep for `inkade:qc-offline-queue*`, `inkade:qc-cached-spaces*`, drafts, tabs, recent visits) on sign-out / login / token switch in `apps/web/src/lib/api.ts`, and `ownerTokenHash` tagging in `apps/web/src/features/shell/new-doc-draft.ts`. | `apps/web/src/components/AuthGate.test.tsx`, `apps/web/src/features/shell/new-doc-draft.test.ts` | Verified via `repro-CLIENT-PURGE-WEB-01/05/06/07/08` (`exit=0`) |
| **#17** | **P2** | `SB-02` Sidecar secret gate omitted `/api/auth/*` | Extended `isProtectedSidecarSurface` in `apps/server/src/app.ts` to protect `/api/auth` and `/api/auth/*` with `X-Inkade-Sidecar-Secret`. | `apps/server/src/sidecar-runtime.test.ts` | **RP-8 PROVEN** (`1 -> 0`) |
| **#18** | **P0** | `POST /api/v1/sync/push` idempotency cache leaked full document across principals | Scoped `appliedMutations` & `clientAliases` keys with `buildScopedIdempotencyClientKey(principal, clientId)` (actor + scope fingerprint) in `apps/server/src/services/sync/sync-push-service.ts`. | `apps/server/src/services/sync/sync-push.test.ts` | **RP-2 PROVEN** (`1 -> 0`) |
| **#19** | **P1** | Zero-scope write tokens (`spaceIds: []` / `allowedKinds: []`) bypassed write guards | Added canonical `hasEmptyWriteScope` / `assertEffectiveWriteScope` in `apps/server/src/services/scope-guard.ts` and enforced across `attachment-service.ts`, `routes/v1/sync.ts`, `ai-rewrite-service.ts`, and `workspace-health-service.ts`. | `apps/server/src/security/pre-launch-regression-gates.test.ts` | **RP-3 PROVEN** (`1 -> 0`) |
| **#20** | **P1** | Desktop `markdown-mirror.ts` unlinked manifest `relativePathByDocId` without `targetDir` containment | Added `isSafeMirrorRelativePath` & `resolveContainedMirrorPath` containment checks before every read/write/unlink in `apps/desktop/src/markdown-mirror.ts`. | `apps/desktop/src/sidecar-migration.test.ts` | **RP-4 PROVEN** (`1 -> 0`) |

### 6.2 Round 3 Full CI Gate & Live Verification Summary

- `bun run check:static`: **9/9 PASS** (`licenses`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps`)
- `bun run typecheck`: **3/3 PASS** (`workspaces`, `scripts`, `e2e`)
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors, 0 warnings)
- `bun run test`: **1597 pass, 0 fail** across `348/348` files (6 parallel shards + 4 isolated perf suites)
- `bun run test:e2e`: **103/103 PASS** (`2.6m`, including zero-exemption `e2e/a11y-contrast-gates.spec.ts` and `e2e/clipper-real-extension.spec.ts`)
- `bun run build:web` & `scripts/check-web-bundle-budget.ts`: **PASS**
- `bun run --cwd apps/clipper build` & `apps/clipper/scripts/verify-bundles.ts`: **PASS** (`chrome/firefox/root: OK`, `content-loader.js=2.7KB`, `content-page-ui.js=1432.7KB`)
- Android 15 Release APK (`apps/mobile/android/app/build/outputs/apk/release/app-release.apk`, 112M) on `emulator-5556` (`g1scan -read-only -port 5556 -gpu host`, physical phone `833d282b` untouched): **`repro-d1.sh` exit=0 (`uniq=179`), `/docs/new` cold-start (`uniq=102`), `repro-d2.sh` exit=0 (`overlap=0px`, 46px clearance), 3/3 screenshots visual QA PASS**, emulator cleanly shut down (`adb devices` empty)
- Revert / Re-Seed Fault Proofs: **8/8 PROVEN** (`RP-1..RP-8`: every reverted fix caused its permanent test to fail `exit=1` and returned `exit=0` with byte-identical SHA-256 upon restore)

---

## 7. Gate 5 · Native-First Enterprise Mobile Workspace (`feat/mobile-native-first`, `2026-12-08`)

- **Branch**: `feat/mobile-native-first` (off `main@51b7c9b9`)
- **Living Spec & Architecture Plan**: `docs/z2o/specs/mobile-native-first.md`, `docs/MOBILE-ARCHITECTURE.md`（历史归档：`docs/archive/MOBILE-NATIVE-ARCHITECTURE-PLAN.md`）
- **Release Artifact**: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (`51 MiB`, `arm64-v8a` Release APK, Hermes + bundled `web-dist`, zero Metro, zero legacy `app/web.tsx`)
- **Emulator Target**: Isolated Android 15 AVD `g1scan` (`-read-only -port 5556 -gpu host`; physical phone `833d282b` untouched; cleanly shut down after every run)

### 7.1 Carrier Matrix Verdict

| Carrier | Verdict | Build Mode | Evidence Summary |
| :--- | :--- | :--- | :--- |
| **`mobile_android`** | **PASSED** | `release-apk-arm64` (`51 MiB`) | **4-round adversarial UI/UX & live bug-hunt convergence**: Round 1 (25 screens + spec review) → Round 2 (31 screens + 25/25 functional assertions + caught `P1-Live-Scroll` & Dark `LegendList` `P0-1`) → Round 3 (32/32 screens, touch-swipe `+1480px` proven, mounted Dark Mode repaint proven) → Round 4 targeted 6-screen sign-off: **`PASS (0 P0 / 0 P1 / 0 P2)` across all 32/32 screens**, **0 crashes / 0 JS errors / 0 SQLite errors / 0 app Chromium errors** across 47,442+ logcat lines. |
| **`web_desktop` & `web_mobile_390`** | **PASSED** | `production-dist` | Bare chromeless `/mobile-editor/$docId` lazy chunk (`33 KB`) + mobile browser PWA `16px` prose parity; `check-web-bundle-budget.ts` PASS; **103/103 Playwright E2E PASS** (including zero-exemption WCAG 2.1 AA a11y gates). |
| **`packages/core` & `packages/editor`** | **PASSED** | Workspace unit + static gates | 7 zero-DOM modules + canonical `appearance-tokens.ts` + Bridge v2 (`outline_batch`, `dispatch_selection.intent`) extracted into `@inkade/core` with 0 duplicate files in `@inkade/editor`; `check:static` **9/9 PASS**, `typecheck` **3/3 PASS**, `lint` **0 errors**, `bun run test` **1,700/1,700 PASS** (369 files + 4 isolated perf suites). |
| **`mobile_ios`** | **BLOCKED** | `static-and-unit-only` | Host Xcode iOS Simulator runtime (`SimRuntime.iOS-18-6`) unavailable on this machine; iOS-safe Swift/JS contracts, `Platform.select` fonts, and 44pt touch target helpers unit-tested (`121+` mobile tests). |

### 7.2 Key Real-Device Functional & Adversarial Fixes Proven Live (Rounds 1 → 4)
1. **Clean-Install Auth Gate (`P0-Live-1`)**: Bare `inkade://` on fresh install routes via `/` -> `/connect` (`leakedToDaily=false`), guarded by `(tabs)/_layout.tsx`.
2. **Dual-Engine Outline Integrity (`Spec P0-1` & `Live P1`)**: Fixed `useOutlineEditorView.ts` live `readOnly` toggle (`setProps({ editable })` + `OutlineItemNodeView.syncReadOnly()`), wired `outline_batch` via `useLocalFirstOutlineBatch`, verified on real Android 15 that editing + indenting `Q4 Mobile Release Outline` preserves **4/4 original `nodeId`s and attached `AdeThreadBinding` anchors** on Server A (`docVer=4`).
3. **Android 15 WebView Touch-Swipe Scrolling (`P1-Live-Scroll`)**: Added `nestedScrollEnabled` / `scrollEnabled` on `EditorCanvasWebView` and eliminated CSS double-scroll-container trap in `apps/web/src/index.css`; verified real finger swipe (`input swipe 540 1650 540 650 350`) scrolls **`+1480px`** while `DocumentQuickViewCard` auto-hides cleanly on scroll and 3-column Markdown tables fit without clipping.
4. **Mounted Tab Dark Mode Repaint (`P0-1`)**: Added `extraData` across all `<LegendList>` instances and extracted theme-reactive row components (`ThreadBindingCard`, `InboxTriageRow`, `LibraryDocumentRow`, `SearchResultRow`, `TaskListRowItem`); verified instant Dark Mode repaint across all mounted tabs without app restart (`92.3%–93.5%` dark pixels, 0 white card bleed, 0-delta-E `#141517` Article Reader & Quick Capture).
5. **Enterprise Native Craft (`0 P0 / 0 P1 / 0 P2` across 32/32 screens)**: Opaque `MobileRow` swipe surface (0 tray bleed), docked 4-button auto-hiding reader bar, live Thread Approval Sheet (`拒绝` + `批准并应用` -> `POST /api/v1/thread-bindings/:id/approve` 200 + soft-wrapped diff + duplicate fence stripped), `MobileUndoToast` safe Undo order (stays on `/doc/[docId]`), Hermes deterministic Chinese dates, 0dp `KeyboardStickyView` (`forwardRef`-fixed) toolbar seam above Gboard, Android 15 gesture-bar safe-area shields (`y2=2337`), inset rounded accent pills (0 corner hooks), slab-free inline code/wikilinks/tags, and read-only outline halo guard.
6. **Offline Resilience, Share Intent & Multi-Principal Isolation**: True Airplane Mode (`airplane_mode_on=1`) + `am force-stop` cold relaunch into offline Daily (single top inset banner `离线 · 今日`, 0 double void), local SQLite FTS5 search (`3` hits), offline Quick Capture -> automatic reconnect Outbox flush (`2,013ms`), Android `ACTION_SEND` Share Intent prefill, and Server A → Server B principal switch with **0 leaked Server A results**.

---

## 8. Gate 5 · V2 Competitor-Inspired UX Upgrade & Dual-End Co-Verification (`feat/mobile-native-first`, `2026-12-08`)

- **Branch & Commits**: `feat/mobile-native-first` (`720e4b22` V2 Waves 1–3 implementation → `bcf43f50` Round 2 polish → `027d8b9c` Round 3 zero-defect convergence)
- **Upstream Research & Plan**: 9-app real-browser mobile UX deep dive (Bear 2, Craft, Obsidian, Notion, Things 3, Linear, Readwise Reader, Flomo, Feishu Docs; 67 captured competitor PNGs) + Web ↔ Native-First Mobile bidirectional sync & verification standards (`docs/DEVELOPMENT-STANDARDS.md` §5, `AGENTS.md`).
- **Release Artifact**: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (`51 MiB`, `arm64-v8a` Release APK with freshly synced `web-dist` and monochrome Android `AppTheme` accent via `apps/mobile/plugins/with-android-monochrome-accent.js`)
- **Emulator Target**: Isolated Android 15 AVD `g1scan` (`-read-only -port 5556 -gpu host`; physical phone `833d282b` untouched; cleanly terminated after every round, `adb devices` empty)

### 8.1 V2 Convergence Trajectory (Rounds 1 → 3)

| Round | Scope | Live Functional Verdict | Independent `ux-adversary` Visual Verdict | Key Defects Closed |
| :--- | :--- | :--- | :--- | :--- |
| **V2 Round 1** (`720e4b22`) | Full 17-screen Android 15 suite (`v2-01..v2-17`) | 16/17 PASS, 0 crashes (33,066 logcat lines); caught `P0-1` Android WebView IME vs `Aa` Format Matrix | `NEEDS_POLISH (1 P0 / 11 P1 / 11 P2)` | Surfaced Gboard dismissal on WebView `contenteditable`, Outline gutter pill shift, Mermaid mobile readability, Scope Shield 3-state truthfulness, `subtleText` dark inversion, Material teal switch/cursor, heatmap bottom clipping, resurfacing duplication & Capture duplication |
| **V2 Round 2** (`bcf43f50`) | Full 17-screen Android 15 re-run (`v2-01..v2-17`) | **P0-1 HARD-PASSED** (`mInputShown: true → false → false` across `Aa` + `insert_date` tap; `ver 1→2` live mutation); 0 crashes (33,183 logcat lines) | `NEEDS_POLISH (0 P0 / 1 P1 / 4 P2)` (10/17 screens PASS) | Closed `P0-1` + 10/11 P1s + 7/11 P2s; surfaced core `parse-once.ts` excerpt heading-to-body joining, Reader Dock `"10"`/`"3"` badge cutout ring, Inbox unread dot gutter axis, Format Matrix bent Return `↵` + solid disabled keycaps, Edit-mode Mermaid 16px right clip wall |
| **V2 Round 3** (`027d8b9c`) | Targeted 7-screen re-shoot (`v2-03,05,08,12,13,14,16`) | **7/7 PASS**, 0 crashes (22,516 logcat lines), exact pixel + UIAutomator proof | **`PASS (0 P0 / 0 P1 / 0 P2)`** (**17/17 total PASS**) | Closed `P1-1` (`parse-once.ts` `" · "` excerpt separator), `P2-1` (2px cutout ring + rightward anchor), `P2-2` (outer-gutter unread dot `0px` drift + flush `bottom: 0` progress bar), `P2-3` (true `↵` SVG + solid disabled keycaps), `P2-4` (edge-to-edge Edit Mermaid scrollport `flush=3px`) |

### 8.2 Synchronized Full Repo CI Gate Sweep (`027d8b9c`)

- `bun run check:static`: **9/9 PASS** (`7.08s`, `4,460` symmetric `zh-CN`/`en-US` i18n keys, `0` unused keys, `0` license/CSS-token/icon/dep/knip errors)
- `bun run typecheck`: **3/3 PASS** (`5.28s`, `workspaces`, `scripts`, `e2e`)
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors, 0 warnings)
- `bun run test`: **1,745 pass, 0 fail** across `373/373` files (`24.66s`, 6 parallel shards + 4 isolated perf suites incl. `BENCH-1 parseDocumentOnce`)
- `bun run test:e2e`: **103/103 PASS** (`2.6m`, including zero-exemption WCAG 2.1 AA contrast & ARIA gates across 10 Control UI skins and Clipper real-extension E2E)
- `bun run scripts/check-web-bundle-budget.ts`: **PASS** (`0` hard guardrail violations)
- **`mobile_ios` Carrier Status**: Remains honestly `blocked` pending macOS Xcode iOS Simulator runtime / physical device host (`SimRuntime.iOS-18-6` unavailable); native OS Home-Screen Widgets (`M-P2-3`) remain Wave 3 backlog requiring dedicated native widget extensions.

---

## 9. Gate 5 · Style 1 Borderless Paper & Air Anti-AI-Slop Mobile Refactor (`feat/mobile-borderless-craft`, `2026-12-08`)

- **Branch & Commits**: `feat/mobile-borderless-craft` off `main@c15c3e31` (`ad8cb909` full borderless refactor → `67cd0d4f` Round 2 P0/P1/P2 sweep → `04c019fd` Round 3 3-P2 polish → `0d2e08ad` Round 4 `corner-shape: round` Mermaid circle fix)
- **Living Spec & Design Anchors**: `docs/z2o/specs/mobile-borderless-craft.md`, anchored on real shipped Things 3, Apple Notes, and Amie iOS dark-mode patterns under `ew-impeccable/craft-floor.md` + `oil-ui` anti-AI-slop rules.
- **Release Artifact**: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (`51 MiB`, `arm64-v8a` Release APK with synced `web-dist`)
- **Emulator Target**: Isolated Android 15 AVD `g1scan` (`-read-only -port 5556 -gpu host`; physical phone `833d282b` untouched; cleanly terminated after every round, `adb devices` empty)

### 9.1 4-Round Self-Loop Convergence Trajectory (`7.4/10` → `9.4/10`)

| Round | Scope | Live Functional Verdict | Independent `ux-adversary` Visual Verdict | Human Authenticity | Key Defects Closed |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Style 1 Round 1** (`ad8cb909`) | Full 17-screen Light + Dark Android 15 suite (`s1-01..s1-17`) | 17/17 PASS, 0 crashes (35,306 logcat lines), 0-delta-E `#FFFFFF` / `#151618` WebView, P0-1 `mInputShown: true→false→false` | `NEEDS_POLISH (1 P0 / 5 P1 / 7 P2)` | `7.4–7.8 / 10` | Surfaced Daily local `+` FAB occluding `换一批`, `ThreadDetailSheet` leftover gray cards & checkmark on pending step, redundant Library `[↗] 任务` chip, Reader `批注 10` vs actual `4`, non-Mermaid code block border, hollow `B` / `"干"` strike icon, heatmap red-on-blue clash, dark FAB blue halo, Settings scroll divider & haptics placement |
| **Style 1 Round 2** (`67cd0d4f`) | 15 refreshed screens (14 updated + new `s1-18-library-highlights.png`) | 15/15 PASS, 0 crashes (33,249 logcat lines) | `NEEDS_POLISH (0 P0 / 0 P1 / 3 P2)` | `9.0–9.3 / 10` | Closed ALL P0 & P1 defects (`P0-1`, `P1-1..P1-5`) and 7/7 Round 1 P2s; surfaced Android bold `S` line-through invisibility, Reader Mermaid `44×44` zoom colliding with `SQLite FTS5`, and global `+` FAB over read-only Library Highlights timestamp |
| **Style 1 Round 3** (`04c019fd`) | 4 targeted screens (`s1-08,11,16,18`) | 4/4 PASS, 0 crashes (17,802 logcat lines) | `NEEDS_POLISH (0 P0 / 0 P1 / 1 P2)` | `9.1 / 10` (`s1-11`/`s1-18` `9.4/10`) | Closed `S̶` protruding horizontal bar (`42×5px` over `23px` `S`), read-only Highlights FAB hidden (`0` blue px), and `+92px` clearance above `SQLite FTS5`; surfaced Control UI `corner-shape: superellipse(1.5)` + `backdrop-filter` flattening Read Mode zoom button into squircle |
| **Style 1 Round 4** (`0d2e08ad`) | 2 targeted screens (`s1-08,16`) | 2/2 PASS, 0 app crashes (15,857 logcat lines), exact circle geometry `inset/r = 0.2911 / 0.2937` vs ideal `0.2929` | **`PASS (0 P0 / 0 P1 / 0 P2)`** (**18/18 total PASS**) | **`9.4 / 10`** | Overrode Control UI `corner-shape: round !important; border-radius: 50% !important;` and removed redundant `backdrop-filter`; verified true circular zoom button in both Light and Dark Reader |

### 9.2 Final Full Repo CI Gate Sweep (`0d2e08ad`)

- `bun run check:static`: **9/9 PASS** (`6.56s`, `4,460` symmetric `zh-CN`/`en-US` i18n keys, `0` unused keys)
- `bun run typecheck`: **3/3 PASS** (`5.20s`, `workspaces`, `scripts`, `e2e`)
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors, 0 warnings)
- `bun run test`: **1,750 pass, 0 fail** across `373/373` files (`24.58s`, 6 parallel shards + 4 isolated perf suites)
- `bun run test:e2e`: **103/103 PASS** (`2.6m`, zero-exemption WCAG 2.1 AA contrast & ARIA gates + Clipper real extension E2E)
- `bun run scripts/check-web-bundle-budget.ts`: **PASS** (`0` hard guardrail violations)
- **`mobile_ios` Carrier Status**: Remains honestly `blocked` pending macOS Xcode iOS Simulator runtime / physical device host.

---

## 10. Gate 5 · 2026 Liquid & Tactile Craft Mobile Upgrade (`feat/mobile-2026-liquid-craft`, `2026-12-08`)

- **Branch & Commits**: `feat/mobile-2026-liquid-craft` off `main@e971a850` (`262cd605` 3-wave native implementation → `22f0a9b0` Round 2 11-defect sweep → `31e20a1d` Round 3 6-micro-defect convergence)
- **Living Spec & Design Benchmark**: `docs/z2o/specs/mobile-2026-liquid-craft.md`, anchored on 24 real shipped 2025–2026 screenshots from **Opal, Linear Mobile, Amie, and Bear 2** (superseding 2017-era Things 3 patterns) plus 4 explicit user micro-craft rulings:
  1. **Zero Left Colored Stripes Anywhere**: Callouts, blockquotes, highlights, approval notices, Diff rows, and font specimen cards use soft translucent tint + hairline perimeter border only (`0` left colored stripes across Native RN & WebView CSS).
  2. **Official Native Glass & GPU Blur Strategy (`Strategy A`)**: `expo-glass-effect@58.0.6` (MIT, iOS 26+ `UIGlassEffect`) + `expo-blur@58.0.6` (MIT, iOS < 26 `BlurView` & Android 15 `BlurView` + sibling `<BlurTargetView>` `dimezisBlurViewSdk31Plus`), centralized via `<NativeGlassCanvasHost>` & `<NativeGlassSurface>`.
  3. **Restrained Circular Swipe Actions**: Compact `42×42dp` circular soft-tinted icon buttons on pure canvas cavity (`MobileRow`), replacing chunky rectangular blue swipe bricks.
  4. **Knowledge-Tool List Icons**: Borderless `17px` linear document icons aligned to title line 1 in Inbox & Library (zero 38dp chat-avatar circles or stacked corner dots), reserving a compact `20×20dp` Agent emblem strictly for `ThreadBindingCard`.
- **Release Artifact**: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (`53.6 MiB`, `arm64-v8a` Release APK with synced `web-dist` and autolinked `expo-glass-effect@58.0.6` + `expo-blur@58.0.6`)
- **Emulator Target**: Isolated Android 15 AVD `g1scan` (`-read-only -port 5556 -gpu host`; physical phone `833d282b` untouched; cleanly terminated after every round, `adb devices` empty)

### 10.1 3-Round Self-Loop Convergence Trajectory (`6.8/7.4` → `8.6/9.3` → `9.6/9.8`)

| Round | Scope | Live Functional Verdict | Independent `ux-adversary` Visual Verdict (Batch A / Batch B) | Craft Score | Key Defects Closed |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **2026 Craft Round 1** (`262cd605`) | Full 25-screen Light + Dark Android 15 suite (`q1-01..q1-20`) | 25/25 captured, 0 crashes; `mInputShown: true→false→false` proven; `#0B0C0E` 0-ΔE verified | `NEEDS_POLISH` (11 real-device visual findings across A & B) | `6.8 / 10` (A) · `7.4 / 10` (B) | Surfaced split-code 5-dot `•` + orphan `[•]` pill, narrow table mid-word breaking, Android `elevation > 0` grey bleed on translucent pills, bottom text leaking to gesture bar, residual `2.5dp` Diff left stripes, Settings bottom Switch clip, missing `HoldConfirmButton` on `settings.tsx`, `#0B0C0E` hex parsed as `#tag`, Dock width shift on Highlights, non-today Daily copy |
| **2026 Craft Round 2** (`22f0a9b0`) | Full 24-screen Android 15 re-run (`q2-01..q2-19`) | 24/24 PASS, 0 crashes (`logcat-r2.txt`); all 11 R1 findings closed | `NEEDS_POLISH` — Batch A `0 P0 / 2 P1 / 4 P2`, Batch B `0 P0 / 0 P1 / 2 P2` | `8.6 / 10` (A) · `9.3 / 10` (B) | Closed all 11 R1 findings; surfaced Mermaid horizontal right clip in mobile Reader, trailing/leading space sliver on split highlight fragments, narrow Tab iconSlot badge clearance, Dock-to-`+` gap bottom scrim leak, Highlights Dock asymmetric width, `MobileBottomSheet` footer seam, and dark Reader unchecked checkbox contrast |
| **2026 Craft Round 3** (`31e20a1d`) | Targeted 10-screen verification (`q3-01,04,07,08,09,10,10c,13,18,18c`) | **10/10 PASS**, **0** app-PID error lines in `logcat-r3.txt`, `13/13` dark samples exact `#0B0C0E`, Mermaid `100%` card fit (`86..992` Light / `89..989` Dark in `1080px`), `0px` Dock shift, `mInputShown: true→false→false` | **`PASS (0 P0 / 0 P1 / 0 P2)`** (**24/24 total PASS**) | **`9.6 / 10` (A) · `9.8 / 10` (B)** | Closed all 6 remaining R2 micro-defects: Mermaid `svg { width: 100%; height: auto }` fit-to-width, trimmed highlight boundary whitespace in both Reader & Editor, `56dp` `iconSlot` `0px` badge clearance, `52dp` SVG bottom dissolve, symmetric `+` Dock on Highlights, `16dp` sheet footer dissolve, and `#6E7787` dark Reader unchecked checkbox stroke |

### 10.2 Final Full Repo CI Gate Sweep (`31e20a1d`)

- `bun run check:static`: **9/9 PASS** (`6.59s`, `4,463` symmetric `zh-CN`/`en-US` i18n keys, `0` unused keys, `0` license/CSS-token/icon/dep/knip errors)
- `bun run typecheck`: **3/3 PASS** (`5.22s`, `workspaces`, `scripts`, `e2e`)
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors, 0 warnings)
- `bun run test`: **1,766 pass, 0 fail** across `376/376` files (`25.55s`, 6 parallel shards + 4 isolated perf suites)
- `bun run test:e2e`: **103/103 PASS** (`2.6m`, zero-exemption WCAG 2.1 AA contrast & ARIA gates + Clipper real extension E2E)
- `bun run scripts/check-web-bundle-budget.ts`: **PASS** (`0` hard guardrail violations)
- **`mobile_ios` Carrier Status**: Remains honestly `blocked` pending macOS Xcode iOS Simulator runtime / signed physical device host (`expo-glass-effect@58.0.6` iOS 26+ `UIGlassEffect` path and adapter are statically compiled and unit-tested, awaiting real iOS runtime verification on a signed Xcode host).

---

## 11. Gate 5 · Enterprise 100-Point Multi-Workspace SaaS & Cross-Platform Convergence (`feat/enterprise-100-saas`, `2026-12-09`)

- **Worktree & Branch**: `inkade-worktrees/enterprise-100` · `feat/enterprise-100-saas` (rebased/merged cleanly with `main@5a90630b` preserving 100% of `feat/mobile-2026-liquid-craft` visual craft)
- **Architecture & Execution Plan**: [`docs/archive/ENTERPRISE-100-ARCHITECTURE-PLAN.md`](../archive/ENTERPRISE-100-ARCHITECTURE-PLAN.md) (Waves 0–6 all landed and verified)
- **Release Artifacts**:
  - Web Production Bundle (`apps/web/dist`): **0 WARN / 0 FAIL** (`Initial JS 2003.02 KiB raw / 612.52 KiB gzip`, `Initial CSS 664.18 KiB raw / 88.91 KiB gzip` with 9 non-default skins lazy-loaded, `PWA precache 18 entries / 2798.12 KiB`)
  - Standalone Lightweight Mobile Editor (`apps/web/dist-mobile-editor` → `apps/mobile/assets/web-dist`): **73 files, 6.90 MiB / 7.00 MiB, 0 forbidden desktop chunks**
  - Android 15 `arm64-v8a` Release APK (`apps/mobile/android/app/build/outputs/apk/release/app-release.apk`): **47 MiB** (6.6 MiB smaller than pre-split 53.6 MiB APK)
  - iOS Metro Bundle (`bun run --cwd apps/mobile export:ios`): **3,210 modules bundled, 0 errors** + automated `.github/workflows/mobile-ios-smoke.yml` (`macos-15` Xcode Simulator CI)

### 11.1 Enterprise 100-Point Hard Acceptance Ledger

| # | Acceptance Axis | Verified Result |
| :---: | :--- | :--- |
| **1** | **Multi-Workspace SaaS & Web Security** | `0006_multi_workspace_saas.sql` (`workspace_members`, `workspace_invitations`), Fail-Closed `X-Inkade-Workspace` 403 isolation across REST/Sync/SSE/MCP/Attachments, automatic per-user personal workspace provisioning, `/api/v1/{workspaces,invitations,account/*}`, CLI `inkade auth reset-password`, default `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN`, zero inline CSP scripts in `static-spa.ts`, public OG/Twitter Meta, `<AppErrorBoundary>`, bilingual 404, dynamic `document.title`, 0 business raw `fetch`, Sidecar 403 fix. |
| **2** | **Web First-Load Performance** | 9 lazy skins + lazy Settings modal/sections; `scripts/check-web-bundle-budget.ts` **0 WARN / 0 FAIL** (`Initial JS 2003.02 KiB raw / 612.52 KiB gzip`). |
| **3** | **Cross-Platform Decoupling** | Standalone `dist-mobile-editor` (**6.90 MiB / 7.00 MiB**, 0 desktop chunks); deleted 1,059L `native-http-bridge.ts` RPC, `window.fetch` hijack, `apps/web/src/lib/mobile-shell.ts` & 15 dead shell branches, and `pmEl?.editor` private DOM probes (`ArticleEditorHandle` typed API); `e2e/mobile-editor-bridge.spec.ts` green in CI. |
| **4** | **Shared SDK & Single Local-First Path** | Strictly unidirectional `sdk -> sync-engine -> core` DAG (removed `sync-engine -> sdk` exemption); unified `mobile-http-transport.ts` drives `InkadeClient` + `createSdkSyncTransport`; 100% Web & Mobile writes converged on `@inkade/sdk/react` `useLocalFirst*` (deleted `quick-capture-offline.ts` & `captureOfflineNoteToSharedOutbox` bypasses); real `useRegisterActiveEditorRebase` wired in Mobile `EditorCanvasWebView`. |
| **5** | **10-Domain Parity & Mobile Hardening** | Shared `@inkade/core/projections`, `useInfiniteInkadeDocuments` / `useInfiniteMobileTasks` (0 `limit: 300` truncations), `useInkadeWorkspaceHighlights`, `useInkadeUnifiedSearch` (server + SQLite FTS5), `usePreferencesBidirectionalSync`, SQLite crash draft recovery, native `DocumentRevisionsSheet` + Diff + restore, Mobile `WorkspaceSwitcherSection`, fail-closed `SecureStorageUnavailableError` (0 plaintext SQLite token fallback), symmetric server-revoke + full local purge on sign-out. |
| **6** | **Structural Health (`0/0/0` CI Gate)** | `bun run check:health:strict` (part of `check:static` 10/10): **0 oversizedFiles (>400L) / 0 oversizedFunctions (>120L) / 0 oversizedHooks (>8)** across `packages/sync-engine`, `packages/sdk`, `apps/web`, and `apps/mobile`, with **15/15 Mobile routes <= 210L** (budget `<= 220L`). |
| **7** | **Equalized Guardrails & Test Pyramid** | `apps/mobile/app/**` enrolled in ESLint, `.dependency-cruiser.cjs` 3-layer internal DAG, `check:motion` (Web + RN AST), and `check:coverage` (**16/16 LCOV ratchet buckets**, `apps/mobile/app/` 92.49%); **11/11 native screen component tests**; **20 AST mutation targets >= 85%** (4 new frontend/mobile state machines **90.80% combined**); repeatable `e2e/mobile/android-smoke.ts` + `.github/workflows/mobile-ios-smoke.yml`. |

### 11.2 Live Android 15 Release APK Self-Loop Convergence (`g1scan` · 47 MiB `arm64-v8a`)

| Round | Functional Result (`e2e/mobile/android-smoke.ts`) | Independent Read-Only Visual QA Verdict | Craft Score | Root Causes Fixed |
| :--- | :--- | :--- | :---: | :--- |
| **R5** | **14/14 PASS**, 0 fatal logcat crashes (`118.2s`) | `NEEDS_POLISH` (0 P0 / 3 P1 / 3 P2) | `7.6 / 10` | Caught Edit-mode Mermaid right clip (`max-width: none`), premature `doc-revisions-sheet` capture before rows hydrated, missed Dark Mode pill tap, single-line `$$...$$` inline math in seed, warm-peach `TabsStatusBanners` top inset seam, and caller `AbortController` navigation aborts tripping `offline_paused` on `mobile-http-transport.ts` |
| **R6** | **14/14 PASS**, 0 fatal logcat crashes (`127.3s`, 47M APK) | `NEEDS_POLISH` (0 P0 / 1 P1 / 0 P2; 15/16 PASS) | `9.1 / 10` | Closed all 6 R5 findings (`11-doc-revisions`, `12a-settings-dark` 4-step OLED charcoal, `09-doc-read` display math, `01-connect-daily`, `13-shell-diagnostics`, Mermaid diagram fit); caught 1 CSS selector leak (`[data-mermaid-card="editor"] svg` enlarging header zoom/copy icons) |
| **R7** | **14/14 PASS**, 0 fatal logcat crashes (47M APK, emulator cleanly stopped) | **`PASS` (0 P0 / 0 P1 / 0 P2; 16/16 PASS)** | **`9.6 / 10`** | Narrowed selector to `[data-mermaid-card="editor"] > :not([data-mermaid-header="true"]) svg`; verified pixel-accurate header icons, 100% fit-to-width Mermaid, OLED Dark Mode, hydrated Revisions, and live Multi-Workspace tenant switch with zero regressions |

### 11.3 Full Automated Gate Sweep

- `bun run check:static`: **10/10 PASS** (`licenses`, `i18n` [4,571 symmetric keys, 0 unused], `motion` [Web + RN AST], `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps`, `check:health:strict` [0/0/0 across SyncEngine/SDK/Web/Mobile + 15/15 Mobile routes <=210L])
- `bun run lint`: **PASS** (full uncached ESLint, 0 errors, 0 warnings)
- `bun run typecheck`: **3/3 PASS** (`workspaces`, `scripts`, `e2e`)
- `bun run test --coverage` & `bun run check:coverage`: **1,875 pass, 0 fail across 398/398 files**; **16/16 LCOV ratchet buckets PASS** (`apps/server/src/auth/` 88.54%, `apps/mobile/app/` 92.51%, `packages/core/` 92.05%)
- `bun run test:mutation` (4 new frontend/mobile state-machine targets): **4/4 PASS at 90.80% combined kill rate** (`>= 85%` locked; `mobile-http-transport.ts` re-verified `61/70 = 87.14%` after abort-race fix)
- `bun run test:e2e`: **107/107 PASS** (including `multi-workspace-saas-and-release-gates.spec.ts`, `mobile-editor-bridge.spec.ts`, zero-exemption WCAG 2.1 AA across all 10 lazy skins, Clipper real-extension E2E)
- Builds & Packaging: `build:plugins` (7 ADE bundles), `build:web` + `check-web-bundle-budget.ts` (0 WARN / 0 FAIL), `build:mobile-editor` + `verify:mobile-editor` (73 files, 6.90 MiB / 7.00 MiB) + `sync:web-dist`, `@inkade/clipper` (`chrome`/`firefox`/`root`), `@inkade/cli`, `export:ios` (3,210 modules), and `arm64-v8a` Android 15 Release APK (47 MiB) all **PASS**
- **`mobile_ios` Carrier Status**: Local host still lacks macOS Xcode iOS Simulator runtime (`mobile_ios` local runtime remains honestly `blocked`), while iOS JS bundle (`export:ios`, 3,210 modules) is verified locally and `.github/workflows/mobile-ios-smoke.yml` provides automated `macos-15` Xcode iOS Simulator smoke on CI.
