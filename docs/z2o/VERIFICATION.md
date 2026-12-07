# Inkade Verification Ledger (`z2o` Gate 5 · Offline Sync Engine & Cross-Platform)

- **Branch**: `feat/offline-sync-engine` (base `93ab0942` → implementation `bb4af23d` → live-verification & remediation commit)
- **Verified Date**: `2026-12-07`
- **Overall Verdict**: **PASS** (with 2 explicit host/release manual boundaries documented in Section 5)

---

## 1. Multi-Platform Live Runtime Verification Matrix

| Surface / Carrier | Verification Environment | Real-Runtime Flows Probed | Result |
| :--- | :--- | :--- | :--- |
| **Web / PWA (`apps/web`)** | Real Chromium (Playwright) + Workbox Service Worker + IndexedDB (`Dexie`) + Web Locks + MiniSearch Worker | Offline cold reload (`AuthGate` session snapshot + instant 401/403 wipe), offline edit/create + reconnect 3-way auto-merge & conflict isolation, `pagehide` 60ms zero-loss keepalive/outbox flush + untouched no-op guard, chunked blob upload/download, `AttachmentResolver` offline preview, M6 Desktop settings/onboarding UI, Zod v4 `jitless: true` 0-CSP-violation, 18× viewport×theme×skin craft & WCAG 2.1 AA contrast/ARIA, 390×844 mobile bottom nav geometry | **PASS** (92/92 E2E, 22/22 R1 + 14/14 R2 runtime repros fixed) |
| **Server Sync Engine & L5 Security (`apps/server`, `packages/core`, `packages/db`)** | Isolated live Bun server + SQLite WAL/FTS5 + Scoped Agent Tokens | Cross-space `pdf_annotation` IDOR, cross-doc attachment rebinding hijack, `document.create` out-of-scope existence oracle, zero-space bootstrap/template/blob-staging isolation + per-principal quota, `highlight_comment.delete` secondary-ref IDOR, `highlight.create` idempotency collision leak, principal-bound `cvrPlanCache`/`bootstrapCache`, `allowedKinds`/`tagAllowlist` tombstone filtering, Mode C 9-entity 12-char REST nanoid sync push, permanent `SyncPushErrorCode` SSOT, `merge3` lone-CR/trailing-`\n` auto-merge | **PASS** (10/10 L5 adversarial security repros fixed; 16/16 AST mutation targets 91.08%) |
| **Desktop Tauri v2 + `$bunfs` Sidecar (`apps/desktop`, `apps/server`)** | macOS arm64 · `rustc 1.100.1` / `cargo 1.100.1` · `tauri 2` + standalone compiled `$bunfs` binary (`83.89 MiB`) spawned from `cwd=/` | `externalBin: ["binaries/inkade-sidecar"]` bundling contract, `--smoke` atomic triple sync (`inkade-sidecar-aarch64-apple-darwin`), `health=200`, `spa=200` (`/` & `/settings?section=sync`), `secret=0600` (`O_CREAT|O_EXCL`), CSRF `403`, authenticated `whoami=200`, clean shutdown + lock cleanup + SQLite `quick_check=ok`, `cargo test` (6/6) & `cargo build` | **PASS** |
| **CLI & ADE Bridges (`packages/cli`, `dist/ade-plugins`)** | Live Sidecar + `local-server.json` discovery + stdio MCP transport | Origin-pinned `X-Inkade-Sidecar-Secret` + `lstatSync` symlink check, strict JSON-RPC 2.0 error framing on stdout, unified discovery across `mcp`/`doctor`/`hook`/`watch`, 7 ADE plugin bundle builds | **PASS** |
| **Browser Clipper (`apps/clipper`)** | MV3 build verification + real Chromium extension E2E (`e2e/clipper-real-extension.spec.ts`) | `chrome`/`firefox`/`root` runtime split (`content-loader.js = 2.7KB <= 15KB`), one-click `/clipper/pair` pairing, highlight/mirror roundtrip, offline queue policy mutation tests | **PASS** |
| **Mobile Android Native Shell (`apps/mobile`)** | Real Android 15 Pixel 7 ARM64 emulator (`g1scan` / `emulator-5554`), real Gradle APK (`./gradlew assembleDebug`), live server via `adb reverse` | Hermes clean boot (`index.js` OS CSPRNG + UTF-8 polyfills before `expo-router/entry`), AGP 9 APK `assets/web-dist/index.html`, `InkadeOfflineWebViewPackage` (`RNCWebViewManager` override) serving `https://appassets.androidplatform.net/daily` with 0 SSL/SW errors, WiFi+Data disabled → `ACTION_SEND` share intent → shared `expo-sqlite` Outbox (`待同步变更 1 条`) while offline WebView stayed interactive → WiFi+Data re-enabled → auto-replay verified on live server (`GET /api/v1/documents/daily/2026-12-07`) | **PASS** |

---

## 2. Automated Verification Gate Evidence

