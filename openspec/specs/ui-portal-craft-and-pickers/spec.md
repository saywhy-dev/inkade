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
