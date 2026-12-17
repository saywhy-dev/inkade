# enterprise-agenda-calendar Specification

## Purpose

Defines an enterprise-grade, keyboard-first time-blocking calendar and scheduling experience across Web, backend APIs, and Mobile, replacing the minimal Day/Week calendar shell with multi-view planning, clean zero-left-stripe visual hierarchy, bidirectional scheduling, focus integration, external calendar sync, and undo safety.

## Requirements

### Requirement: Calendar events SHALL use clean tinted pills without decorative left border stripes
Calendar events, untimed all-day chips, and drag/select mirrors SHALL NOT render thick left border stripes or black-on-black contrast fallbacks, using `var(--primary-foreground)` contrast tokens, soft semantic tints (boosted in dark mode), clean hover transitions on untimed chips, `>= 10px` legible micro-typography, and no checkboxes on drag/select mirrors.

#### Scenario: Rendering scheduled tasks and external events in light and dark themes
- **WHEN** a user views, drag-selects, or drags a backlog item onto `/tasks?view=agenda` across any Inkade skin in light or dark mode
- **THEN** task blocks, untimed chips, and drag/select mirrors render legible surface tints and contrast tokens (zero black-on-black fallback and zero Checkbox inside mirror previews), with untimed chips showing distinct hover contrast

#### Scenario: Time-axis labels render cleanly without top-edge clipping
- **WHEN** the Agenda view initializes scrolled to working hours (such as 08:00)
- **THEN** hour labels along the time axis are fully visible without vertical clipping or line collision against the scroll viewport top edge

### Requirement: Enterprise Agenda SHALL provide six calendar views with keyboard-first navigation
The Web Agenda view SHALL support **Day**, **3-Day**, **Work Week (5-Day)**, **Week**, **Month**, and **Schedule List** views, persisted in user agenda preferences, with keyboard shortcuts (`D`, `3`, `5`, `W`, `M`, `A`, `T`, `←`/`→`, `C`, `Cmd/Ctrl+Z`) active when focus is outside text inputs.

#### Scenario: Switching views and stepping ranges by keyboard
- **WHEN** a user presses `3` on `/tasks?view=agenda` outside a text field
- **THEN** the calendar switches immediately to 3-Day view and persists the view preference
- **AND** pressing `→` advances the range by 3 days while `T` returns to today

### Requirement: Users SHALL create timeblocks directly on the calendar grid
Users SHALL be able to click or drag-select an empty time range on the calendar grid to open an anchored popover task composer pre-filled with the selected date, start time, and 15-minute snapped duration.

#### Scenario: Drag-selecting an empty time slot to create a timeblocked task
- **WHEN** a user drags from 14:00 to 15:30 on Tuesday in Week or 3-Day view and releases
- **THEN** an anchored task composer popover opens displaying `14:00 – 15:30 · 1h 30m`
- **AND** submitting creates a task scheduled at that exact slot and renders it immediately on the grid

### Requirement: Users SHALL move, resize, unschedule, and undo timeblocks bidirectionally
Users SHALL move, top/bottom-resize (`eventResizableFromStart` with visible resize grip and `ns-resize` cursor without `overflow: hidden` clipping), drag-select multi-day month spans forwarding `scheduledEndDate`, inspect cross-page projected items (`task === null`), and unschedule/undo timeblocks bidirectionally.

#### Scenario: Dragging a scheduled task back to the unscheduled rail and undoing
- **WHEN** a user drags a scheduled 10:00 task block onto the left unscheduled backlog rail and drops it
- **THEN** the task is removed from the time grid, appears in the unscheduled rail, and displays a Toast with an Undo button
- **AND** clicking Undo (or pressing `Cmd/Ctrl+Z`) restores the task to 10:00 on its previous date

#### Scenario: Resizing a timed block or clicking a cross-page projected summary block
- **WHEN** a user drags the top or bottom grip of a timed block or clicks a cross-page `task === null` summary block on Agenda
- **THEN** top/bottom resize adjusts the scheduled duration cleanly with `ns-resize` feedback, and clicking the cross-page summary opens the task detail surface

### Requirement: Clicking a calendar event SHALL open a lightweight anchored quick-edit popover
Clicking a scheduled task block SHALL open a compact anchored popover supporting inline completion, quick title/time/duration/priority edits, launching a Focus/Pomodoro session bound to that task, unscheduling, duplicating, and escalating to the full detail drawer. Clicking an external event SHALL open a compact anchored read-only details popover.

#### Scenario: Starting a Pomodoro focus session from a calendar timeblock
- **WHEN** a user clicks a scheduled task block on the Agenda grid and clicks "Start Focus" inside the anchored popover
- **THEN** a focus timer session starts bound to that task without leaving the Agenda view

