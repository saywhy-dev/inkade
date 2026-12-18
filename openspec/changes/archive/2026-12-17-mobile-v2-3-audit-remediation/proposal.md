# Proposal: Mobile V2.3 Multi-Dimensional Audit Remediation (Waves M-R1 ~ M-R4)

## Why
A 7-module read-only full-stack audit of Inkade Mobile V2.3 (post-merge of `main` `6bdc5f61` into `dev` `dd0c89b2`) uncovered **3 source-verified P0 defects** (Daily cross-day data corruption via `keepPreviousData`, editor 650ms suspend/back-swipe draft loss, and native media unbounded Base64 OOM), **48 deduplicated P1 defects** across 10 systemic root-cause families (`MR-1` through `MR-10`), and **76 P2 craft/parity/guardrail gaps**.

## What Changes
Deliver all 4 remediation waves in a structured, gate-verified Spec Harness run:
- **Wave M-R1 (P0 & Session/Purge Baseline)**: Eliminate Daily cross-day contamination, editor suspend/navigation draft loss, native media Base64 OOM & Android picker hang, 401 `SESSION_EXPIRED` permanent write freeze, post-purge ownerless draft writeback, `sync-meta` leakage, and WebView purge swallowing.
- **Wave M-R2 (Dual-Track Integrity, Cross-Layer Wiring & Write Gating)**: Fix Capture attachment 404 race & Daily missing bind, optimistic write rejection rollback, Revision-to-replica divergence, conflict `blocked_by_dependency` invisibility, `SQLITE_FULL` quota degradation, server+SDK Search `entityType`/`projectId` drop, Trash online restore cache invalidation, Saved View filter truncation, Milestone offline replica fallback, Outline revision refresh, and client-side scope/hard-delete/milestone-delete gating.
- **Wave M-R3 (Feature Closures & Cross-End Parity)**: Wire Inbox briefing retry/dismiss, Threads cancel/release, anti-fake-Inbox-Zero aggregation, `completed`/`attention` Agent buckets, TaskDetail/ProjectForm state isolation, multi-day task reschedule & space/project/milestone cascades, Agenda untimed interactions & UTC+8 timezone windowing/recurrence, pending deep-link/share replay, WebView link/clip locks, formatted-selection AI rewrite matching, authenticated PDF byte fetching/caching, ADE deep-link fallback, and Outline command matrix parity.
- **Wave M-R4 (Native Modal/Sheet Ergonomics, A11y & Automated Guardrails)**: Serialize double-Modal transitions (`ProjectFormSheet`, `Agenda`, `TaskDetailState`), make `ConfirmActionSheet` scroll-safe, fix `ToastHost` keyboard/footer overlap, calibrate light `warning` WCAG AA contrast (>= 4.5:1), close 17 touch-target gaps, expand ESLint mobile architecture guards & delayed-Modal/fontScale test harness, and pass all milestone gates including `verify:mobile-editor` and full test suite.

## Non-Goals
- Do NOT reintroduce 10 UI skins on mobile or remote-sync device-local appearance preferences.
- Do NOT bundle `pdfjs-dist` / `vendor-pdf` / `pdf.worker` into `packages/editor-host` (explicitly forbidden by mobile-editor bundle closure budget).
- Do NOT weaken any ratchet ceiling (`check:ratchet-lock`, `highComplexityFunctions <= 32`, `deadExports = 0`, `apps/mobile/app/** <= 220L`, `100% zh-CN/en-US i18n symmetry`).
- Never run `git push`.