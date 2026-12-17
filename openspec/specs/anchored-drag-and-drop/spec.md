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
Kanban boards, space trees, outline editors, and prose block editors SHALL display a unified dot-capped insertion line primitive (2px primary line with 6px end dots, supporting horizontal/vertical orientation and tree depth insets) above or below hovered targets, consolidating all reorderable surfaces and removing dead `.inkade-block-drop-indicator` styles while persisting vertical order across reloads.

#### Scenario: Reordering cards vertically within the same board column
- **WHEN** a user drags card A above card B inside the same column on `/tasks?view=board` or `/library` board view and releases
- **THEN** the unified dot-capped insertion indicator appears above card B during hover via the shared `@inkade/ui` primitive
- **AND** after drop, card A persists immediately before card B across page reloads

#### Scenario: Dropping a card into a specific position in another column
- **WHEN** a user drags a task card from `"Today"` and hovers over the bottom half of a card in `"Tomorrow"`
- **THEN** the unified dot-capped insertion indicator renders below the target card
- **AND** dropping updates both the column attribute (scheduled date/status/priority/project) and the card's relative order key

#### Scenario: Reordering sidebar spaces, outline nodes, and prose blocks
- **WHEN** a user drags a space row, an outline node (`above`/`below`), or a prose editor block
- **THEN** each surface renders the shared dot-capped insertion line honoring tree/indent insets (while child-nesting drop targets retain a distinct primary dashed frame) and no dead `.inkade-block-drop-indicator` rule remains

### Requirement: Scrollable drag surfaces SHALL auto-scroll near viewport edges
When dragging a card near the leading or trailing scroll edge of a horizontally scrollable Kanban board or vertically scrollable column/list, the container SHALL smoothly auto-scroll so off-screen columns and slots are reachable in a single drag gesture.

#### Scenario: Dragging a card toward an off-screen rightmost column
- **WHEN** a user drags a task card near the right edge of a horizontally overflowing board track
- **THEN** the board track smoothly scrolls right while keeping the drag preview anchored to the pointer

### Requirement: Drag handles and secondary drag surfaces SHALL honor consistent physics
Draggable rows with dedicated handles SHALL initiate dragging only from the handle and render explicit top/bottom dot-capped insertion lines, split-pane resize handles (`ResizeHandle` and `ResizableHandle`) SHALL render a 1.5px soft-faded rail with a GPU-translated cursor-following quadratic sheen without a 6-dot pill, and outline nodes SHALL display grab-anchored previews consistent with board cards.

#### Scenario: Interacting with controls inside a draggable schema field row
- **WHEN** a user drags inside an input or toggles a control inside a schema field row
- **THEN** row dragging is not triggered unless initiated from the row's drag handle

#### Scenario: Reordering a custom schema field row above or below an adjacent row
- **WHEN** a user drags a schema field row by its handle over the top or bottom half of an adjacent field row
- **THEN** a crisp dot-capped insertion line renders exclusively before (`top`) or after (`bottom`) that target row rather than highlighting the entire row uniformly, and dropping commits the exact target index

#### Scenario: Hovering or dragging a split-pane resize handle
- **WHEN** a user hovers along a sidebar, master-list, right-rail, or split-pane resize handle
- **THEN** a 1.5px full-rail soft-faded track fades in cleanly with a GPU-translated cursor-following quadratic sheen centered on the pointer (without rendering a boxed 6-dot pill), and lifts gently in luminance while actively resizing
