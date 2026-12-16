# Proposal

## Why

Real-world testing of Inkade after the recent UX redesign surfaced five interconnected structural defects that share a single root cause: **ad-hoc per-page UI glue where enforceable architectural primitives were missing**.

1. **Split-pane hairline & spacing misalignment**: Horizontal subheader dividers fail to align across sibling panes (`/inbox` left `40px` vs right `44px`/`73px` wrap = `Δbottom +4px / +33px`; `/tasks?view=agenda` left `40px` vs right `49px` = `Δbottom +9px`; `/docs` `44px` vs Inspector `40px`), and stacked bars on `/daily` crush `DailyTodayFocusStrip` (`border-b`) directly onto a redundant, mostly empty `OutlineToolbarHeader` (`border-b`).
2. **Task creation fragmentation & broken syntax promises**: Inkade has 14 task-entry surfaces across 5 inconsistent forms, and client/server quick-syntax handling diverges—`/daily?view=tasks`, `/projects/$id`, `/docs`, `QuickCaptureDialog`, `⌘K`, and Mobile send raw titles with `parseQuickSyntax: true` while the server only extracts `#tags`, leaving `!p1` and date tokens literally inside titles even when placeholders promise support.
3. **Unnatural drag-and-drop anchor & missing board physics**: `bindPragmaticDraggable` hardcodes `pointerOutsideOfPreview({ x: "14px", y: "10px" })`, clamps preview width to `200–300px`, clips height at `148px`, and rotates `1deg`—snapping the cursor to the top-left corner and causing mid-drag re-wrapping whenever a user grabs a card from its center. Boards also lack within-column reordering, insertion lines, and edge auto-scroll.
4. **Minimal, visually noisy Agenda view vs enterprise calendars**: `/tasks?view=agenda` wraps `@fullcalendar/react@7.1.5` (MIT) with hand-written `border-left: 2px` accent bars (rendering as ugly white brackets on dark surfaces), clipped `08:00` axis labels, Day/Week-only views, no click/drag-to-create timeblocks, no drag-back-to-unschedule, no quick-edit popover, no Mini Month/calendar layers/color picker, no recurring previews, no background ICS refresh or outbound ICS feed, a scope bug that silently drops external events (`calendar-service.ts:396`), and zero Mobile native Agenda parity.

Fixing these with one-off CSS tweaks would repeat the whack-a-mole pattern that caused Craft-2's `border-left` regression. We need a unified, spec-driven upgrade establishing durable layout, composer, DnD, and enterprise calendar primitives.

## What Changes

- **Pane Seam Geometry & Vertical Rhythm**:
  - Introduce a single enforceable `PaneHeader` primitive and shared header CSS grid-track contract (`--inkade-pane-header-h: var(--inkade-subheader-h)` = `40px`, single-row no-wrap with `⋯` overflow, sole owner of `var(--inkade-divider)`).
  - Migrate `/inbox`, `/tasks?view=agenda`, `/library`, `/threads`, `/spaces/$spaceId`, `/projects/$projectId`, and `/docs` + right rail/Inspector onto the contract (`|Δbottom| <= 0.5px` at `1280px` and `1440px`).
  - Eliminate the `/daily` double-hairline crush by replacing the orphaned bordered `OutlineToolbarHeader` strip with a calm, borderless writing-section header (`今日笔记` + quiet inline utility actions) with generous separation below `DailyTodayFocusStrip`.
  - Add Playwright geometric seam gates and an ESLint architectural rule preventing ad-hoc pane headers.
- **Unified Task Composer & SSOT Quick-Syntax Pipeline**:
  - Consolidate quick-syntax parsing and create-input resolution into a single `@inkade/core` pipeline (`resolveTaskCreateIntent`) consumed identically by Web, Mobile, and Server so `!p1`, dates, times, durations, `#tags`, and recurrence work everywhere without leaving raw tokens in titles.
  - Introduce a shared `<TaskComposer>` primitive with three disciplined form factors (`inline`, `modal`, `popover`), featuring Todoist-style live dismissible parsed-token chips, Linear-style deterministic context pills, unified `Enter` / `Shift+Enter` / `Esc` / CJK IME behavior, and matched control heights (`sm` with `sm`, `xs` with `xs`).
  - **BREAKING (Internal UI)**: Retire the fragmented per-page inline quick-add implementations (`DailyFocusTasksList` raw bar, standalone `ProjectTasksSection` bar, `TasksQuickAddBar` duplicate logic, `BoardQuickAddFooter` preview-less form, `AgendaAnytimeRail` preview-less form) in favor of `<TaskComposer>`, while keeping one-click derivations (checklist promote, highlight-to-task) wired through `resolveTaskCreateIntent`.
- **Physically Anchored Global Drag-and-Drop**:
  - Upgrade `pragmatic-dnd.ts` into a deep module using `preserveOffsetOnSource` (`@atlaskit/pragmatic-drag-and-drop/utils/preserve-offset-on-source`), exact source element width (no clamping/truncation/rotation drift), crisp `scale(1)` elevation shadow, card-level closest-edge insertion lines, same-height source placeholders, within-column vertical reordering via `orderKey`, and edge auto-scroll.
  - Wire `SchemaFieldRow` to its real `dragHandle`, upgrade Outline DnD drag previews to match the anchored lift feel, and unify FullCalendar external/internal drag feedback with drag-back-to-pool unscheduling.
