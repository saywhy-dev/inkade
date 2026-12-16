# Design

## Context

See [proposal.md](./proposal.md) for user-facing motivation and live DOM/codebase evidence. Key architectural constraints in Inkade that shape every technical decision below:

- **Zero-compatibility rule (`AGENTS.md`)**: Unreleased product with zero external users. Replace fragmented internal APIs and UI widgets in one wave; do not preserve legacy quick-add bars, old DnD helpers, or dual-code paths.
- **License & package boundaries (`AGENTS.md`)**: Strictly MIT / Apache-2.0 / BSD / ISC. `packages/core` has zero IO/internal dependencies; `packages/ui` does not depend on `core`/`sdk`; `apps/server/src/{routes,services}/**` cannot import `drizzle-orm` directly (37 narrow repo ports in `@inkade/db`).
- **10 Skins & L1 Token Isolation**: `--inkade-*` tokens in `packages/ui/src/theme/tokens.css` are framework-owned and MUST NOT be overridden by skins (`check:css-tokens`). All UI must pass WCAG 2.1 AA contrast across all 10 skins in light + dark mode.
- **i18n & Structural Health**: 100% `zh-CN`/`en-US` symmetry (`check:i18n`), logical files `<= 1000` lines (prefer modular `<= 400` lines), mobile route shells `<= 220` lines, cyclomatic complexity `<= 35`, zero circular deps (`check:deps`).
- **Installed Engines**: `@atlaskit/pragmatic-drag-and-drop@4.0.0` (Apache-2.0, exports `preserveOffsetOnSource` at `/utils/preserve-offset-on-source`), `@fullcalendar/react@7.1.5` (MIT, already bundles `daygrid`, `timegrid`, `list`, `multimonth`, `interaction`, and `@full-ui/headless-calendar`, lazy-loaded into `vendor-calendar`), and `croner` (MIT, already used for briefings).

## Goals / Non-Goals

**Goals:**
- Establish four reusable, deep architectural modules (`PaneHeader`, `resolveTaskCreateIntent` + `<TaskComposer>`, anchored `pragmatic-dnd`, and `features/tasks/agenda/**`) that eliminate symptom-level CSS/glue patches.
- Guarantee `|Δbottom| <= 0.5px` across all horizontal split-pane subheaders at `1280px` and `1440px` via CSS contract + Playwright geometric gates + ESLint rule.
- Unify task syntax parsing identically across Core, Server, Web, and Mobile, eliminating client/server drift.
- Deliver physically anchored (`preserveOffsetOnSource`, zero jump, zero narrow-clamping) DnD with within-column reordering and edge auto-scroll.
- Deliver a true enterprise-grade Agenda calendar (6 views, zero left-border stripes, bidirectional time-blocking, anchored quick-edit popover + Pomodoro trigger, planning sidebar, undo, recurring previews, auto-refresh + outbound ICS, and native Mobile Agenda).

**Non-Goals:**
- **Cloud OAuth two-way Google Calendar / Microsoft Graph sync**: Excluded because Inkade is local-first self-hosted without a mandatory cloud OAuth proxy/secret vault. Inbound auto-refreshing ICS + outbound scoped `feed.ics` cover cross-calendar visibility while preserving a clean CalDAV/OAuth adapter seam for a future change.
- **AI auto-scheduling (Motion/Reclaim-style automatic task shuffling)**: Excluded to keep scheduling deterministic, local-first, and human-controlled.
- **FullCalendar commercial plugins (Resource Timeline)**: Forbidden by MIT/permissive license policy and unnecessary for personal/workspace time-blocking.

## Decisions

### Decision 1: Enforce Split-Pane Geometry via `PaneHeader` + Shared Header Grid Track

