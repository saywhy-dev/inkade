# Spec Delta

## ADDED Requirements

### Requirement: Safe Slash Task Block Fallback and Full-Width Library Scroll
`/task` insertion without `onQuickCreateTask` SHALL omit broken `role="alert"` cards with dead toggles, `DocumentListView` full-width list SHALL place `<ScrollArea>` outside `resolveWidthContainerClass`, `MarginaliaHighlightCard` SHALL float hover actions top-right without vertical jump or duplicate convert buttons, and `DocumentTasksPopover` SHALL use standard `rounded-md` input geometry with a link-task placeholder.

#### Scenario: Invoking `/task` without quick-create callback or scrolling Library full-width list
- **WHEN** an article editor renders without `onQuickCreateTask` and `/task` runs, or a user views Library full-width list, a hover highlight card, or `DocumentTasksPopover`
- **THEN** `/task` never inserts dead error alerts, Library full-width list anchors scrollbars to the outer viewport, highlight hover actions cause zero layout shift, and `DocumentTasksPopover` renders standard `rounded-md` controls

### Requirement: Accurate Daily Document Context Menu and Library Toolbar Parity
`DailyNodeContextMenu` SHALL restrict task context menu items to `viewMode === "tasks"` without falling back to task actions in `"document"` mode, and `LibraryToolbarHeader` SHALL bind Highlights counts/menus, Board display/density toggles, and Table sorting back to the active surface truthfully.

#### Scenario: Opening context menu in Daily document mode or switching Library Highlights/Board/Table
- **WHEN** a user right-clicks a Daily node in `"document"` mode or switches Library between Highlights, Board, and Table views
- **THEN** `"document"` mode presents document node actions instead of task actions, and Library toolbar counters, display switches, and table sort headers reflect the active view
