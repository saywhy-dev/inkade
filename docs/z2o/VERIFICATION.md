# Inkade Verification Ledger (`z2o` Gate 5 · Offline Sync Engine & Cross-Platform)

- **Branch**: `main` (merged from `feat/offline-sync-engine`, updated with Desktop Tauri standalone pure-offline cold-start closure & Android 15 Release APK full-surface UI/UX verification)
- **Verified Date**: `2026-12-07`
- **Overall Verdict**: **PASS** for Web, Server/Sync, macOS Desktop Tauri GUI, Android 15 Release APK, Browser Clipper MV3, and CLI/ADE Bridges (with 2 explicit host/release manual boundaries documented in Section 5)

---

## 1. Multi-Platform Live Runtime Verification Matrix

| Surface / Carrier | Build Mode & Runtime Driver | Real-Runtime Flows Probed | Result |
| :--- | :--- | :--- | :--- |
| **Web / PWA (`apps/web`)** | Production `apps/web/dist` · Real Chromium (Playwright) + Workbox SW + IndexedDB (`Dexie`) + Web Locks + MiniSearch Worker | Offline cold reload (`AuthGate` session snapshot + instant 401/403 wipe), offline edit/create + reconnect 3-way auto-merge & conflict isolation, `pagehide` 60ms zero-loss keepalive/outbox flush + untouched no-op guard, chunked blob upload/download, `AttachmentResolver` offline preview, M6 Desktop settings/onboarding UI, Zod v4 `jitless: true` 0-CSP-violation, 18× viewport×theme×skin craft & WCAG 2.1 AA contrast/ARIA, mobile `TaskItemRowActions` 1-tap detail drawer & safe `getTaskPriorityStyle` fallback | **PASS** (full Playwright E2E + WCAG AA) |
| **Server Sync Engine & L5 Security (`apps/server`, `packages/core`, `packages/db`)** | Isolated live Bun server + SQLite WAL/FTS5 + Scoped Agent Tokens | Cross-space `pdf_annotation` IDOR, cross-doc attachment rebinding hijack, `document.create` out-of-scope existence oracle, zero-space bootstrap/template/blob-staging isolation + per-principal quota, `highlight_comment.delete` secondary-ref IDOR, `highlight.create` idempotency collision leak, principal-bound `cvrPlanCache`/`bootstrapCache`, `allowedKinds`/`tagAllowlist` tombstone filtering, Mode C 9-entity 12-char REST nanoid sync push, permanent `SyncPushErrorCode` SSOT, `merge3` lone-CR/trailing-`\n` auto-merge, constant-time `X-Inkade-Sidecar-Secret` + trusted native shell origin exemption under `INKADE_SANDBOX_SAME_SITE` | **PASS** (10/10 L5 security repros + 16/16 AST mutation targets) |
| **Desktop Tauri v2 + `$bunfs` Sidecar (`apps/desktop`, `apps/server`, `apps/web`)** | Standalone `inkade-desktop` (`--features tauri/custom-protocol`, embeds `apps/web/dist` on `tauri://localhost`, zero dev server / zero external server) + `83.89 MiB` `$bunfs` Sidecar (`cwd=/`) · Real macOS arm64 GUI driven via Cua Driver | **Cold-start fresh profile** (`~/Library/Application Support/app.inkade.desktop` empty) → `DesktopModeOnboarding` 1-click Local Standalone auto-spawns Sidecar & enters `/daily`; **Relaunch** auto-starts Sidecar with zero modal → `/daily` with green SSE `"实时同步"` & green SyncEngine `"已同步"`; **Cross-origin write** (`tauri://localhost` → `http://127.0.0.1:<port>`) creates & auto-saves `"Mac Offline Side"` persisted in SQLite `inkade.db`; **`Cmd+R` reload** re-hydrates Sidecar secret via `get_sidecar_status` (zero 403, doc intact); **Quit** stdin EOF watchdog exits Sidecar with zero orphan processes; 4 GUI screenshots passed read-only visual QA (`0 P0 / 0 P1`) | **PASS** (`cargo test 6/6`, `--smoke`, live macOS GUI verified) |
| **Mobile Android Native + WebView (`apps/mobile`, `apps/web`)** | Real standalone **`arm64-v8a` Release APK** (`./gradlew assembleRelease`, 44 MB, bundled Hermes JS + 297 `web-dist` assets, zero Metro) on **Android 15 Pixel 7 ARM64 emulator** (`g1scan`, **hardware GPU `-gpu host`** Apple M4 Pro Metal) | **All 4 native screens** (`connect.tsx`, `capture.tsx`, `shell.tsx`, `web.tsx`) + **all 6 populated WebView routes** (`/daily`, `/docs/:id`, `/library`, `/tasks`, `/inbox`, `/settings`) across Light/Dark OS toggle (`uimode night yes/no`), Gboard soft keyboard open, Share Intent (`ACTION_SEND`), offline FTS5 search hit (`Roadmap` → `Q4 Product Roadmap & Milestones`), real offline Outbox capture (`待同步队列: 1 条`, `离线` state consistent, Sync Now disabled), and `uiautomator` touch-target audit (`0` native `<44dp` targets, `0` horizontal overflow). 3 rounds of delegated read-only visual QA (`Run 1` 22 screens → `Run 2` 22 screens → `Run 3` 6 regression screens) verified `0 P0 / 0 P1` | **PASS** (Release APK + hardware GPU + 4/4 native + 6/6 WebView routes) |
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

---

## 3. Automated Verification Gate Evidence

All workspace gates (`check:static` 9/9, `typecheck` 3/3, `lint`, `test --coverage`, `check:coverage` 8/8, `test:e2e`, `build:web`, `build-sidecar --smoke`, `cargo test` 6/6, and `assembleRelease`) re-executed and passed on `main` after all fixes.

---

## 4. Defect Playbook & External Memory Compounding

- Recorded durable cross-platform pitfalls (Tauri `INKADE_SANDBOX_SAME_SITE` cross-origin secret exemption, Android Release `usesCleartextTraffic`, Android 15 edge-to-edge IME inset, WebView `theme_sync` `preference` preservation, bundled RPC SSE exclusion, and dark-mode Android `Switch` contrast) into BB Evolve external project memory (`evolve_record`).
- Authored Skill evolution proposal addressing the 4 multi-carrier Gate 5 verification blind spots (awaiting human review before mutating `SKILL.md`).

---

## 5. Honest Remaining Manual / Release Boundaries

1. **Physical iOS Xcode Archive & Device Run**: iOS native Swift module (`InkadeOfflineShellModule.swift`) and Expo config plugin (`with-ios-web-dist.js`) are statically verified and unit-tested, while signed `.ipa` archiving and physical iPhone WKWebView testing require an Apple signing identity & Xcode release environment.
2. **Signed Desktop Installers (macOS Notarization / Windows Authenticode)**: `inkade-desktop` compiles and runs standalone (`--features tauri/custom-protocol`) on macOS arm64, while `.dmg` notarization and Windows `.msi`/`.nsis` code-signing remain CI release-pipeline steps.
