# independent-editor-host Specification

## Purpose

Decouples the embedded rich-text and outline editor canvas from `apps/web` into an independent workspace package (`@inkade/editor-host`) with a security-hardened bridge contract, full ESLint/depcruise/i18n/UI-token coverage, clean dynamic KaTeX hydration, and direct offline asset packaging for native mobile WebViews.

## Requirements

### Requirement: Offline edits survive host changes independently of storage
The Web and packaged mobile hosts SHALL preserve acknowledged edits, unsent work and stable references through offline editing, restart and reconnection on the selected backend.

#### Scenario: App suspends after an offline edit
- **WHEN** the user edits Markdown with a task reference and an outline with an ADE binding, backgrounds and restarts the app, then reconnects
- **THEN** both hosts recover the last durable edits with the same references and node identities, expose conflicts and ignore stale acknowledgements without duplication or silent overwrite

### Requirement: Standalone `@inkade/editor-host` package with strict layer isolation and full gate registration
The embedded editor canvas and `EditorBridgeContract` SHALL reside in `packages/editor-host` (`license: "MIT"`, `typecheck` script) depending only on `@inkade/{core,editor,ui,i18n}` and explicit runtime deps, registered in `.dependency-cruiser.cjs`, `eslint.config.mjs` (boundaries, `@inkade/editor-host/*`, `vite.config.ts` `node:*`, `UI_I18N_FILES`), `knip.json`, `check-motion`, `check-css-tokens`, and `check-coverage-ratchet.ts` with zero `apps/*` or `@inkade/sdk` imports.

#### Scenario: Dependency, lint, i18n, UI-token, and knip gates enforce isolation on `packages/editor-host`
- **WHEN** `bun run check:static`, `bun run lint`, and `bun run typecheck` run after extracting `packages/editor-host`
- **THEN** `packages/editor-host` is actively audited for layer purity, i18n keys, CSS tokens, motion tokens, icon isolation, licenses, and zero dead exports, while `apps/web` retains zero mobile-editor build files and mounts `@inkade/editor-host` via package import

### Requirement: Hardened WebView bridge trust boundary and cold-load KaTeX hydration
`EditorBridgeContract` and `packages/editor-host` SHALL enforce strict CSP, Mermaid `securityLevel: "strict"`, KaTeX `trust: false`, strict Zod schemas, origin binding, unconditional `sessionToken` checks, silent zero-response drops on untrusted origins and `__INKADE_MOBILE_CANVAS_RECEIVE__`, bounded native recovery on mismatch or mounted `flush_now` ack timeout, and dynamic KaTeX hydration outside the boot closure.

#### Scenario: Untrusted origin or missing sessionToken is rejected while offline native WebViews succeed
- **WHEN** an untrusted origin or tokenless message is posted to the bridge (or via `__INKADE_MOBILE_CANVAS_RECEIVE__` with a wrong token), or an offline Android (`https://appassets.androidplatform.net`) / iOS (`inkade-app://localhost`) WebView loads a math/Mermaid document with a valid `sessionToken`
- **THEN** untrusted origins and invalid receive-hook calls are dropped fail-closed with zero `postMessage` response, offline Android/iOS native WebViews operate normally with strict Mermaid and `trust: false` KaTeX, and cold-loaded math renders cleanly after dynamic chunk hydration without entering the static boot closure

#### Scenario: Trusted-origin mismatch or foreground mounted flush ack timeout triggers bounded native session rebuild
- **WHEN** a trusted-origin `MessageEvent` fails `sessionToken` validation (`bridge_auth_mismatch`) OR a foreground mounted WebView's eligible `flush_now` injection (`done_edit`, `doc_switch`, `session_fence_doc_switch`, `appstate_resume_retry`, or `dirty_probe`) times out without teardown cancellation (`settleAll`)
- **THEN** the bridge rejects payload mutation fail-closed, the native host persists the latest known draft snapshot and performs at most one WebView session rebuild with a fresh token before displaying an explicit unsaved-state warning banner, while teardown/exit/background flushes (`navigate_back`, `appstate_background`, `crash_draft_background`, `unmount`) persist the draft without rebuilding or blocking navigation

### Requirement: Offline mobile asset bundling directly from `packages/editor-host/dist`
Building `@inkade/editor-host` SHALL emit `packages/editor-host/dist` within mobile size budgets, and `apps/mobile` SHALL bundle `apps/mobile/assets/web-dist` directly from `packages/editor-host/dist` (App Store 2.5.2 / 4.7.2 offline compliant) with full boot-closure audit and SHA-256 directory parity verified by `verify:mobile-editor` and `check:artifacts`.

#### Scenario: Boot closure and SHA-256 parity pass between `packages/editor-host/dist` and `apps/mobile/assets/web-dist`
- **WHEN** `bun run prepare:mobile-editor` and `bun run check:artifacts` run
- **THEN** `auditMobileEditorClosure` confirms heavy chunks remain dynamic-only and `auditMobileEditorAssetParity` confirms 100% file-list and SHA-256 match between `packages/editor-host/dist` and `apps/mobile/assets/web-dist`