### Requirement: Enterprise Planning Sidebar SHALL unify Mini Month, filterable backlog, and capacity
The collapsible left planning sidebar SHALL combine a Mini Month calendar with busy-day indicators, a backlog list filterable by Space/Project/Priority/Overdue with an inline task composer, and a daily planned-hours capacity indicator against configured working hours.

#### Scenario: Filtering unscheduled backlog and monitoring daily capacity
- **WHEN** a user filters the Agenda backlog by a specific Project and drags a 60-minute task onto Today
- **THEN** only matching unscheduled tasks appear in the rail and the daily planned-hours capacity bar updates immediately

### Requirement: Calendar Layers SHALL control task color mode and external calendar appearance
A dedicated top-right toolbar Calendar Layers popover SHALL hold task color-coding mode, color swatches inside the popover, external ICS subscriptions, sync timestamps, and manual refresh without crowding the left planning sidebar.

#### Scenario: Customizing external calendar visibility and color
- **WHEN** a user opens Calendar Layers from the Agenda toolbar popover, changes an ICS subscription's color, and toggles another subscription off
- **THEN** the color persists via the calendar subscription API and updates all rendered events immediately while events from the disabled calendar disappear from the grid

### Requirement: Agenda time ergonomics SHALL support working hours, timezones, and overflow control
The calendar SHALL visually dim non-working hours based on user preferences, display a semantic red current-time line with a floating axis clock label, support an optional secondary timezone column, and collapse overflowing all-day items via `+N more` popovers.

#### Scenario: Working hours and all-day overflow
- **WHEN** a day has more than three all-day or untimed items and working hours are configured as 09:00–18:00
- **THEN** the all-day tray collapses overflow items behind a `+N more` popover trigger
- **AND** hours outside 09:00–18:00 render subtly dimmed relative to working hours

### Requirement: Agenda SHALL support multi-day spans, accurate timezones, recurring previews, and scoped external visibility
The system SHALL support optional multi-day `scheduledEndDate` spans, project events accurately using task and user timezone preferences, render upcoming virtual preview instances for recurring tasks within the visible calendar range, and include enabled workspace external calendars in schedule overview responses for scoped principals.

#### Scenario: Viewing a recurring task across a month or week range
- **WHEN** a task has a weekly recurrence rule and the user views the current Month or next Week
- **THEN** the active task renders as an interactive block on its scheduled date and upcoming occurrences within the visible range render as visually distinct dashed preview blocks

#### Scenario: Scoped principals retain external calendar visibility
- **WHEN** an authenticated workspace user or token with a non-wildcard space scope loads the schedule overview
- **THEN** authorized tasks within scope AND enabled workspace calendar subscription events are returned without silently dropping external calendars

### Requirement: External calendar sync SHALL support background refresh and outbound ICS export
The server SHALL periodically refresh enabled ICS subscriptions in the background (honoring ETag/If-Modified-Since caching and SSRF guards) and SHALL expose an authenticated, scope-enforced outbound ICS feed endpoint so external calendar apps can subscribe to scheduled Inkade tasks.

#### Scenario: Subscribing to Inkade tasks from an external calendar client
- **WHEN** an authorized client requests the outbound ICS feed endpoint
- **THEN** the server returns a valid `text/calendar` payload containing VEVENT entries for authorized scheduled tasks (including RRULE where present) and never leaks tasks outside the principal's scope

### Requirement: Mobile SHALL provide a native touch-first Agenda view
The Mobile application SHALL provide a dedicated native Day and 3-Day timeline Agenda view with horizontal swipe date navigation, tap-to-schedule/quick-edit actions, and an unscheduled tasks sheet, rather than rendering a compressed desktop calendar grid.

#### Scenario: Reviewing and adjusting daily schedule on Mobile
- **WHEN** a mobile user switches to the Agenda tab in Tasks
- **THEN** a native scrollable hourly timeline displays today's scheduled tasks and external events with touch-friendly completion, quick-reschedule, and swipe navigation between days

### Requirement: Agenda Quick Editor, Mini Month Contrast, and Toolbar Count Parity
`AgendaTaskQuickEditor` SHALL use `SegmentedControl` with priority color dots and layered actions, `AgendaMiniMonth` SHALL darken weekday hover and highlight Today with a primary ring, and `AgendaToolbar` SHALL match count and planned-duration scope.

#### Scenario: Hovering Mini Month today/week cells and editing in Agenda quick popover
- **WHEN** a user hovers Today or a current-week day in `AgendaMiniMonth` or adjusts duration/priority in `AgendaTaskQuickEditor`
- **THEN** current-week hover darkens clearly (`hover:bg-primary/18`) instead of washing out, Today shows a subtle ring, quick-editor selections use `SegmentedControl` + color dots, and `AgendaToolbar` counts match the visible range