| Gate Command | Result | Key Metrics |
| :--- | :--- | :--- |
| `bun run check:static` | **PASS (9/9)** | `licenses`, `i18n`, `motion`, `css-tokens`, `icons`, `test-hygiene`, `mcp-ssot`, `knip`, `deps` (`7.01s`) |
| `bun run typecheck` | **PASS (3/3)** | `workspaces`, `scripts`, `e2e` (`9.18s`) |
| `bun run lint` | **PASS** | Full uncached ESLint: `0` errors, `0` warnings |
| `bun run test --coverage` | **PASS** | **1,559 pass / 0 fail** across **346/346** test files (`28.39s`, including 4 isolated perf suites) |
| `bun run check:coverage` | **PASS (8/8)** | `core 90.54%`, `db/repos 92.21%`, `auth 88.99%`, `mcp 87.24%`, `realtime 98.47%`, `clipper-core 85.08%`, `mobile 82.36%`, `sync-engine/core 76.80%` |
| `bun run test:mutation` | **PASS (16/16)** | **531/583 killed (91.08%)**; `deterministic-ids.ts` **9/9 (100%)**, `scope-hash.ts` **3/3 (100%)**, `embed-ticket.ts` **8/8 (100%)**, `steering.ts` **19/19 (100%)** |
| `bun run test:e2e` | **PASS (92/92)** | Includes 10 `offline-sync-chaos`, 4 `realtime-offline-auth`, WCAG 2.1 AA contrast & ARIA across 10 skins, real Chromium Clipper MV3 (`1.9m`) |
| `bun run build:web && bun run scripts/check-web-bundle-budget.ts` | **PASS** | `0` hard guardrail violations; `sync-search.worker-*.js` (`97.7 KB`) verified bundled |
| `bun run --filter @inkade/clipper build && verify` | **PASS** | `chrome`/`firefox`/`root` OK (`content-loader.js = 2.7KB`) |
| `bun run build:plugins` | **PASS** | 7 ADE plugin bundles (`claude-code`, `codex`, `cursor`, `copilot`, `antigravity`, `opencode`, `pi`) |
| `bun run scripts/build-sidecar.ts --smoke` | **PASS** | `83.89 MiB` `$bunfs` binary verified from `cwd=/` and synced to `apps/desktop/src-tauri/binaries/` |
| `cd apps/desktop/src-tauri && cargo test && cargo build` | **PASS** | `rustc 1.100.1`; `6/6` Rust unit tests pass; `inkade-desktop` binary built cleanly |

---

## 3. Encoded Permanent Structural Gates (Compounded from Confirmed Defects)

Every confirmed defect family from Round 1, Round 2, and native device testing was encoded into automated regression or structural gates:

1. **Sync L5 Authorization & Quota Regression Suite**: `apps/server/src/security/pre-launch-regression-gates.test.ts`, `apps/server/src/services/sync/sync-push.test.ts`, `apps/server/src/services/sync/sync-pull-and-checksums.test.ts` (covers all 10 L5 IDOR / existence-oracle / principal-bound CVR cache / tombstone filter / zero-scope template & blob quota / permanent error code contracts).
2. **Protocol & Core Primitives**: `packages/core/src/sync/protocol.ts` (`SYNC_PUSH_ERROR_CODES` SSOT), `packages/core/src/sync/sync-core.test.ts` (Mode C 12-char REST nanoid + ULID + Hermes lazy CSPRNG/UTF-8 + `merge3` lone-CR/trailing-`\n`), plus 100% mutation kill rate on `deterministic-ids.ts` & `scope-hash.ts`.
3. **Web Offline Auth, Prewarm, CSP, Attachments & `pagehide` Safety**: `apps/web/src/components/AuthGate.test.tsx`, `apps/web/src/lib/zod-jitless.test.ts`, `apps/web/src/lib/attachment-resolver.test.ts`, `apps/web/src/lib/sync-runtime.test.ts`, `apps/web/src/features/docs/pagehideFlushRecovery.test.tsx` (covers both 60ms zero-loss flush AND untouched-document trailing-`\n` zero-PATCH guard), `apps/web/src/features/sync/sync-ui.test.tsx`, `packages/ui/src/composites/composites.test.tsx`.
4. **Desktop Sidecar & CLI Discovery**: `apps/desktop/src-tauri/src/sidecar.rs` (6 unit tests including `externalBin` & `web-dist` multi-mode resolution), `apps/server/src/sidecar-runtime.test.ts` (`0600` secret persistence), `packages/cli/src/local-discovery.test.ts`, `packages/cli/src/doctor.test.ts`, `packages/cli/src/bridge-watch-profiles.test.ts`.
5. **Mobile Hermes, AGP 9 & Offline WebView Contract**: `apps/mobile/src/storage/runtime-polyfills.test.ts`, `apps/mobile/src/__tests__/mobile-offline-sync.test.ts`, `apps/mobile/src/store/app-store.test.ts`, plus monorepo build-artifact hygiene guards in `.dependency-cruiser.cjs`, `eslint.config.mjs`, `scripts/lib/fs-walk.ts`, and `apps/mobile/.gitignore`.

---

## 4. Defect Playbook & External Memory Compounding

- Appended deduplicated defect families **`INK-LIVE-021`..`INK-LIVE-028`** and sanitized regression recipes **`CASE-INK-22`..`CASE-INK-29`** to the `live-bug-hunt` project playbook (`playbooks/inkade/`).
- Recorded durable architectural decisions and high-leverage pitfalls into BB Evolve external project memory (`evolve_record`).

---

## 5. Honest Remaining Manual / Release Boundaries

1. **Physical iOS Xcode Archive & Device Run**: iOS native Swift module (`InkadeOfflineShellModule.swift`) and Expo config plugin (`with-ios-web-dist.js`) are statically verified and unit-tested, while signed `.ipa` archiving and physical iPhone WKWebView testing require an Apple signing identity & Xcode release environment.
2. **Signed Desktop Installers (macOS Notarization / Windows Authenticode)**: `inkade-desktop` compiles cleanly on macOS arm64 (`rustc 1.100.1`), while `.dmg` notarization and Windows `.msi`/`.nsis` code-signing remain CI release-pipeline steps.