- **Choice**: Create a canonical `PaneHeader` composite in `packages/ui/src/composites/PaneHeader.tsx` (zero business dependencies) backed by L1 tokens in `packages/ui/src/theme/tokens.css`:
  - `--inkade-pane-header-h: var(--inkade-subheader-h)` (`2.5rem` / `40px`)
  - `--inkade-pane-divider: var(--inkade-divider)`
  - Strictly `height: var(--inkade-pane-header-h)`, `shrink-0`, `box-border`, `flex items-center`, `overflow-hidden`, single-row (`flex-nowrap`), sole owner of `border-b border-[var(--inkade-pane-divider)]`, emitting `data-pane-header` and `data-pane-seam-group`.
  - Split layouts (`InboxView`, `TasksAgendaView`, `LibrarySplitMasterDetail`, `ThreadsView`) render left/right panes where each pane starts with `<PaneHeader data-pane-seam-group={route} />` at the exact same top offset (or share `grid-template-rows: var(--inkade-pane-header-h) minmax(0, 1fr)`).
  - Overflowing action bars (`InboxClipDetailView`, `InboxDigestDetailView`, `AgendaToolbar`) expose prioritized primary buttons plus a `⋯` overflow menu instead of `flex-wrap`.
  - In `/inbox`, Left pane's primary search/filter bar aligns 1:1 at `40px` with Right pane's detail action bar (`Δbottom = 0.0px`); Left pane's 5 category pills (`异常/动态/捕获/系统/已暂缓`) live inside an inset pill strip within the queue body rather than a second competing header hairline.
  - On `/daily`, `DailyTodayFocusStrip` keeps a clean quiet bottom hairline followed by `24px` breathing space, while `OutlineToolbarHeader` in `DailyMainCanvas` renders a **borderless** quiet section header (`今日笔记` on the left when `!showBreadcrumbs`, compact utility buttons on the right) so there is never an 80%-blank double-hairline strip.
- **Alternatives Considered**:
  - *Tweak `py-*` padding per page (`py-1.5` vs `py-2`)*: Rejected—this is exactly what failed during previous craft waves because `flex-wrap`, font metrics, and inconsistent `border-border/70` vs `--inkade-divider` re-introduce drift at 1280px vs 1440px.
  - *Lift the header above the split container as a single full-width bar*: Works for some views, but breaks column-scoped toolbars (Inbox left filter vs right item actions; Agenda left backlog title vs right date/view controls). Equal-height `PaneHeader` across siblings preserves spatial ownership while guaranteeing a razor-straight continuous horizontal seam.
- **Enforcement**:
  - Extend `e2e/layout-craft-gates.spec.ts` to pair sibling `[data-pane-seam-group]` headers at `1280x800` and `1440x900` and assert `Math.abs(a.bottom - b.bottom) <= 0.5`, `Math.abs(a.height - 40) <= 0.5`, and no colliding horizontal dividers within `12px` across `/inbox`, `/tasks?view=agenda`, `/daily`, `/library`, `/threads`, `/docs`.
  - Add ESLint rule `inkade-arch/no-ad-hoc-pane-header` (or extend existing `inkade-arch` plugin) to flag raw `border-b` + `py-*`/`min-h-11` headers inside split-pane components.

### Decision 2: Single Core Pipeline (`resolveTaskCreateIntent`) + 3-Variant `<TaskComposer>`