- **Enterprise-Grade Agenda & Calendar Suite**:
  - Completely rewrite `packages/ui/src/theme/fullcalendar.css` to remove all left-edge vertical accent stripes in favor of Notion Calendar/Amie-style soft tinted pills with uniform translucent hairlines, fix `08:00` axis label clipping, and establish distinct visual grammar for Inkade Tasks vs All-Day/Untimed tasks vs External Meetings across all 10 Inkade skins (light + dark).
  - Expand `@fullcalendar/react@7.1.5` (MIT) from minimal Day/Week into a 6-view enterprise calendar (**Day**, **3-Day**, **Work Week**, **Week**, **Month**, **Schedule List**) with keyboard shortcuts (`D/3/5/W/M/A/T/←/→/C/⌘Z`), click/drag-to-create timeblocks, drag-back-to-Anytime unscheduling, inline checkbox + priority + duration on event cards, anchored Quick-Edit Popover (complete, duration stepper, start Pomodoro/Deep Work focus, unschedule, duplicate, open details), working-hours shading, red current-time indicator + floating clock pill, secondary timezone column, and Toast Undo.
  - Upgrade the left Agenda rail into a collapsible Enterprise Planning Sidebar: Mini Month picker with busy-day indicators, filterable Unscheduled Backlog with daily planned-hours capacity bar, and Calendar Layers panel with per-calendar visibility toggles and color pickers.
  - Complete backend & data semantics: fix `getScheduleOverview` silent external-event filtering for scoped principals, consume `getScheduleOverview` + real `TaskRecord.timezone` in Agenda, add optional `scheduledEndDate` (multi-day span) and `preferences.agenda` schema, project virtual recurring task previews in visible calendar ranges, add background `croner` ICS auto-refresh scheduler + scoped outbound ICS feed (`GET /api/v1/calendar/feed.ics`), and deliver native Mobile Agenda parity (`apps/mobile`).

## Capabilities

### New Capabilities

- `pane-seam-geometry`: Enforceable split-pane subheader alignment (`PaneHeader`, shared CSS header row-track, single-row overflow, vertical section divider rhythm, and automated geometric Playwright/ESLint seam gates).
- `unified-task-composer`: Single-source task creation intent pipeline (`resolveTaskCreateIntent` across core/server/web/mobile) and shared `<TaskComposer>` primitive (`inline`/`modal`/`popover`) with live dismissible NLP token chips and unified keyboard ergonomics.
- `anchored-drag-and-drop`: Grab-point-preserving drag preview physics (`preserveOffsetOnSource`, exact source dimensions), card-level insertion indicators, within-column `orderKey` reordering, drag-edge auto-scroll, and consistent drag feel across boards, schemas, outlines, and agenda.
- `enterprise-agenda-calendar`: Enterprise-grade time-blocking calendar experience (6 views, zero-left-stripe semantic event styling, bidirectional drag/resize/create/unschedule, quick-edit popover with focus timer integration, planning sidebar with Mini Month & calendar layers, undo ledger, virtual recurring previews, timezone & multi-day support, auto-refreshing inbound + outbound ICS, and Mobile native Agenda).

### Modified Capabilities

<!-- None: `openspec/specs/` currently has no baseline specs. -->

## Impact

- **Core & Preferences (`packages/core`)**: `tasks.ts` (`resolveTaskCreateIntent`), `types/task.ts` (`scheduledEndDate`, `allDay` semantics), `types/calendar.ts`, `preferences.ts` (`agenda` preferences slice).
- **Database & Server (`packages/db`, `apps/server`)**: Optional `scheduled_end_date` column migration/schema sync (preserving clean baseline rules), server `tasks` create path aligned to `resolveTaskCreateIntent`, `calendar-service.ts` scoped overview fix, background `croner` ICS refresh scheduler, `GET /api/v1/calendar/feed.ics` outbound endpoint, schedule mutation undo payload.
- **SDK (`packages/sdk`)**: `tasks` / `calendar` hooks and client methods for schedule overview, outbound ICS feed URL, and subscription color updates.
- **UI & Editor (`packages/ui`, `packages/editor`)**: `tokens.css` (`--inkade-pane-header-h` contract), `PaneHeader` composite, completely rewritten `fullcalendar.css` (zero left stripes, 10-skin verified), `OutlineToolbarHeader` borderless calm mode, `outline-item-dnd.ts` anchored preview.
- **Web App (`apps/web`)**: Migrated split-pane headers across Inbox/Agenda/Library/Threads/Spaces/Projects/Docs, unified `<TaskComposer>` replacing fragmented quick-add bars, upgraded `pragmatic-dnd.ts` + Boards + SchemaFieldRow, full enterprise `features/tasks/agenda/**` suite.
- **Mobile & i18n (`apps/mobile`, `packages/i18n`)**: Mobile `TaskCreateSheet` wired to `resolveTaskCreateIntent` + live syntax preview, new native Mobile Agenda Day/3-Day screen, 100% symmetric `zh-CN`/`en-US` i18n keys.
- **Dependencies**: Zero GPL/commercial dependencies. Reuses already-installed MIT `@fullcalendar/react@7.1.5` (`daygrid`, `timegrid`, `list`, `multimonth`, `interaction`) and Apache-2.0 `@atlaskit/pragmatic-drag-and-drop@4.0.0` (optionally adding MIT/Apache-2.0 `@atlaskit/pragmatic-drag-and-drop-auto-scroll` + `@atlaskit/pragmatic-drag-and-drop-hitbox` if verified via `check:licenses`, or zero-dep internal helpers).
- **Verification**: Extended `e2e/layout-craft-gates.spec.ts` (split-pane `Δbottom <= 0.5px`, no double-hairline crush, no left-stripe on calendar events), new unit/E2E coverage for unified quick-syntax parity, grab-anchored DnD + within-column reorder, and enterprise Agenda workflows (drag-create, resize, unschedule, undo, multi-view, ICS feed).
