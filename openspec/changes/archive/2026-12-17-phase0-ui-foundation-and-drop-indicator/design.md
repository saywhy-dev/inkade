# Design

## Context

See `proposal.md` for motivation and wave boundaries. Phase 0 resolves cross-module UI/UX substrate defects inside `@inkade/ui` and shared drag surfaces without touching agent state machines, route removals, or domain data flows. Before coding begins, two pre-existing verified worktree fixes (SW waiting activation in error boundaries and token-mode 403 suppression) must be committed cleanly without touching unrelated `openspec/` deletions.

## Goals / Non-Goals

**Goals:**
- Unify overlay positioning (`MenuSubPopup` `side="inline-end"`, `MenuPopup` `align="start" sideOffset={6}`, `DEFAULT_COLLISION_PADDING = 12` in `packages/ui/src/lib/overlay-scope.tsx`, `PreviewCardPopup`/`AutocompletePopup` prop forwarding, `TooltipContent` `portalProps`, and triggerless dialog anchor/paper scope).
- Preserve `@ctrl-ui/react` and 10-skin compatibility (`data-variant="surface"`, `--cui-button-icon`, `controls-hygiene.test.ts`, `optional-select.test.tsx`) while fixing `Button` `outline` vs `secondary`, `ScrollArea` `lockAxis="x"` + `scrollbarGutter`, `Solar` non-inline `1em` scaling, `Spinner` centering, `DatePicker` three-tier sizing, `Empty` density/surface orthogonality, `TagPill` ternary hover, and form surface spacing.
- Deliver the shared dot-capped drop indicator (`.inkade-drop-indicator` + `<DropIndicator />`) across all 8 workspace/editor reorder callsites, and upgrade split-pane `ResizeHandle` / `ResizableHandle` to a 1.5px full-rail soft-fade + 200% GPU-translated quadratic cursor-following sheen (removing the boxed 6-dot pill).

**Non-Goals:**
- No changes to backend DB/Service/Sync protocols (Phase 1), `/threads` removal or Inbox/Diff IA changes (Phase 2), FullCalendar event/SDK optimism changes (Phase 3), Settings reorganization or global error humanization (Phase 4), or Phase 5 deferred capabilities (`G1`/`G2`/`G3`).

## Decisions

1. **Preserve `data-variant="surface"` on `Button` and differentiate via `data-inkade-variant` (B2):**
   - *Verified live source*: `packages/ui/src/control-ui/adapters/inkade-button.tsx:39-50` maps both `outline` and `secondary` to `{ variant: "surface", tone: "neutral" }`, and `packages/ui/src/primitives/controls-hygiene.test.ts:42-49` explicitly asserts `expect(outlineHtml).toContain('data-variant="surface"')` alongside 10-skin CSS selectors targeting `[data-control-ui="button"][data-variant="surface"]`.
   - *Decision*: Keep `VARIANT_MAP` unchanged (`variant: "surface", tone: "neutral"`), emit `data-inkade-variant={variant ?? "default"}` on `<CuButton>`, and define CSS visual differentiation for `[data-inkade-variant="outline"]` (transparent surface + visible `border-border`) vs `[data-inkade-variant="secondary"]` (solid secondary fill + soft rim) across all 10 skins (explicitly checking `linear` and `aria-pressed` contrast). Scope `SVG_CLASSES` `-mx-0.5` to direct child SVGs (`[&>svg]:-mx-0.5`).
   - *Alternative rejected*: Splitting `VARIANT_MAP` into another Control UI variant breaks `controls-hygiene.test.ts` and skin surface tokens.

