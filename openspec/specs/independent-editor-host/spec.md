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
`EditorBridgeContract` and `packages/editor-host` SHALL preserve strict CSP, Mermaid `securityLevel: "strict"`, and KaTeX `trust: false`, validate incoming messages via strict Zod schemas, bind `event.origin === win.location.origin` (allowing `""`/`"null"` only in offline native WebViews with `event.source === win || null`), require `sessionToken` unconditionally (zero UA/mock bypass), and hydrate KaTeX dynamically outside the boot closure.

#### Scenario: Untrusted origin or missing sessionToken is rejected while offline native WebViews succeed
- **WHEN** an untrusted origin or tokenless message is posted to the bridge, or an offline Android (`https://appassets.androidplatform.net`) / iOS (`inkade-app://localhost`) WebView loads a math/Mermaid document with a valid `sessionToken`
- **THEN** untrusted or tokenless messages are dropped fail-closed (with zero UA/mock bypass), offline Android/iOS native WebViews operate normally with strict Mermaid and `trust: false` KaTeX, and cold-loaded math renders cleanly after dynamic chunk hydration without entering the static boot closure

### Requirement: Offline mobile asset bundling directly from `packages/editor-host/dist`
Building `@inkade/editor-host` SHALL emit `packages/editor-host/dist` within mobile size budgets, and `apps/mobile` SHALL bundle `apps/mobile/assets/web-dist` directly from `packages/editor-host/dist` (App Store 2.5.2 / 4.7.2 offline compliant) with full boot-closure audit and SHA-256 directory parity verified by `verify:mobile-editor` and `check:artifacts`.

#### Scenario: Boot closure and SHA-256 parity pass between `packages/editor-host/dist` and `apps/mobile/assets/web-dist`
- **WHEN** `bun run prepare:mobile-editor` and `bun run check:artifacts` run
- **THEN** `auditMobileEditorClosure` confirms heavy chunks remain dynamic-only and `auditMobileEditorAssetParity` confirms 100% file-list and SHA-256 match between `packages/editor-host/dist` and `apps/mobile/assets/web-dist`
