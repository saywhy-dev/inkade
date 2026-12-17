# Spec Delta

## MODIFIED Requirements

### Requirement: Calendar events SHALL use clean tinted pills without decorative left border stripes
Calendar events, untimed all-day chips, and drag/select mirrors SHALL NOT render thick left border stripes or black-on-black contrast fallbacks, using `var(--primary-foreground)` contrast tokens, soft semantic tints (boosted in dark mode), clean hover transitions on untimed chips, `>= 10px` legible micro-typography, and no checkboxes on drag/select mirrors.

#### Scenario: Rendering scheduled tasks and external events in light and dark themes
- **WHEN** a user views, drag-selects, or drags a backlog item onto `/tasks?view=agenda` across any Inkade skin in light or dark mode
- **THEN** task blocks, untimed chips, and drag/select mirrors render legible surface tints and contrast tokens (zero black-on-black fallback and zero Checkbox inside mirror previews), with untimed chips showing distinct hover contrast

#### Scenario: Time-axis labels render cleanly without top-edge clipping
- **WHEN** the Agenda view initializes scrolled to working hours (such as 08:00)
- **THEN** hour labels along the time axis are fully visible without vertical clipping or line collision against the scroll viewport top edge

### Requirement: Users SHALL move, resize, unschedule, and undo timeblocks bidirectionally
Users SHALL move, top/bottom-resize (`eventResizableFromStart` with visible resize grip and `ns-resize` cursor without `overflow: hidden` clipping), drag-select multi-day month spans forwarding `scheduledEndDate`, inspect cross-page projected items (`task === null`), and unschedule/undo timeblocks bidirectionally.

#### Scenario: Dragging a scheduled task back to the unscheduled rail and undoing
- **WHEN** a user drags a scheduled 10:00 task block onto the left unscheduled backlog rail and drops it
- **THEN** the task is removed from the time grid, appears in the unscheduled rail, and displays a Toast with an Undo button
- **AND** clicking Undo (or pressing `Cmd/Ctrl+Z`) restores the task to 10:00 on its previous date

#### Scenario: Resizing a timed block or clicking a cross-page projected summary block
- **WHEN** a user drags the top or bottom grip of a timed block or clicks a cross-page `task === null` summary block on Agenda
- **THEN** top/bottom resize adjusts the scheduled duration cleanly with `ns-resize` feedback, and clicking the cross-page summary opens the task detail surface

### Requirement: Calendar Layers SHALL control task color mode and external calendar appearance
A dedicated top-right toolbar Calendar Layers popover SHALL hold task color-coding mode, color swatches inside the popover, external ICS subscriptions, sync timestamps, and manual refresh without crowding the left planning sidebar.

#### Scenario: Customizing external calendar visibility and color
- **WHEN** a user opens Calendar Layers from the Agenda toolbar popover, changes an ICS subscription's color, and toggles another subscription off
- **THEN** the color persists via the calendar subscription API and updates all rendered events immediately while events from the disabled calendar disappear from the grid

## ADDED Requirements

### Requirement: Agenda Quick Editor, Mini Month Contrast, and Toolbar Count Parity
`AgendaTaskQuickEditor` SHALL use `SegmentedControl` with priority color dots and layered actions, `AgendaMiniMonth` SHALL darken weekday hover and highlight Today with a primary ring, and `AgendaToolbar` SHALL match count and planned-duration scope.

#### Scenario: Hovering Mini Month today/week cells and editing in Agenda quick popover
- **WHEN** a user hovers Today or a current-week day in `AgendaMiniMonth` or adjusts duration/priority in `AgendaTaskQuickEditor`
- **THEN** current-week hover darkens clearly (`hover:bg-primary/18`) instead of washing out, Today shows a subtle ring, quick-editor selections use `SegmentedControl` + color dots, and `AgendaToolbar` counts match the visible range