2. **Tiered `ScrollArea` `scrollbarGutter="stable"` gated on `lockAxis="x"` (B2):**
   - *Verified live source*: `packages/ui/src/control-ui/adapters/inkade-scroll-area.tsx:42-78` forwards `scrollbarGutter` to `@ctrl-ui/react`'s `ScrollArea`. Without `lockAxis="x"`, `@ctrl-ui/react` reserves both axes and produces an 8px bottom horizontal blank dead zone.
   - *Decision*: Default `scrollbarGutter="stable"` only when `lockAxis="x"` (or explicitly opted in), sweep pure vertical containers (`DailyMainCanvas`, `WorkspaceLayout`, `WorkspaceSidebar`, `RightRailManager`, `MasterListPane`, `InboxQueuePane`, `LibraryListMode`, `DocumentInspectorPanel`, `SelectPopoverList`, `TasksSavedViewsControl`, `SettingsLayout`, `TrashPage`, `PublicSiteViews`) to pass `lockAxis="x"` + `scrollbarGutter="stable"`, explicitly pin `scrollbarGutter="auto"` on `inkade-select.tsx` narrow popovers, `apps/clipper/src/ui/popup.tsx`, and nested inner scroll containers, and replace/harden raw `overflow-y-auto` (`inkade-calendar.tsx` `TimePicker`, `BoardLane`, `TagChipsInput`, `AgendaBacklogSection`).
   - *Alternative rejected*: Unconditional `scrollbarGutter="stable"` inside `ScrollArea` causes 8px bottom dead bands and squishes narrow Clipper/Select popups.

3. **HTML-attribute `1em` scaling for Solar icons without inline `style.width/height` (B2):**
   - *Verified live source*: `packages/ui/src/icons/SolarCustomIcons.tsx:34-60` sets `mergedStyle.fontSize = "var(--solar-size, 24px)"` when `size === undefined`, while `packages/ui/src/icons/adapters.ts:31-50` omits `"1em"` fallback for `adaptSolarIcon` (whereas `adaptLucideIcon` and `adaptPhosphorIcon` pass `size ?? "1em"`).
   - *Decision*: Remove `mergedStyle.fontSize = "var(--solar-size, 24px)"` in `SolarCustomIcons.tsx` while keeping `width="1em" height="1em"` HTML attributes when `size === undefined`, and verify `@solar-icons/react` native wrappers emit HTML attributes (never inline `style={{ width, height }}` which out-specifies Tailwind `size-*`). Harmonize button icon ladders across `control-ui-base.css`, `inkade-skin.css`, and `linear-controls.css` while preserving `linear`/`windows-98`/`xp` `--cui-button-icon` proportions.
   - *Exemplar*: Follow `adaptLucideIcon` (`packages/ui/src/icons/adapters.ts:55-75`) without introducing inline `style` dimensions.

4. **Three-tier `DatePicker` height parity & `Spinner` centering (M2):**
   - *Verified live source*: `packages/ui/src/control-ui/adapters/inkade-calendar.tsx:70-74` hardcodes `xs: "h-7 ..."`, `sm: "h-8 ..."`, `default: "h-9 ..."` with no `sm:` desktop compression, lagging 4px behind `Button`/`Input`/`OptionalSelect`. `TaskDualTrackSection.tsx:136` manually compensates with `h-7`. `packages/ui/src/composites/optional-select.test.tsx:108-147` asserts explicit `h-6`/`h-8` overrides without `sm:h-7` clashes.
   - *Decision*: Update `TRIGGER_SIZE_CLASSES` in `inkade-calendar.tsx:70-74` to `xs: "h-7 sm:h-6 ..."`, `sm: "h-8 sm:h-7 ..."`, `default: "h-9 sm:h-8 ..."`, clean up `TaskDualTrackSection.tsx:136`, and update `Spinner` (`inkade-spinner.tsx:14-19`) with `inline-flex items-center justify-center shrink-0 [&>[data-slot=indicator]]:size-full` plus callers (`SyncStatusPill.tsx:47`, `UniversalDropzoneProvider.tsx:63-70`, `composer-attachment-tray.tsx:107`, `AppShell.tsx:121`).

