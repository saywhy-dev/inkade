# Design

## Context

See `proposal.md` for motivation and wave boundaries. Phase 3 fixes FullCalendar v7 visual/direct-manipulation regressions, centralizes all task optimistic mutations solely inside `@inkade/sdk` (M1), repairs 5 cross-view task filter/grouping linkages, and resolves remaining non-Agent P0 editor/library defects.

## Goals / Non-Goals

**Goals:**
- Resolve FullCalendar contrast, mirror Checkbox leakage, resize hitbox clipping, `task === null` cross-page click (`M2 P0-2`), untimed hover specificity, dark micro-typography (`M2-P2-17`), multi-day month drag-select, and Calendar Layers popover extraction.
- Keep optimistic task mutations in **one single layer** (`@inkade/sdk`) with `onMutate` + `onError` rollback across both Sync-enabled and `!syncCtx?.engine` online fallbacks, background recurring `syncNow()`, `calendarEvents` cascade refresh, and `inkadeNotifier.withUndo` safety net (M1 + Blindspot #3).
- Eliminate the 5 Tasks cross-view fake linkages, unify `boardGroupBy`, polish `TaskDetailDrawer` + online `BridgeSession` delegation (`ThreadSteeringBar`), and fix `/task` callbackless alert (`M3 P0-3`), `DocumentListView` scroll inversion (`M4 P0-9`), `MarginaliaHighlightCard` (#9), `DocumentTasksPopover` (#11), `DailyNodeContextMenu` (`M4-P1-6`), and `LibraryToolbarHeader` (`M4-P1-4`).

**Non-Goals:**
- No duplicate UI-layer optimistic arrays in `apps/web/src/features/tasks/` (strictly forbidden by M1).
- No Settings IA reorganization, global 20+ error string humanization, or site-wide CJK IME audit (Phase 4).
- No Phase 5 deferred features (`G1`/`G2`/`G3`).

## Decisions

1. **FullCalendar v7 Contrast, Mirrors, Resize, and `task === null` Projection (`M2 P0-1/2`):**
   - *Verified live source*: `packages/ui/src/theme/fullcalendar.css:52-57` binds `--fc-classic-event-contrast` and `--fc-event-contrast-color` to `var(--foreground)` instead of `var(--primary-foreground)`; `:87` clips `bottom: -4px` resize handles via `overflow: hidden`; `:103` places `.inkade-fc-untimed-event` after `:hover`; `:79-110,241-245,279-294` uses 7% light tint and `9px`/`10px` fonts; `apps/web/src/features/tasks/useAgendaDragDrop.ts` omits `className`/`color` in `Draggable.eventData`; `AgendaEventCard.tsx:35-38,135` renders `<Checkbox>` on mirrors; `AgendaCalendarKernel.tsx:194-196` ignores `extended.task === null` `task_summary` entries; `agenda-kernel-support.tsx:72-101` drops `scheduledEndDate` on multi-day month drag-select.
   - *Decision*: Fix contrast variables to `var(--primary-foreground)`, populate `className`/`color` on `Draggable.eventData`, suppress Checkbox when `info.isMirror || info.isSelectMirror`, remove resize hitbox clipping and render centered top/bottom grip lines with `ns-resize` + `eventResizableFromStart`, raise `:hover` rule specificity, boost dark tints (14%/32%) and clamp fonts to `10–11px`, forward `scheduledEndDate` on month drag-select, and add a `task_summary` click branch in `AgendaCalendarKernel.tsx:194-196` opening task details. Move `AgendaCalendarLayers` (with 8 swatches tucked in a Popover) out of `AgendaPlanningSidebar.tsx:211-232` to the top-right Agenda toolbar Popover, refactor `AgendaTaskQuickEditor.tsx` duration/priority onto `SegmentedControl` + color dots, fix `AgendaMiniMonth.tsx:180-183` (`hover:bg-primary/18` + `ring-1 ring-primary/60` on Today), and align `AgendaToolbar.tsx:153-155` counts.

2. **Single-Layer `@inkade/sdk` Optimistic Task Mutations + `withUndo` Net (M1 / Blindspot #3):**
   - *Verified live source*: `packages/sdk/src/react/sync/local-first-tasks.ts:122-260,479-525` (`useLocalFirstTaskMutations`) skips optimistic cache writes when `!deps.syncCtx?.engine` and awaits `syncNow()` synchronously on recurring tasks (`:243-249,479-490`); `packages/sdk/src/react/mutations/tasks.ts:98-212` has no `onMutate`/`onError` rollback; `packages/sdk/src/react/replica/replica-cache-sync.ts:103-160` (`syncTaskCachesFromReplica`) does not refresh `calendarEvents`; `apps/web/src/features/tasks/agenda/useAgendaTaskCompletion.ts:13-25` works around the missing SDK optimism; `apps/web/src/features/tasks/hooks/useTaskLifecycleMutations.ts:68,173` omits `inkadeNotifier.withUndo`.
   - *Decision*: Implement optimistic `onMutate` + snapshot `onError` rollback inside `@inkade/sdk` (`useLocalFirstTaskMutations` including `!syncCtx?.engine` branch + `packages/sdk/src/react/mutations/tasks.ts`), fire recurring `syncNow()` asynchronously after upfront `markRecentlyCompleted`, extend `syncTaskCachesFromReplica` to invalidate/update mounted `calendarEvents` queries, prune the obsolete comment and completion overlay duplication in `useAgendaTaskCompletion.ts` (preserving only `latestByIdRef` so open popovers stay addressable), and wire `inkadeNotifier.withUndo` on task delete, batch update, and uncompleted-list completion toggles in `useTaskLifecycleMutations.ts`.
   - *Exemplar*: Follow `packages/sdk/src/react/sync/local-first-entities.test.tsx` and `apps/web/src/features/tasks/tasks-local-first-mutations.test.tsx` (using `run-mutation-tests.ts` paired tests for `local-first-tasks.ts` and `replica-cache-sync.ts`).

3. **5 Tasks Cross-View Fake Linkages & `TaskDetailDrawer` Polish (`M2-P1-3/4/5/6/7/9/11/13`):**
   - *Verified live source*: `TasksHeaderBar.tsx:180-185`, `TasksWorkspaceContent.tsx:117-201,254-276`, `AgendaViewOptionsPopover.tsx:161-168`, `tasks-filter-rules.ts:69-79`, `TasksBoardColumn.tsx:364-379` (`onClickTag` omitted while `TaskMetaBadges.tsx:359` wires click), `useTasksFilterAndUrlState.ts:42-83,242-287`, `TasksBoardView.tsx:150`, `useTasksListModel.ts:93-131,285-291`, `TasksView.tsx:137-153`, `useTasksWorkspace.ts:195`, `TaskDetailDrawer.tsx:311-331`, `TaskPropertyMoreGroup.tsx:171-203`, `TaskDetailSubtasksSection.tsx:62-112`, `TaskDetailHeader.tsx:173-234`, `TaskDualTrackSection.tsx:80-153`.
   - *Decision*: Hide `groupFilter` in Agenda `TasksHeaderBar`, whitelist `showCardDetails`/`showCompletedInAll` in `ViewDisplayPopover` by active view/group, disable overridden Agenda `showCompleted` with hint + fix `is_not completed`, forward `onClickTag` in `TasksBoardColumn`, unify all 4 `boardGroupBy` options under one state source, forward single `space`/`tag` filters in `useTasksListModel`, clear `selectedBatchIds` when leaving `list`, decouple KPI counts, merge duplicate "More properties" sections in `TaskDetailDrawer`, add subtask header/divider/hover menu/`Esc` blur guard/parent breadcrumb, and display online `BridgeSession` green dots + embedded `ThreadSteeringBar` in `TaskDualTrackSection`.

4. **Editor `/task` Fallback, Library Full-Width Scroll, Marginalia & Context Menu P0s (`M3 P0-3`, `M4 P0-9`, `M4-P1-4/6`, #9/#11):**
   - *Verified live source*: `packages/editor/src/article/article-editor/article-slash-command-groups.tsx:260-272` + `InkadeTaskBlock.tsx:115-122` + `InkadeTaskNodeView.tsx:49-75`; `apps/web/src/features/library/DocumentListView.tsx:171-185`; `packages/editor/src/core/MarginaliaHighlightCard.tsx:172-201,390-395`; `apps/web/src/features/docs/DocumentTasksPopover.tsx:166-177`; `apps/web/src/features/daily/DailyNodeContextMenu.tsx:32-35,135-137`; `apps/web/src/features/library/components/LibraryToolbarHeader.tsx:109-120,196-210,364-406`, `LibraryBoardColumn.tsx:148-203`, `useLibraryTableState.ts:102-105`.
   - *Decision*: Hide or cleanly disable `/task` insertion when `onQuickCreateTask` is absent (never inserting `role="alert"` dead cards), lift full-width `<ScrollArea lockAxis="x">` outside `resolveWidthContainerClass` in `DocumentListView.tsx:171-185`, float `MarginaliaHighlightCard` action buttons top-right and deduplicate convert-to-task, switch `DocumentTasksPopover` to `rounded-md` input with dedicated placeholder, gate `DailyNodeContextMenu` task actions strictly on `viewMode === "tasks"` without `focusRootId` fallback, and synchronize `LibraryToolbarHeader` Highlights/Board/Table metadata and sorting.

## Risks / Trade-offs

- **Optimistic cache rollback drift between `tasks` and `calendarEvents`** → Mitigation: Snapshot all matching query entries in `onMutate` before writing and restore every snapshot atomically in `onError`.
- **FullCalendar resize CSS affecting click targets on short 15-min slots** → Mitigation: Keep `pointer-events` cleanly scoped to resize handles vs card title click and verify via Playwright drag/resize tests.
- **Subtask `Esc` vs `onBlur` race** → Mitigation: Track a ref/cancel flag before blurring in `TaskDetailSubtasksSection` so `Esc` aborts rename without triggering `commitRename`.

## Migration Plan

1. Upgrade `@inkade/sdk` (`local-first-tasks.ts`, `mutations/tasks.ts`, `replica-cache-sync.ts`) and verify `tasks-local-first-mutations.test.tsx` + `local-first-entities.test.tsx` pass with `onError` rollback tests.
2. Land FullCalendar CSS & Agenda component updates (`fullcalendar.css`, `useAgendaDragDrop.ts`, `AgendaEventCard.tsx`, `AgendaCalendarKernel.tsx`, `AgendaCalendarLayers.tsx`, `AgendaTaskQuickEditor.tsx`, `AgendaMiniMonth.tsx`, `AgendaToolbar.tsx`, `useAgendaTaskCompletion.ts`).
3. Fix the 5 Tasks cross-view linkages, `useTaskLifecycleMutations.ts` `withUndo`, and `TaskDetailDrawer` + `TaskDualTrackSection` online Bridge + `ThreadSteeringBar`.
4. Fix `/task` (`M3 P0-3`), `DocumentListView.tsx` (`M4 P0-9`), `MarginaliaHighlightCard`, `DocumentTasksPopover`, `DailyNodeContextMenu` (`M4-P1-6`), and `LibraryToolbarHeader` (`M4-P1-4`).
5. Run independent fresh-context diff review + remediation wave, then execute Phase 3 milestone gates (`tasks-local-first-mutations.test.tsx`, `test:mutation --mutate packages/sdk/src/react/sync/local-first-tasks.ts packages/sdk/src/react/replica/replica-cache-sync.ts`, Agenda/Tasks/Library/Editor unit tests, Playwright drag/resize E2E, `check:static`, `lint`, `typecheck`, `prepare:mobile-editor` + `verify:mobile-editor`).
