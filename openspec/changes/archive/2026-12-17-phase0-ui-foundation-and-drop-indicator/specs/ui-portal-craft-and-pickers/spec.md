# Spec Delta

## ADDED Requirements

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
