# pane-seam-geometry Specification

## Purpose

Defines observable geometric alignment invariants for sibling split-pane headers, single-row toolbar overflow behavior, and vertical section divider rhythm across all desktop and responsive workspace views.

## Requirements

### Requirement: Sibling split-pane subheaders SHALL share an aligned horizontal baseline
In every multi-pane view displaying a top subheader bar across adjacent horizontal panes (including Inbox, Tasks Agenda, Library Split, Threads, Space Hub, Project Detail, and Document Inspector/Split views), adjacent subheader bottom dividers SHALL align horizontally within 0.5px at both 1280px and 1440px desktop viewports and SHALL render with the same divider visual weight and color token.

#### Scenario: Inbox split-pane alignment across desktop widths
- **WHEN** a user opens `/inbox` with a queue item selected at 1280x800 or 1440x900
- **THEN** the left queue header bar bottom divider and the right detail action bar bottom divider align within 0.5px vertically
- **AND** the right detail action bar remains a single 40px row without wrapping onto a second line

#### Scenario: Tasks Agenda split-pane alignment
- **WHEN** a user opens `/tasks?view=agenda` at 1280x800 or 1440x900
- **THEN** the left planning sidebar header bottom divider and the right calendar toolbar bottom divider align within 0.5px vertically and use the same hairline divider style

#### Scenario: Document and right-rail header consistency
- **WHEN** a user opens a document with the Inspector or split view visible
- **THEN** top-level shell headers share a consistent 44px baseline and pane subheaders share a consistent 40px baseline without mismatched 40px vs 44px seams

### Requirement: Pane subheaders SHALL NOT increase height via line wrapping
Every pane subheader bar SHALL remain fixed to single-row height across supported desktop widths. When trailing actions exceed available horizontal width, lower-priority actions SHALL collapse into an explicit overflow menu (`⋯`) rather than wrapping onto additional rows.

#### Scenario: Narrow desktop viewport overflow in Inbox detail actions
- **WHEN** the viewport narrows from 1440px to 1280px while viewing an Inbox clip or digest item
- **THEN** primary triage actions remain visible in a single 40px row
- **AND** secondary actions collapse into an accessible overflow menu without increasing header height

### Requirement: Stacked canvas sections SHALL avoid double-hairline crushes
When a page renders an auxiliary summary block above a primary writing or editing surface (such as Today Focus above the Daily outline canvas), the system SHALL NOT render two adjacent full-width horizontal divider bars separated by an empty toolbar strip.

#### Scenario: Daily Today Focus above outline editor
- **WHEN** a user opens `/daily` on a date with one or more Today Focus tasks
- **THEN** Today Focus terminates cleanly with generous vertical breathing room before the writing area
- **AND** outline utility actions (undo, redo, expand/collapse, add node) appear in a calm, borderless section header rather than a second full-width bordered strip directly beneath the Today Focus divider

### Requirement: Geometric alignment invariants SHALL be enforced automatically
Automated layout verification SHALL measure bounding rectangles of sibling pane headers and detect colliding horizontal dividers across multi-pane routes so alignment regressions fail verification before shipping.

#### Scenario: Regression check detects misaligned sibling subheaders
- **WHEN** automated layout gates run at 1280x800 and 1440x900 on multi-pane routes
- **THEN** any sibling pane header pair with vertical bottom delta greater than 0.5px or wrapped multi-line height fails the gate
