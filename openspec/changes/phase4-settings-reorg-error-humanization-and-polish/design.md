# Design

## Context

See `proposal.md` for motivation and wave boundaries. Phase 4 resolves remaining structural settings IA fragmentation (`M5 P0-11`), 20+ raw English error messages (`M5-P1-1`), `SyncStatusPill` queue jargon (Blindspot #6), CJK IME & `closeTab` / `Cmd+W` / single-tab canvas bloat (Blindspot #4/#7), skeleton mismatches, hover/touch occlusion (Blindspot #5), and cross-surface `DocumentHoverPreviewCard` / `BubbleHighlightPanel` / `size="sm"` craft polish, followed by full milestone gates and `docs/ui-baseline/` refresh.

## Goals / Non-Goals

**Goals:**
- Split Settings IA into「外部 Agent 与连接」(consuming retained `apps/web/src/pages/connect-ai/*`),「采集与导入」, and「语义检索与内置智能」; enforce shared `pending / isError + retry / honest empty` + `useSessionCapabilities` across all 12 admin panels (`M5 P0-11`).
- Upgrade `@inkade/ui` `resolveUserFacingError` (`packages/ui/src/composites/notifier.ts`) and humanize all 20+ error surfaces + `SyncStatusPill`.
- Audit all 20+ `onKeyDown` handlers for `isImeReactKeyEvent`, wire `flushActiveSaveHandlers()` / confirmation into `workspace-tabs-store.ts` `closeTab`, keep Web `Cmd+W` browser-safe, and auto-collapse single-tab `WorkspaceTabStrip` on Web.
- Align all domain skeletons, eliminate 5 hover text overlaps and 7 touch black holes, unify `DocumentHoverPreviewCard` SSOT + `BubbleHighlightPanel` + 4 task checkbox sets + `size="sm"` form alignment, and refresh `docs/ui-baseline/`.

**Non-Goals:**
- No Phase 5 deferred capabilities (**G1** batch highlight export/dispatch, **G2** multi-document closed-book synthesis, **G3** voice skeleton fusion per `PRODUCT-STRATEGY-RESEARCH-AND-PRIMITIVES.md`).
- No backend schema or Sync V3 protocol changes (completed in Phase 1).

## Decisions

1. **Settings IA Reorganization & 12-Panel Error/Capability Shells (`M5 P0-11`, `M5-P1-5`, `M5-P2-3/4`):**
   - *Verified live source*: `apps/web/src/pages/settings/registry.ts:153-213` groups `ai` and `integrations` (`mcp` + `clipper` + `rss` + `webhook` + `audio` + `ingest`); `IntegrationsSettings.tsx` imports from `apps/web/src/pages/connect-ai/*`; `ScopeRuleRowList.tsx:63` & `MatchTester.tsx:63` render raw enum strings (`repo_name`, `git_remote`, `path_glob`); `SettingsMobileHeader.tsx:52-60` omits `endAddon` clear button.
   - *Decision*:
     - Reorganize `SETTINGS_SECTION_REGISTRY` + section components into **External Agents & Connections** (one-stop onboarding wizard + 3-tier guardrails + connected Agent kill switch + collapsible active session troubleshooting + retained `ContextPackPreviewPanel`), **Capture & Ingest** (Clipper/RSS/Webhook/Voice/Briefing), and **Semantic Search & Built-in Intelligence** (explicitly labeled workspace-builtin).
     - Wrap all 12 admin panels (`WorkspaceMembersCard`, `WorkspaceInvitationsCard`, `TokensAndScopeSettings`, `SpacesSettings`, `ShareLinksSettings`, `PublicSitesSection`, `AuditLogsSettings`, `WorkflowStatesPanel`, `TemplatesSettings`, `RssPanel`, `WebhookPanel`, `StorageAndDataSettings`) with shared `pending / isError + retry / empty` + `useSessionCapabilities` gating (`M5 P0-11`).
     - Reuse `matchTypeLabels` from `ScopeRuleFormDialog.tsx:173-177` in `ScopeRuleRowList`/`MatchTester`, and add `endAddon` / `WorkspaceSearchInput` to `SettingsMobileHeader`.

2. **Global Error Humanization & `SyncStatusPill` Outcome Guidance (`M5-P1-1`, `M5-P2-1/2`, Blindspot #6):**
   - *Verified live source*: `packages/ui/src/composites/notifier.ts` (`resolveUserFacingError`); raw English surfaces in `SyncEngineStatusCard.tsx:52-58,268`, `SyncDiagnosticsAndDeadLetters.tsx:66-82`, `banner-content-resolver.tsx:142-155`, `SyncGuardBanners.tsx:353`, `QuickCapturePageContent.tsx:207,347`, `composer-attachment-tray.tsx:108`, `ClipperPairCards.tsx:104`, `SyncAndMirrorSettings.tsx:40`, `CommandSearchHeader.tsx:213`, `EmbeddingConfigSection.tsx:143`, `SignInView.tsx:427`, `ViewLoadErrorCard.tsx:135-150`, `DailyOutlineView.tsx:74-76`, 7 editor error blocks (`DocumentDetailView.tsx:400`, `ImageInsertDialog.tsx:104`, `AdeInlinePreviewPanel.tsx:118`, `useArtifactSandboxFrame.ts:177`, `useInkadeViewQuery.ts:93`, `InkadeViewBlock.tsx:121`, `TemplatePropertiesBuilder.tsx:87`); `SyncStatusPill.tsx:30,61-98,315-319`; `quick-capture-surface.tsx:282,323`.
   - *Decision*: Extend `resolveUserFacingError` to map plain string errors, timeouts (`signal timed out`), network failures, auth rejections, and sync dead-letter codes into human-friendly Chinese/English copy with technical detail tucked into collapsible `<details>`. Refactor `SyncStatusPill` removing healthy `opacity-40`, converting Outbox/DeadLetter/Blob kernel counts into user-actionable status prompts (with internal counters collapsed into diagnostics), and align `quick-capture-surface.tsx` (`mx-3.5` -> `mx-4`) and `CommandSearchHeader.tsx` margins.

3. **CJK IME Guard, Tab-Close Flush, Web `Cmd+W` & Single-Tab Collapse (Blindspot #4 & #7):**
   - *Verified live source*: `QuickCaptureFormFields.tsx:92-97`, `TaskDetailCommentsSection.tsx:154`, `AgendaTaskQuickEditor.tsx:99-105`, `ScopeTreeSections.tsx:228`; `apps/web/src/components/shell/ShellShortcutsBridge.tsx:52-75`; `apps/web/src/features/shell/workspace-tabs-store.ts:113-118`; `apps/web/src/components/WorkspaceTabStrip.tsx`.
   - *Decision*: Audit every `onKeyDown` handler in `apps/web/src` & `packages/editor/src` and enforce `isImeReactKeyEvent`; wire `flushActiveSaveHandlers()` / unsaved confirmation into `closeTab`; guard `Cmd+W` / `Cmd+Shift+T` / `Cmd+1..9` in `ShellShortcutsBridge` so only Desktop (Tauri) intercepts browser tab keys; collapse `WorkspaceTabStrip` in Web browser mode when `tabs.length <= 1` freeing 36–40px vertical space.

4. **Domain Skeletons, Hover/Touch Parity, Preview Card SSOT & Form Polish (Blindspot #5):**
   - *Verified live source*:
     - Skeletons: `TasksView.tsx:132` + `TasksWorkspaceContent.tsx:28-50`, `TaskDetailDrawer.tsx:406-412`, `TasksAgendaView.tsx:144-155`, `DocumentDetailView.tsx:396` + `ViewSkeletons.tsx:90-102`, `AuthLoadingSkeleton.tsx:126-143`, `PublicSitePage.tsx:130-139`, `SpaceHubView.tsx:128,157`, `DailyOutlineView.tsx:62-63`, `ProjectDetailView.tsx:296-300`, `GraphCanvas.tsx:219-222`.
     - Hover/Touch: `TaskItemRowActions.tsx:50-58`, `LibraryGridCard.tsx:111-170`, `LibraryListRowItem.tsx:198-214`, `InspectorOutboundRelationsSection.tsx:55-62`, `BacklinksPanel.tsx:324-331`, `OutlineItemNodeView.ts:273`, `InkadeTaskBlock.tsx:193`, `CalloutNodeView.tsx:68`.
     - SSOT & Polish: `DocumentHoverPreviewCard.tsx:57` + `WikilinkNodeView.tsx:84-95` + `MarkdownComponents.tsx:367-439,490-523` + `UnlinkedMentionsSection.tsx:75-82` + `OutlineHoverPreviewCard.tsx:80-82`; `ReaderSelectionToolbar.tsx:65-120` + `editor-bubble-highlight-panel.tsx:155-217` + `BubbleMenuDrawers.tsx:308-372`; `prose.css:247-270` + `MarkdownComponents.tsx:327-332` + `InkadeTaskBlock.tsx:165-193` + `DocumentDetailStage.tsx:382-392`; `TrashListViews.tsx:148-164`, `WorkspaceMembersCard.tsx:113`, `WorkspaceInvitationsCard.tsx:124,143`, `DocumentShareAndTocDrawers.tsx:120-139`, `SchemaTypedFieldControl.tsx:122`, `DigitalGardenFormFields.tsx:183-266`, `QuickCapturePageContent.tsx:270-280,331`, `PublicSiteViews.tsx:106-108`, `TypographyPopover.tsx:161`, `inkade-popover.tsx`, `OutlineTickScrubber.tsx`, `outline-editor.css:157-161`, `ProjectMilestonesSection.tsx:165-180`, `GraphNodeDrawer.tsx:148`, `DailyFocusTasksList.tsx:208-221`, `DocumentHeaderActionRow.tsx:93-97` / `DocumentHeaderMenu.tsx:94-101` / `TableEdgeRailButtons.tsx:78-100`.
   - *Decision*: Build dedicated skeletons per domain view, shift hover bars into reserved flex slots or zero-overlap toggles, expose dedicated touch node menu button in `OutlineItemNodeView.ts`, converge all 5 preview card callers onto `DocumentHoverPreviewPopup`, share `BubbleHighlightPanel`, unify 4 checkbox styles, standardize inline rows onto `size="sm"` + `GridDisclosure`, and finish visual/typography/aria fixes.

## Risks / Trade-offs

- **Regression in E2E tab/navigation tests when single-tab Web `WorkspaceTabStrip` auto-collapses** → Mitigation: Verify `WorkspaceTabStrip.test.tsx` and Playwright tab E2E specs explicitly distinguish `tabs.length <= 1` vs `> 1` and Tauri vs Web browser mode.
- **Missed `onKeyDown` or raw error string callers** → Mitigation: Enforce repo-wide grep verification across `apps/web/src` and `packages/editor/src` for `onKeyDown` without `isImeReactKeyEvent` and raw `.error.message` rendering.

## Migration Plan

1. Reorganize Settings IA (`registry.ts`, `IntegrationsSettings`, `IntelligenceSettings`, new Capture & Ingest section), add `pending/isError/capability` shells to all 12 admin panels, `matchTypeLabels`, and `SettingsMobileHeader` clear button.
2. Upgrade `resolveUserFacingError` in `@inkade/ui`, humanize all 20+ error surfaces, and refactor `SyncStatusPill` + alignment margins.
3. Audit & guard all `onKeyDown(Enter)` with `isImeReactKeyEvent`, add `closeTab` flush/confirm, browser-safe `Cmd+W`, and single-tab `WorkspaceTabStrip` collapse.
4. Land all domain skeletons, eliminate 5 hover text overlaps + 7 touch black holes, unify `DocumentHoverPreviewCard` SSOT + `BubbleHighlightPanel` + 4 task checkbox sets + `size="sm"` inline controls + layout/icon polish.
5. Refresh `docs/ui-baseline/` captures and `INDEX.md`, run independent fresh-context diff review + remediation wave, then execute full final Phase 4 milestone gates (`check:static`, uncached `lint`, `typecheck`, `test`, `test:coverage`, `test:mutation`, `test:e2e`, `prepare:mobile-editor` + `verify:mobile-editor`, exclusive `bun test apps/server/src/perf-1000-docs.test.ts`, and `verify-inkade`).
