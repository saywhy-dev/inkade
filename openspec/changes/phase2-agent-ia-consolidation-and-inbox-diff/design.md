# Design

## Context

See `proposal.md` for motivation and wave boundaries. Phase 2 executes the Zero-Legacy Agent/Threads IA subtraction (retiring `/threads` and `ConnectAiPage.tsx` while consolidating asynchronous decisions into `/inbox` and in-place entity capsules), built on Phase 1's verified delegation/comment state machine and `useSessionCapabilities` hook.

## Goals / Non-Goals

**Goals:**
- Migrate cross-module helpers cleanly BEFORE deleting `apps/mobile/src/features/threads/` and `apps/web/src/features/threads/`, keeping zero dangling imports, updating all deep links/Desktop/E2E targets, and retaining `apps/web/src/pages/connect-ai/*` for Settings (B3 / B4 / M4).
- Close `/inbox` as the single async decision center across Web and Mobile (fixing `M4 P0-8` filter reset, dedicated skeletons, Briefing humanized errors, inline conflicts, `batchId` digest rollback, and Mobile `options[]`/`adjusted`).
- Fix `DocumentHistoryReviewView` (`M3 P0-4`) + `openDocument(id, { reviewDiff: true })`, Inspector `all` tab loading/error (`M3 P0-5`) + interactive session capsule reusing `ThreadSteeringBar` (M3), unified `@agent` (`M3 P0-6`), Spaces collaboration count parity (`M4 P0-7`, B4), and Daily outline agent badge inheritance (Blindspot #2).

**Non-Goals:**
- No edits to `apps/web/src/pages/connect-ai/*` internals or Settings group restructuring (Phase 4).
- No FullCalendar/Tasks direct manipulation or SDK optimistic mutations (Phase 3).
- No Phase 5 deferred features (`G1`/`G2`/`G3`).

## Decisions

1. **Migrate-Before-Delete Sequencing & Retaining `pages/connect-ai/*` (B3 / B4 / M4):**
   - *Verified live source*:
     - Mobile cross-module imports into `apps/mobile/src/features/threads/`: `DocumentAiAdeSheet.tsx:22`, `DocumentRevisionDiffView.tsx:7-8`, `InboxPendingRow.tsx:17-18`, `inbox-helpers.ts:27`, `useMobileInboxActions.ts:21`, and `mobile-native-screens-w3.test.ts:69`.
     - Web steering reuse: `apps/web/src/features/agents/ThreadSteeringBar.tsx:31` already supports `variant="stacked" | "inline"` and IME `shouldSubmitWithSendKey` guard (making `ThreadBindingSteeringPanel` redundant).
     - `IntegrationsSettings.tsx:18` reuses `apps/web/src/pages/connect-ai/ContextPackPreviewPanel.tsx` and hooks.
     - Desktop/Core/Server links: `packages/core/src/deep-link.ts:228-252`, `deep-link-format.ts:70`, `apps/mobile/src/shell/deep-link-mapper.ts:85-95,295-310`, `apps/desktop/src/bridge.ts:167` & `desktop.test.ts`, `apps/server/src/verify-e2e.ts:221`, `apps/web/src/components/top-header/MobileViewSwitcherDrawer.tsx:73`, `apps/web/src/components/command-palette/use-waiting-threads-group.tsx:59,75,86`, 7 Inbox components (`InboxDetailPane`, `InboxConflictView`, `InboxBindingOutcomeView`, `InboxBlockingQuestionView`, `InboxBriefingFailedView`, `InboxQueueSection`, `InboxThreadDetail`) + `InboxQueueRowItem`/`InboxQueueVirtualRows`, `EntityContextMenus.tsx:403`, `navigation.ts:80,181`, `route-meta-resolver.ts:27,39`, `SidebarNavLink.tsx`, `scripts/eslint-plugins/architecture/rules-layout.ts:10`, `scripts/eslint-plugin-inkade-architecture.test.ts:67-88`.
   - *Decision*:
     - Step 1: Relocate Mobile `ThreadDiffPreview.tsx`, `thread-diff-helpers.ts`, `threads-helpers.ts`, and `useThreadBindingLifecycleActions.ts` into `apps/mobile/src/features/inbox/` or `apps/mobile/src/components/threads/`, and relocate any minimal Web projection helpers needed by Settings diagnostics/Inspector out of `features/threads/`.
     - Step 2: Update all consumers, deep links (re-routing `thread`/`threads` deep links to `/inbox` or entity target), Desktop tray/notification handlers (`bridge.ts:167`), and Web shell callbacks (`onOpenThreads` removed).
     - Step 3: Delete `apps/mobile/app/threads.tsx`, `<Stack.Screen name="threads" />` (`app/_layout.tsx:158`), `apps/mobile/src/features/threads/`, `apps/web/src/features/threads/**`, `/threads` route, `"threads"` from `PRIMARY_NAV_ITEM_IDS`/`badgedPrimaryNav`, `G T`, `apps/web/src/pages/ConnectAiPage.tsx` ONLY (keeping `pages/connect-ai/*`), `/connect` redirect (`settings-and-mobile-routes.tsx:29-34`), `"connect"`/`G C`, and fake `ade` Tab in `DocumentAiAdeSheet.tsx`.
     - Step 4: Clean `packages/i18n/src/locales/{zh-CN,en-US}/*` eliminating `AdeThreadBinding`/`ADE`/`租约`/`解除绑定`/`Deep Link` and collapsing end actions into `停止` vs `移除记录`.

2. **Inbox Triage Closure & Dedicated Skeletons (`M4 P0-8`, `Agent IA F7`):**
   - *Verified live source*: `InboxView.tsx:465-466` / `InboxQueueRowItem.tsx:181-194` fail to reset `filterRules` & `unreadOnly`; `TabsStatusBanners.tsx:228` and `apps/mobile/app/(tabs)/inbox.tsx:44,52` push `/threads`.
   - *Decision*: Reset `filterRules` + `unreadOnly` + `filterText` + `activeTab` together in empty clear-filter actions; replace borrowed `LibraryListSkeleton`/`TrackChangesSkeleton` with structured Inbox queue & detail skeletons (removing double `p-2`); align `InboxClipDetailView` header slots; map Briefing error strings via `resolveUserFacingError`; handle conflicts inline ("Stop one" + `openDocument(id, { reviewDiff: true })`), digest `batchId` rollback + Diff, and Mobile `options[]` + `adjusted` approval actions inside `/inbox`.

3. **History Review Takeover, Inspector Capsule, & Spaces Collaboration Parity (`M3 P0-4/5`, `M4 P0-7`, B4):**
   - *Verified live source*:
     - `apps/web/src/features/docs/DocumentDetailView.tsx:252-270,432-444` keeps `DocumentHeaderBar` rendered when `historyReviewOpen` is true; `DocumentHistoryReviewView.tsx:79,122,137` hardcodes `"Review apply: vX → vY"`, uses fixed 3-column grid `grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,14rem)]`, and wraps center pane in raw `overflow-y-auto`.
     - `apps/web/src/features/docs/inspector/InspectorActivityTimelineSection.tsx:83-101` checks `revisionsPending && activityFilter === "revisions"`, swallowing loading/error states when `activityFilter === "all"`.
     - `apps/web/src/features/spaces/space-collaboration-groups.ts:16-21` & `SpaceHubHeader.tsx:64` sum `activeThreadCount + openCommentCount`, whereas `SpaceCollaborationTab.tsx:207` passes `bindings: []`.
   - *Decision*:
     - Pass `historyReviewOpen` suppression into `DocumentDetailView` header rendering, add `reviewDiff?: boolean` to `navigation.ts:62-73` `openDocument` + route search + `useHistoryReviewState`, collapse `<1024px` side panels in `DocumentHistoryReviewView`, switch center diff pane to stabilized `<ScrollArea lockAxis="x">`, and localize revision apply summaries via i18n.
     - Surface `revisionsPending` / `revisionsError` when `activityFilter === "all"` in `InspectorActivityTimelineSection`, and turn `InspectorActivityThreadsTab` cards into interactive capsules embedding `ThreadSteeringBar`, steps, approvals, and Stop/Remove actions.
     - For `M4 P0-7` (B4): synchronize `SpaceHubHeader` (`resolveSpaceCollaborationTotal`) and `SpaceCollaborationTab` onto the exact same truth (rendering real active external session cards via `useWorkspaceThreadBindings({ spaceId })` without `/threads` jump buttons, OR converging both strictly onto `openCommentCount` if session cards live solely in entity Inspectors). *Chosen explicit closure*: render real active external session cards inside `SpaceCollaborationTab` (reusing the compact capsule without `/threads` link, keeping `SpaceHubHeader` `activeThreadCount + openCommentCount` truthful) OR converge both strictly on `openCommentCount`—both files are updated together so zero badge-vs-tab divergence can occur.

4. **Unified `@agent` Primitive & Daily Outline Inheritance (`M3 P0-6`, Blindspot #1 & #2):**
   - *Verified live source*: `InspectorAnnotationsTab.tsx:86`, `TaskDetailCommentsSection.tsx:94-160`, `MarginaliaReplyComposer.tsx`, `SuggestionHunkCard.tsx`, `OutlineMetaPortals.tsx:67-76`.
   - *Decision*: Wire `packages/editor/src/core/agent-mention.ts` across all comment/annotation/discussion composers; auto-clear stale `mentionBindingId` in `TaskDetailCommentsSection` when the bound session deactivates; switch placeholder text to neutral non-Agent copy whenever no active session or online Bridge exists; in `OutlineMetaPortals.tsx:67-76`, inherit agent provenance from parent `authorType === "agent"` nodes so child rows suppress per-line blue pill repetition.

5. **Coverage Ratchet & E2E Precision (B3):**
   - *Verified live source*: `scripts/check-coverage-ratchet.ts:75-96` enforces aggregate buckets `apps/mobile/app/` (`85/70/80`), `apps/mobile/src/` (`70/65/94`), `apps/web/src/features/` (`59/54/92`), plus `requireInstrumentedFiles` on `apps/server/src/services/`.
   - *Decision*: Verify aggregate buckets stay green after relocating shared helpers and deleting dead `/threads` modules, verify `check:knip` reports `0` dead exports, and update the 6 hit E2E specs (`a11y-contrast-gates`, `agent-control-plane`, `calendar-ai-preferences`, `control-ui-acceptance`, `first-principles-workflow`, `layout-craft-gates`).

## Risks / Trade-offs

- **Broken imports or coverage bucket dips on large route deletion** → Mitigation: Strictly follow migrate-helpers-first ordering, keep `pages/connect-ai/*` intact, and verify `check:coverage` + `check:knip` immediately after deletion.
- **E2E tests referencing `/threads` or removed labels failing** → Mitigation: Update all 6 affected E2E `.spec.ts` files in the same change to exercise `/inbox`, Task Drawer, and Document Inspector/Diff directly.
- **Decision choice on `M4 P0-7` (`SpaceCollaborationTab`)** → Mitigation: Recommend converging `resolveSpaceCollaborationTotal` and `SpaceCollaborationTab` cleanly onto live `useWorkspaceThreadBindings` cards (with Stop/Open target actions, zero `/threads` jump) OR `openCommentCount` only; verify parity in `SpaceHubScopeAndError.test.tsx`.

## Migration Plan

1. Relocate Mobile/Web cross-module helpers out of `features/threads/`, verify consumer imports compile cleanly.
2. Physically delete `/threads` routes, `features/threads/` directories, `ConnectAiPage.tsx` (retaining `pages/connect-ai/*`), `/connect` redirect, deep-link targets, `onOpenThreads` props, and i18n engineering jargon.
3. Implement `/inbox` triage closures (`filterRules` reset, skeletons, conflict stop/diff, digest `batchId` rollback, Mobile `options[]`/`adjusted`), `DocumentHistoryReviewView` takeover/collapse + `reviewDiff: true`, Inspector `all` state + `ThreadSteeringBar` capsule, `M4 P0-7` Spaces parity, unified `@agent`, and Daily outline inheritance.
4. Update the 6 E2E specs and affected unit tests, run independent fresh-context diff review + remediation wave, then execute Phase 2 milestone gates (`check:static`, `check:knip`, `check:i18n`, `check:ratchet-lock`, `check:artifacts`, `check:coverage`, `lint`, `typecheck`, `test`, `test:e2e`).