5. **Overlay, Surface, Dot-Capped DropIndicator & Cursor-Following Faded-Sheen Resize Handles:**
   - *Verified live source*: `packages/ui/src/lib/overlay-scope.tsx:191-250`, `packages/ui/src/control-ui/adapters/inkade-menu.tsx:137-222`, `inkade-tooltip.tsx:120-140`, `inkade-empty.tsx:30-41`, `packages/ui/src/primitives/tag-pill.tsx:140-154`, `packages/ui/src/primitives/resize-handle.tsx`, `packages/ui/src/control-ui/control-ui.css`, `inkade-dialog.tsx:56-69,123-128`, `apps/web/src/features/shared/board-drop-indicator.tsx`, `apps/web/src/features/shell/schema/SchemaFieldRow.tsx:42-46`, `packages/ui/src/theme/prose.css:667-672`.
   - *Decision*: Export `DEFAULT_COLLISION_PADDING = 12` from `overlay-scope.tsx` across all 5 popup adapters, fix `MenuSubPopup` (`side="inline-end"`, `align="start"`) and `MenuPopup` (`align="start"`, `sideOffset={6}`), make `Empty` `density`/`surface` classes strictly orthogonal, fix `TagPill` ternary active+hover darkening, define dot-capped `.inkade-drop-indicator` (`●━━━●`) in `tokens-base.css` + `<DropIndicator />` in `@inkade/ui`, delete `board-drop-indicator.tsx` and orphan `.inkade-block-drop-indicator`, wire Pragmatic `closestEdge` (`top`/`bottom`) in `SchemaFieldRow.tsx`, and replace the boxed 6-dot grip pill on `ResizeHandle` and `ResizableHandle` with a shared 1.5px full-height soft-faded rail (`.inkade-resize-rail`) housing a 200%-span GPU-translated quadratic-eased sheen (`.inkade-resize-sheen`, driven by `--inkade-resize-offset`) with micro hover-delay anti-flicker, restrained hover luminance, gentle active-drag lift, and centered keyboard focus state.

## Risks / Trade-offs

- **Skin CSS cascade regression across 10 skins** → Mitigation: Verify rendered markup and `data-variant="surface"` + `data-inkade-variant` rules against `controls-hygiene.test.ts` and `check:css-tokens` plus visual checks on `linear`, `windows-98`, `xp`, and dark/light modes.
- **Unintended bottom whitespace or clipped dropdowns from `ScrollArea` changes** → Mitigation: Strictly pair `scrollbarGutter="stable"` with `lockAxis="x"` and explicitly set `scrollbarGutter="auto"` on `Select`, `apps/clipper/src/ui/popup.tsx`, and nested scroll containers.
- **Clipper bundle budget bloat** → Mitigation: Keep `@inkade/ui` exports tree-shakeable and verify Clipper loader/page-ui bundle sizes post-change.

## Migration Plan

1. Commit pre-existing SW activation + token 403 silence fixes to local `main` (without touching `openspec/changes/mobile-v2-3-full-redesign/*`).
2. Land `@inkade/ui` overlay/button/empty/tag-pill/scroll-area/spinner/solar/datepicker primitives (`packages/ui`).
3. Sweep workspace and Clipper scroll areas, spinner callsites, and triggerless dialog scope anchors.
4. Land dot-capped `.inkade-drop-indicator` + `<DropIndicator />` across all 8 reorder callsites (deleting `board-drop-indicator.tsx` and orphan `.inkade-block-drop-indicator`), and upgrade `ResizeHandle` + `ResizableHandle` to the 1.5px soft-faded rail + GPU-translated cursor-following sheen without the boxed 6-dot pill.
5. Run independent fresh-context diff review + remediation wave, then execute Phase 0 milestone gates (`check:static`, `controls-hygiene.test.ts`, `optional-select.test.tsx`, `inkade-calendar.test.tsx`, `lint`, `typecheck`, `prepare:mobile-editor` + `verify:mobile-editor`, Clipper bundle check).
