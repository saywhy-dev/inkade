# Proposal: Inkade Mobile V2.3 Full Native Redesign & Web Core-Flow Parity

## Why
A full codebase, Android 15 screenshot, and Web-to-Mobile 1-to-1 flow audit revealed three systemic issues blocking mobile quality:
1. **Fragmented Native Primitives & Over-Engineered 10-Skin Carryover**: While `apps/mobile` wisely uses lightweight custom React Native primitives (no heavy third-party RN UI kit), 6 essential primitives are missing (`MobileInput`, `MobileSwitch`, `InsetGroup`, `MobileCard`, `MobileBanner`, `ScrollEdgeMask`), `MobileRow` owns screen padding (forcing `-10/-12/-14/-16/-18` negative-margin hacks across 7+ files), and carrying over all 10 Web Control UI skins touches 31 files, mutates radii/borders unpredictably, and fights visual consistency.
2. **Layout & Ergonomic Defects**: Duplicate `+` controls in Tasks, physical collision between the Agenda unscheduled pill and the floating tab dock, text bleed beneath the floating reader bar (`doc-read-light.png`), stacked top banners violating `Budget = 1`, `3+2` unbalanced Appearance grid, and 7 nested `<Modal>` overlays in Settings.
3. **6 Real Web Core-Flow Gaps**:
   - **P0-1 Unified Inbox**: Mobile only projects docs/clips and misses ADE approvals, conflicts, briefing failures, Agent quiet digests (`undoBatch`), comment replies, and a `snoozed` view.
   - **P0-2 Inline AI Rewrite, Real Dispatch ADE & Thread Steering**: Mobile selection bar lacks in-place AI rewrite (`/ai/rewrite/stream`) and real ADE thread dispatch (`threadBindings.upsert` — currently faked via `/capture`), and Threads cannot send Steering instructions or retry failed runs.
   - **P0-3 Space Hub & Project Detail/CRUD**: Mobile Projects is read-only and cannot create/edit projects or view main spec docs/milestones; Spaces lack a multi-domain Space Hub.
   - **P1-1 PDF Single-Screen Study**: Opening a PDF-backed outline shows no PDF viewer, highlights, or page distillation.
   - **P1-2 Polymorphic Capture & Media**: Capture hardcodes `kind: "clip"`, blocking new `article`/`outline` creation, templates, and photo/file/audio ingest.
   - **P1-3 Everyday Polish**: Task detail lacks free date selection, project/space switching, subtasks, and comment replies; Daily lacks yesterday rollover; Documents lack public share links and system export.

## What Changes (Zero-Compatibility Migration)
- **Retire all 10 mobile skins** in favor of **1 locked Inkade Native design language** + 3 orthogonal controls: Surface (`light`/`light-dimmed`/`dark`/`dark-dimmed` + Follow System), Accent presets, and Reading Paper/Typography.
- **Consolidate 22 native primitives** in `apps/mobile/src/components/native/index.ts`, remove all parallel private shells (`SettingsHubPrimitives`, `SkinPickerSheet`, duplicate `SpacePickerChips`, business `Alert.alert`, raw `TextInput`/`Switch`), and enforce permanent **ESLint mobile primitive guards**.
- **Implement the Four-Domain Surface Grammar** across all 13 finalized screens (matching Doop canvas `V-xSpE8n34`) and convert Settings modals into native `expo-router` Stack routes.
- **Close all 6 Web Core-Flow gaps (P0-1..3, P1-1..3)** while explicitly keeping heavy desktop-only administration (`/graph`, PowerTable, Kanban drag, MCP Token/Scope editor, Webhook/RSS, Audit Log tables, Schema editor, Presentation modal) on Web.

## Verification & Gates
- `bun run prepare:mobile-editor && bun run verify:mobile-editor`
- `bun run check:static` (all 14 static gates incl. `check:i18n`, `check:deps`, `check:knip`, `check:health:strict` with `apps/mobile/app/** <= 220L`)
- Uncached `bun run lint` (including new mobile ESLint primitive guard tests)
- `bun run typecheck`
- `bun run test` (all mobile, `editor-host`, ESLint plugin, and workspace unit/integration suites)