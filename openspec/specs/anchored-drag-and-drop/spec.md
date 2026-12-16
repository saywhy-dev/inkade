# anchored-drag-and-drop Specification

## Purpose

Defines physically anchored drag-and-drop preview behavior, precise insertion indicators, within-column board reordering, and edge auto-scrolling across Kanban boards, schema editors, outlines, and calendar scheduling surfaces.

## Requirements

### Requirement: Drag previews SHALL stay anchored to the exact pointer grab point
When a user begins dragging a card or draggable row from any coordinate inside the element (such as its center or right side), the drag preview SHALL remain anchored at that exact grab offset relative to the pointer without snapping the cursor to the top-left corner or pushing the preview outside the cursor.

#### Scenario: Dragging a Kanban task card from its center
- **WHEN** a user presses and drags from the geometric center of a task card on `/tasks?view=board` or `/library` board view
- **THEN** the floating drag preview remains centered directly beneath the cursor at the initial grab point throughout the drag

#### Scenario: Drag preview preserves original card geometry
- **WHEN** a card wider than 300px or taller than 148px is dragged
- **THEN** the drag preview renders at the source card's exact rendered width without forced narrow clamping, unexpected text re-wrapping, or clipped truncation
- **AND** the preview conveys lift through crisp elevation shadow without rotation drift that offsets the pointer

### Requirement: Boards SHALL show precise insertion lines and support within-column reordering
Kanban boards (Tasks Board and Library Board) SHALL provide card-level drop targets that render a crisp horizontal insertion indicator above or below the hovered target card, render a same-height placeholder at the source position, and persist vertical order changes when dropping a card within the same column or at a specific position in another column.

#### Scenario: Reordering cards vertically within the same board column
- **WHEN** a user drags card A above card B inside the same column on `/tasks?view=board` and releases
- **THEN** a horizontal insertion indicator appears above card B during hover
- **AND** after drop, card A persists immediately before card B across page reloads

#### Scenario: Dropping a card into a specific position in another column
- **WHEN** a user drags a task card from `"Today"` and hovers over the bottom half of a card in `"Tomorrow"`
- **THEN** an insertion indicator renders below the target card
- **AND** dropping updates both the column attribute (scheduled date/status/priority/project) and the card's relative order key

### Requirement: Scrollable drag surfaces SHALL auto-scroll near viewport edges
When dragging a card near the leading or trailing scroll edge of a horizontally scrollable Kanban board or vertically scrollable column/list, the container SHALL smoothly auto-scroll so off-screen columns and slots are reachable in a single drag gesture.

#### Scenario: Dragging a card toward an off-screen rightmost column
- **WHEN** a user drags a task card near the right edge of a horizontally overflowing board track
- **THEN** the board track smoothly scrolls right while keeping the drag preview anchored to the pointer

### Requirement: Drag handles and secondary drag surfaces SHALL honor consistent physics
Draggable list rows that display a dedicated drag handle (such as custom schema field rows) SHALL initiate dragging only from the handle rather than hijacking text/control interactions across the whole row, and outline nodes SHALL display a clean grab-anchored drag preview consistent with board cards.

#### Scenario: Interacting with controls inside a draggable schema field row
- **WHEN** a user drags inside an input or toggles a control inside a schema field row
- **THEN** row dragging is not triggered unless initiated from the row's drag handle
