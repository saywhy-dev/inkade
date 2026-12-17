# unified-task-composer Specification

## Purpose

Establishes a single, consistent task creation experience and shared quick-syntax parsing contract across every task entry surface on Web and Mobile so users rely on one mental model regardless of where they capture a task.

## Requirements

### Requirement: Quick-syntax parsing SHALL produce identical structured task fields everywhere
Every task creation surface across Web, Mobile, and Server APIs SHALL parse supported quick-syntax tokens (priority, tags, scheduled dates and natural-language dates, clock times, durations, deadlines, and recurrence) into structured task fields and strip consumed syntax tokens from the saved title.

#### Scenario: Creating a task with priority and tag from Daily Tasks
- **WHEN** a user types `"评审产品方案 !p1 #规划 45m"` in `/daily?view=tasks` and submits
- **THEN** the created task has title `"评审产品方案"`, priority `p1`, tag `"规划"`, duration `45` minutes, and scheduled date equal to the active Daily date
- **AND** raw tokens `!p1`, `#规划`, and `45m` do not remain in the saved title

#### Scenario: Creating a task via Global Quick Capture or Command Palette
- **WHEN** a user creates a task through Global Quick Capture or `⌘K` with `"提交周报 明天 15:00 !p2"`
- **THEN** the system parses the date, start time, and priority into structured task fields identically to the Tasks workspace

#### Scenario: API-level quick-syntax consistency
- **WHEN** any client submits a task creation request with quick-syntax parsing enabled
- **THEN** the server applies the same structured field extraction and title cleanup rather than extracting tags alone

### Requirement: Task composers SHALL display live dismissible token feedback
Every interactive task composer on Web and Mobile SHALL preview recognized quick-syntax attributes in real time as structured chips before submission, and users SHALL be able to click a parsed chip to keep that phrase as literal title text if the parser matched unintentionally.

#### Scenario: Dismissing an unintended natural-language parse
- **WHEN** a user types `"阅读 1984 明天开会讨论"` and the parser highlights `明天` as a scheduled date chip
- **THEN** clicking dismiss on the `明天` chip removes the scheduled-date override and preserves `"明天"` inside the literal task title

### Requirement: Task creation surfaces SHALL converge onto three shared form factors
All direct task creation entry points SHALL share one composer grammar across three form factors: Inline (Tasks lists, Daily Tasks, Board columns, Project tasks, Agenda rail), Global Modal (Quick Capture and Command Palette with notes and attachments), and Anchored Popover (Agenda grid slots and Document task popovers).

#### Scenario: Contextual inheritance without conflicting duplicate bars
- **WHEN** a user opens an inline task composer inside a specific Daily date, Project, Board column, or Agenda time slot
- **THEN** the composer displays the inherited context (date, project, column attribute, or time range) as visible, editable pills

#### Scenario: One-click derivations remain frictionless
- **WHEN** a user promotes a Markdown checklist item or converts a Library highlight into a task
- **THEN** the task is created in one action with source linkage preserved via the shared task-creation intent pipeline rather than forcing an intermediate form

### Requirement: Task composer controls SHALL maintain matched geometry and unified keyboard behavior
Within every task composer row, text inputs, pickers, and submit/cancel buttons SHALL share a single vertical height tier, and keyboard handling SHALL consistently support `Enter` submission with CJK IME composition safety, `Shift+Enter` notes toggle, and `Esc` cancellation.

#### Scenario: CJK IME composition safety
- **WHEN** a user presses `Enter` to confirm Chinese/Japanese/Korean IME candidate text inside any task composer
- **THEN** the composer does not prematurely submit the task until composition completes and `Enter` is pressed again

#### Scenario: Matched control heights across inline and board composers
- **WHEN** a user renders any inline or board task composer
- **THEN** the title input, inline selectors, and action buttons align on the same vertical control height tier without mixed `sm` and `xs` mismatches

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
