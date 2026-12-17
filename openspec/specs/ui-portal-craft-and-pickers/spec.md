# ui-portal-craft-and-pickers Specification

## Purpose

TBD - created by archiving change web-fullstack-craft-and-wiring-remediation. Update Purpose after archive.

## Requirements

### Requirement: Unified Skin-Aware Portal & Overlay Boundary Detection
All overlays, popovers, dialogs, drawers, editor floating menus, and calendar popovers MUST render inside a unified `<InkadePortal>` / `useSkinScopeAttributes()` contract propagating `data-skin`, `data-fixed-light`, `data-icon-pack`, `inkade-paper-sepia`, and `data-inkade-ui-overlay="true"`.

#### Scenario: Opening a dropdown inside an inline form does not dismiss the form
- **GIVEN** a form using blur-based outside dismissal
- **WHEN** focus moves into any portaled Select/Menu/Popover
- **THEN** `isInsideInkadeOverlay(relatedTarget)` returns `true` and the form remains open with full skin tokens applied.

### Requirement: Non-Squishing Scrollable Boards & Single-Border Surface Ownership
Scrollable Kanban lanes (`BoardLane`) MUST prevent flex-child compression under overflow, `PaneHeader` tabs MUST anchor their underline indicator flush to the header bottom border, and embedded cards MUST strip redundant outer borders using `--nest-radius` and `surface="embedded"`.

#### Scenario: Board column with 25+ cards scrolls without squishing cards
- **GIVEN** a Tasks or Library board column containing 25 cards
- **WHEN** rendered at standard desktop height
- **THEN** every card preserves its full natural height (`shrink-0`) and the lane body scrolls vertically cleanly.

### Requirement: Single Source of Truth for Tag Input, Entity Pickers & Task Quick-Add
The Web app MUST unify tag entry onto `TagChipsInput` + `TagPill(onRemove)`, unify entity selection onto domain pickers (`SpacePicker`, `ProjectPicker`, `MemberPicker`, `DocumentPicker`) backed by `EntityPickerPopover`, and unify grouped task creation onto prefilled `QuickCapture`.

#### Scenario: Pasting or selecting tags works identically everywhere
- **GIVEN** any tag input (QuickCapture, Document Header, Library, Settings)
- **WHEN** the user pastes `#design, #ux system` or picks an existing tag
- **THEN** tags split cleanly into deduplicated semantic pills with inline `×` buttons inside each pill and portaled suggestions never clipped by dialog overflow.

#### Scenario: Clicking "+ Add task" inside a task list group opens prefilled QuickCapture
- **GIVEN** the user is viewing the Tasks list grouped by Today
- **WHEN** they click "+ 添加待办" under the Today group
- **THEN** the `QuickCapture` dialog opens in task mode prefilled with `scheduledDate = today` and the active space/project filter, without rendering a nested inline `<Card>` form.

### Requirement: Overlay Positioning Defaults and Triggerless Dialog Scope
Nested menu popups SHALL default to `side="inline-end"` with `align="start"`, root menu popups SHALL default to `align="start"` with `sideOffset=6`, overlay adapters SHALL apply `collisionPadding = 12`, preview/autocomplete popups SHALL forward `side` and collision props, tooltips SHALL propagate full `portalProps`, and triggerless controlled dialogs SHALL preserve skin and paper-sepia scope via an explicit anchor or outer scope provider.

#### Scenario: Opening a nested submenu or edge-adjacent preview popup
- **WHEN** a user opens a submenu inside a document or drag-handle menu, or triggers an edge-adjacent preview/autocomplete popup
- **THEN** the submenu opens cleanly beside the parent item without covering sibling items downward, and edge-adjacent popups clamp inside the viewport with 12px collision padding

#### Scenario: Opening a triggerless controlled dialog inside a sepia or custom-skin subtree
- **WHEN** an application shell or confirmation dialog without a dedicated trigger opens while a paper-sepia or custom-skin container is active
- **THEN** the portaled dialog retains the active skin, icon-pack, and paper-sepia tokens rather than reverting to default theme tokens

### Requirement: Tiered Vertical ScrollArea Gutter Stability
Pure vertical workspace scroll containers SHALL enable a stable right scrollbar gutter paired with horizontal axis locking (`lockAxis="x"`) so scrollbars never overlap trailing content or leave an 8px bottom horizontal blank strip, whereas narrow dropdowns, Clipper popups, and nested inner scroll zones SHALL keep `scrollbarGutter="auto"`, and raw `overflow-y-auto` lists SHALL migrate to stabilized scroll surfaces.

#### Scenario: Overflowing vertical workspace pane vs narrow popup scroll container
- **WHEN** a vertical workspace list (`DailyMainCanvas`, `WorkspaceSidebar`, `RightRailManager`, `MasterListPane`, `InboxQueuePane`, `LibraryListMode`, `DocumentInspectorPanel`, `SettingsLayout`, `TrashPage`, `PublicSiteViews`) overflows vertically vs a narrow `Select` or Clipper popup
- **THEN** vertical workspace containers reserve a stable right scrollbar gutter without an 8px bottom blank band, while narrow/nested popups preserve `scrollbarGutter="auto"` without asymmetric squishing

### Requirement: Three-Tier Picker Height Alignment
`DatePicker` triggers SHALL match standard desktop control height tiers across `xs` (`h-7 sm:h-6`), `sm` (`h-8 sm:h-7`), and `default` (`h-9 sm:h-8`) while honoring explicit caller height overrides.

#### Scenario: DatePicker rendered inline alongside sm or xs controls
- **WHEN** a `DatePicker` is rendered at `size="xs"` or `size="sm"` beside a matching `Button`, `Input`, or `OptionalSelect`
- **THEN** its rendered height matches the desktop compact tier (`24px` for `xs`, `28px` for `sm`, `32px` for `default`) without a 4px height mismatch

#### Scenario: Explicit height override on select or picker triggers
- **WHEN** a caller passes an explicit height class (`h-8` or `h-6`) to a `FilterSelect` or picker trigger at `size="sm"`
- **THEN** the explicit height utility remains active without `sm:h-7` override collision