- **Choice**: Move all quick-syntax resolution and context-default merging into one pure function in `packages/core/src/tasks.ts`:
  ```ts
  resolveTaskCreateIntent(input: {
    rawText: string;
    referenceDate: string;
    contextDefaults?: Partial<TaskCreateContextDefaults>;
    explicitOverrides?: Partial<TaskCreateOverrides>;
    dismissedTokenIds?: readonly string[];
  }): ResolvedTaskCreateIntent
  ```
  - **Server alignment**: `apps/server/src/services/task/mutations.ts` invokes `resolveTaskCreateIntent` whenever `parseQuickSyntax: true` (using caller `referenceDate` or server workspace today), stripping consumed tokens and populating `priority`, `scheduledDate`, `scheduledSlot`, `scheduledStartMin`, `durationMin`, `dueDate`, `dueTimeMin`, `recurrenceRule`, and `tags`—never just `#tags`.
  - **Dismissible NLP tokens**: `parseQuickTaskSyntax` returns source character spans (`{ id, kind, raw, start, end, value }`). Clicking dismiss on a live preview chip adds its `id` to `dismissedTokenIds`, recomputing `cleanTitle` with that phrase preserved verbatim (matching Todoist's trust-building UX).
  - **UI convergence (`apps/web/src/features/tasks/composer/TaskComposer.tsx`)**: One shared React primitive with `variant: "inline" | "modal" | "popover"`, accepting `contextDefaults` (e.g., Daily locks `scheduledDate`, Project locks `projectId` + `spaceId`, Board column locks column attribute, Agenda slot locks `scheduledDate + scheduledStartMin + durationMin`), rendering:
    1. Matched-height title input + submit/cancel controls (`sm` with `sm` = `32px/28px`, or `xs` with `xs`; never mixing `sm` input + `xs` button or `h-8` select + `28px` button).
    2. Live dismissible parsed-token pills strip (appears smoothly when tokens exist).
    3. Compact contextual attribute chips (Date/Time, Priority, Duration, Space/Project, Note toggle) pre-filled from context and editable in-place.
    4. Shared keyboard controller: CJK IME `isComposing` guard, `Enter` submit (+ keep-focus rapid entry mode in inline/popover), `Shift+Enter` notes toggle, `Esc` cancel/collapse.
  - **Mobile alignment**: `apps/mobile/src/features/tasks/TaskCreateSheet.tsx` consumes the exact same `resolveTaskCreateIntent` from `@inkade/core`, displays live dismissible parsed chips, and sends structured fields.
  - **One-click derivations preserved**: Checklist promote (`checklist-promote.ts`), Library highlight-to-task, and inline subtask quick-add keep their 1-click speed while routing through `resolveTaskCreateIntent`.
- **Alternatives Considered**:
  - *Force one identical heavy toolbar into every surface (e.g., putting the full 8-control TasksQuickAddBar inside Board columns and Anytime rail)*: Rejected—destroys visual density in narrow 280px columns.
  - *Keep separate page-specific inputs and just sync server tag parsing*: Rejected—leaves 5 inconsistent keyboard contracts, mismatched control heights, and broken mental models.

### Decision 3: Deep Anchored DnD Module (`preserveOffsetOnSource` + Card-Level Targets + Auto-Scroll)

- **Choice**: Refactor `apps/web/src/features/shared/pragmatic-dnd.ts` into a deep module exposing `bindAnchoredDraggable`, `bindCardDropTarget`, `bindColumnDropTarget`, and `bindDragAutoScroll`:
  - **Grab-anchored preview**: Replace `pointerOutsideOfPreview({ x: "14px", y: "10px" })` with `preserveOffsetOnSource({ element: source.element, input: location.current.input })` imported from `@atlaskit/pragmatic-drag-and-drop/utils/preserve-offset-on-source` (verified present in installed v4.0.0).
  - **Exact geometry**: Clone at exact `Math.round(rect.width)` with `box-sizing: border-box`, `max-height: none`, `margin: 0`, `transform: none` (`scale(1)` so offset math is pixel-exact with zero pointer drift), `container.style.padding = "0"`, and crisp elevation shadow (`0 12px 28px color-mix(in srgb, black 22%, transparent)` + subtle `1px` border).
  - **Card-level drop targets & within-column reorder**:
    - Each card in `TasksBoardColumn` and `LibraryBoardColumn` registers a drop target detecting closest vertical edge (`top` / `bottom` based on pointer Y vs card midpoint) and rendering a crisp 2px `bg-primary` insertion bar with end-caps (`DropIndicatorLine`).
    - Source card renders a same-height dashed ghost slot (`border-dashed border-border/70 bg-muted/20`) instead of `opacity-45` raw content; remove `BoardLane` whole-column tinting when hovering between cards (keep subtle ring only when hovering an empty column).
    - Dropping within the same column computes a fractional `orderKey` via existing `createOrderKeyBetween(prevOrderKey, nextOrderKey)` and persists it; cross-column drops update both the column property patch and the target `orderKey`.
  - **Edge auto-scroll**: Implement a lightweight, zero-dependency rAF edge auto-scroller (or evaluate `@atlaskit/pragmatic-drag-and-drop-auto-scroll` Apache-2.0 via `check:licenses`) bound to `BoardTrack` (horizontal) and column lists (vertical), scrolling proportionally within `48px` of container edges.
  - **Secondary surfaces**: Pass `dragHandle: handleEl` to `draggable()` in `SchemaFieldRow.tsx` so dragging never hijacks inputs/toggles; wire `OutlineItemNodeView` (`outline-item-dnd.ts`) to use the same grab-anchored clean preview.
- **Alternatives Considered**:
  - *Keep `rotate(1deg)` or `scale(0.96)` on the drag clone*: Rejected for v1 because native HTML5 drag image scaling/rotation shifts the grab coordinate relative to `preserveOffsetOnSource` unless offset math is manually compensated per browser DPI. Crisp shadow at `scale(1)` feels rock-solid and matches Linear/Atlassian guidelines.
  - *Migrate to `@dnd-kit`*: Rejected—unnecessary dependency churn when `@atlaskit/pragmatic-drag-and-drop@4.0.0` is already installed, lighter, and natively supports `preserveOffsetOnSource`.

### Decision 4: Enterprise Agenda on Deeply Skinned `@fullcalendar/react@7.1.5` (MIT) + Adapter Isolation

- **Choice**: Retain `@fullcalendar/react@7.1.5` (MIT, already lazy-chunked in `vendor-calendar`) as the calendar geometry/view kernel, eliminate `classicTheme` friction by rewriting `packages/ui/src/theme/fullcalendar.css` around pure Inkade semantic tokens, activate full v7 native capabilities, and isolate FullCalendar behind `apps/web/src/features/tasks/agenda/AgendaCalendarKernel.tsx` so the surrounding enterprise planning UX (sidebar, popovers, shortcuts, undo, capacity, layers) is engine-agnostic.
  - **Zero-left-stripe visual redesign (`fullcalendar.css`)**:
    - Delete `.inkade-fc-task-event { border-left: 2px solid ... }` and `.inkade-fc-external-event { border-left: 2px solid ... }`.
    - Style scheduled Inkade task blocks as Notion Calendar/Amie soft tinted pills: `background: color-mix(in srgb, var(--event-accent) 13%, var(--card))`, uniform `1px solid color-mix(in srgb, var(--event-accent) 28%, transparent)`, `border-radius: 6px`, full readable foreground contrast across all 10 skins.
    - Style external calendar events with muted subtle diagonal hatch or soft neutral tint + leading calendar/lock icon + distinct opacity so meetings imposed by others are instantly distinguishable from owned task blocks.
    - Fix `08:00` axis clipping by removing conflicting `.fc-timegrid-slot { height: 2.1rem }` vs `slotMinHeight={22}` (use a single density-controlled slot height token driven by `preferences.agenda.slotDensity`), adding top padding/inset on the scrollgrid header/axis labels (`slotHeaderContent`), and scrolling cleanly to `workHoursStart - 30m` so the first working-hour label has full vertical clearance.
    - Style `nowIndicator` with semantic red (`var(--destructive)` / crimson token) hairline + floating rounded clock pill on the time axis (`nowIndicatorHeaderContent`).
  - **6 Views + Native v7 Interactions**:
    - Register `timeGridPlugin`, `dayGridPlugin`, `listPlugin`, `multiMonthPlugin` (optional quick year/quarter jump), `interactionPlugin`.
    - Views: `timeGridDay` (`D`), custom `timeGridThreeDay` (`duration: { days: 3 }`, key `3`), custom `timeGridWorkWeek` (`weekends: false`, key `5`), `timeGridWeek` (`W`), `dayGridMonth` (`M`), `listWeek` (`A`).
    - Enable `selectable`, `selectMirror`, `select` → opens anchored `<TaskComposer variant="popover">` at the selection bounding rect pre-populated with date/start/duration + live time-range label during drag.
    - Enable `dayMaxEvents={3}` / `allDayMaxEventRows={3}` so crowded all-day trays collapse cleanly into `+N more` popovers.
    - Enable `businessHours` mapped from `preferences.agenda.workHoursStart` / `workHoursEnd` so off-hours are subtly dimmed.
    - Enable `eventDragStart` / `eventDragStop`: while dragging a scheduled task, highlight the left Unscheduled Backlog rail as an active drop target ("拖到此处取消排期"); if pointer coordinates on `eventDragStop` land inside `anytimeRailRef.getBoundingClientRect()`, clear `scheduledDate / scheduledStartMin / scheduledSlot` and trigger Toast Undo.
    - Render rich `eventContent`: inline stop-propagation `Checkbox` (instant complete!), priority color dot, truncated title, time/duration label (responsive to slot duration so 15m/30m compact blocks stay crisp on 1 line, 45m+ blocks show 2 lines).
  - **Anchored Quick-Edit Popover (`AgendaEventPopover.tsx`)**:
    - Clicking a task block anchors a lightweight popover to `info.el` (no heavy drawer jump): inline complete toggle, quick title edit, date/start/duration chips (`15m / 30m / 45m / 1h / 2h`), priority pills, **Start Focus (Pomodoro / Deep Work)** button wired to `focusSessions.start`, Unschedule button, Duplicate button, and "Open full details" link to `TaskDetailDrawer`.
    - Clicking an external event opens a compact read-only anchored popover (replacing `SelectedExternalEventBanner`) showing calendar color dot + name, time range, location (clickable URL if safe), and description.
  - **Enterprise Planning Sidebar (`AgendaPlanningSidebar.tsx`)**:
    - Uses `<PaneHeader>` (`40px`, exact seam alignment with `AgendaToolbar`).
    - Three clean collapsible sections:
      1. **Mini Month Calendar**: compact 7-column month grid showing busy-day dots (tasks + external events), highlighting active range, clicking jumps calendar date.
      2. **Unscheduled & Backlog Pool ("待安排")**: compact filter pills (All / Overdue / Unscheduled + Space/Project filter), daily planned-hours capacity meter (`已排 Xh / Yh` based on working hours), draggable task cards, and `<TaskComposer variant="inline" />` at top/bottom.
      3. **Calendar Layers**: task color-coding selector (`By Space` / `By Project` / `By Priority`), external ICS subscription rows with visibility switch, **color palette swatch picker** (wiring already-supported backend `color` field!), last-synced relative time, error indicator, manual refresh, "Copy Inkade ICS Feed URL" action, and "Add Subscription" trigger.
  - **Undo Ledger (`useAgendaUndo.ts`)**:
    - Store a bounded undo stack (last 20 schedule changes) capturing `{ taskId, previousPatch, nextPatch, description }`. Every drag, resize, unschedule, or quick-reschedule pushes an entry and displays a Toast with an `Undo` action; `Cmd/Ctrl+Z` (outside text inputs) pops and restores via `onUpdateSchedule`.
  - **Backend & Data Semantics**:
    - **Task & Preferences Schema**:
      - Add optional `scheduledEndDate: string | null` (`scheduled_end_date` column in `packages/db/src/schema/sqlite/work-items.ts` + baseline `0000_enterprise_kernel.sql` per zero-compat single-baseline rule, plus `db:reset` / test fixtures) for multi-day task spans.
      - Add `agenda` slice to `packages/core/src/preferences.ts`: `defaultView`, `workHoursStart` (`"09:00"`), `workHoursEnd` (`"18:00"`), `slotDensity` (`"compact" | "standard" | "comfortable"`), `colorMode` (`"space" | "project" | "priority"`), `showWeekends`, `secondaryTimezone: string | null`, `sidebarCollapsed`, `showCompleted`.
    - **Fix Scoped External Calendar Bug & Wire `getScheduleOverview`**:
      - Fix `apps/server/src/services/calendar-service.ts:396`: external workspace calendar subscriptions belong to the workspace rather than a single space; return enabled subscription events for any authenticated workspace principal with read access (respecting token entity-type/read rules) instead of dropping them when `spaceIds !== "*"`.
      - Wire `useAgendaEventProjection` to consume `getScheduleOverview` (or unified range query) with real `TaskRecord.timezone` / user timezone conversion instead of raw local-clock string concatenation.
    - **Virtual Recurring Previews**:
      - Add a pure helper in `packages/core/src/tasks.ts` (`projectVirtualRecurrences(tasks, rangeStart, rangeEnd)`) expanding active tasks' `recurrenceRule` (using existing RFC5545 parser/rules, capped per task) into non-materialized virtual preview instances (`kind: "task_recurrence_preview"`), rendered with subtle dashed outline on Week/3-Day/Month views; clicking opens the source recurring task.
    - **Background ICS Refresh + Outbound ICS Feed**:
      - Add `apps/server/src/services/calendar-refresh-scheduler.ts` using existing `croner` (default every 15 minutes, non-overlapping lock, honors ETag/304 + SSRF guards + per-subscription backoff on failure).
      - Add `GET /api/v1/calendar/feed.ics` (`apps/server/src/routes/v1/calendar.ts` + serializer in `calendar-service-ics.ts`) emitting valid RFC5545 `text/calendar` (`VCALENDAR` / `VEVENT` with `DTSTART`, `DTEND`/`DURATION`, `SUMMARY`, `UID`, `RRULE`) strictly scoped through `buildEntityScopeConditions` (6-mouth fail-closed pushdown).
  - **Mobile Native Agenda (`apps/mobile`)**:
    - Add native Agenda mode to `apps/mobile/src/features/tasks/` (Day + 3-Day scrollable hourly grid using React Native `ScrollView` + `GestureHandler` swipe day switching + floating current-time line + tap-to-complete / tap-to-quick-edit sheet + unscheduled tasks bottom sheet), keeping `apps/mobile/app/tasks.tsx` route shell `<= 220` lines.
- **Alternatives Considered**:
  - *Hand-build a custom React CSS-Grid calendar from scratch*: Rejected for Stage 1. Re-implementing Day/3-Day/Work-Week/Week/Month/List, multi-day bar spanning, 4-way overlap packing, DST transitions, scroll-while-dragging, `+N more` popovers, and WCAG grid keyboard navigation would require 3,000–5,000 lines of high-risk geometry code when MIT `@fullcalendar/react@7.1.5` already solves all of it cleanly once our own broken `fullcalendar.css` is rewritten. Isolating FullCalendar inside `AgendaCalendarKernel.tsx` preserves a clean swap boundary if a custom engine is ever justified later.
  - *Switch to `@schedule-x/calendar`*: Rejected—adds a second i18n/theme system conflicting with `@inkade/i18n` SSOT and still separates DnD from Pragmatic DnD, with less mature multi-day/overlap edge-case handling than FullCalendar v7.

## Risks / Trade-offs

- **[FullCalendar v7 `classicTheme` specificity battles across 10 skins]** → Mitigation: Audit whether `@fullcalendar/react/skeleton.css` + a pure Inkade semantic theme (replacing `classicTheme`'s obfuscated classes) renders cleanly across all 10 skins; verify with automated WCAG 2.1 AA contrast checks in `e2e/layout-craft-gates.spec.ts` on all 10 skins (light + dark).
- **[FullCalendar external drag vs Pragmatic DnD feel gap]** → Mitigation: Style FullCalendar's `ElementMirror` (`.fc-event-dragging` / `.fc-mirror`) with the exact same Inkade elevation shadow, border radius, and font tokens as `pragmatic-dnd.ts`, and verify grab-anchor behavior in Playwright E2E.
- **[Server-side `parseQuickSyntax` behavior change for existing tests]** → Mitigation: Search all tests calling `tasks.create` with `parseQuickSyntax: true` before switching `mutations.ts`; migrate any test expecting raw `!p1` to remain in title per zero-compat policy, and add cross-layer parity tests (`core` === `server` === `web` === `mobile`).
- **[Mobile bundle size advisory (`verify:mobile-editor` at ~7.06 MiB / 8.50 MiB cap)]** → Mitigation: Ensure `AgendaCalendarKernel` and `@fullcalendar/*` remain strictly lazy-loaded inside `apps/web` and NEVER leak into `packages/editor` or the mobile editor WebView bundle. Run `verify:mobile-editor` after UI/editor changes.
- **[Drizzle baseline schema change for `scheduled_end_date`]** → Mitigation: Per `AGENTS.md` #4/#9, update `packages/db/src/schema/sqlite/work-items.ts` and regenerate/sync `drizzle/0000_enterprise_kernel.sql` cleanly, then verify `check:orphans`, `check:fts-schema`, and `bun run test` on fresh DB bootstrap.
- **[Large scope across 4 workstreams]** → Mitigation: Structure `tasks.md` into 4 cleanly verifiable, independently shippable waves (Wave 1: Pane Seams + Anchored DnD; Wave 2: Unified Task Composer Core/Server/Web/Mobile; Wave 3: Enterprise Agenda Web + Zero-Left-Stripe Skin + Planning Sidebar; Wave 4: Backend ICS Scheduler/Feed + Recurring Previews + Mobile Native Agenda + Full Visual/E2E Gates).

## Migration Plan

1. **Wave 1 (Foundational Geometry & DnD Physics)**: Ship `PaneHeader`, migrate all split-pane views + `/daily` calm header, ship anchored `pragmatic-dnd.ts` + within-column board reorder + edge auto-scroll, and lock geometric Playwright gates + ESLint guard.
2. **Wave 2 (Unified Task Composer)**: Ship `resolveTaskCreateIntent` in `@inkade/core`, align server `mutations.ts`, build 3-variant `<TaskComposer>` and replace all fragmented Web quick-add surfaces, wire Mobile `TaskCreateSheet`, and verify cross-surface NLP parity.
3. **Wave 3 (Enterprise Agenda Web Experience)**: Rewrite `fullcalendar.css` (zero left stripes, 10-skin verified), upgrade `TasksAgendaView` to 6 views + `AgendaCalendarKernel` + click/drag-to-create + drag-to-unschedule + `AgendaEventPopover` (with Pomodoro start) + `AgendaPlanningSidebar` (Mini Month, filterable backlog, capacity bar, calendar layers with color picker) + keyboard shortcuts + Toast Undo.
4. **Wave 4 (Enterprise Calendar Backend & Mobile Parity)**: Add `scheduled_end_date` + `preferences.agenda`, fix scoped `getScheduleOverview`, wire virtual recurring previews, add `croner` ICS auto-refresh + `GET /api/v1/calendar/feed.ics`, build native Mobile Agenda Day/3-Day screen, update `docs/UX-DESIGN-SYSTEM.md` & `docs/ui-baseline/`, and pass full static/unit/E2E/a11y/mobile-editor verification.
5. **Rollback**: Each wave is self-contained and tested against existing + new gates; reverting a wave cleanly reverts its commits without breaking stored SQLite task data (`scheduled_end_date` is nullable and `preferences.agenda` falls back to schema defaults).
