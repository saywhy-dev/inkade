# Spec Delta

## ADDED Requirements

### Requirement: Hover Preview Card SSOT and Dual-Engine Checkbox/Selection Parity
`DocumentHoverPreviewCard` / `DocumentHoverPreviewPopup` SHALL serve as the single source of truth across all 5 link preview callers (implementing `compact`, unifying Read/Edit status and side-peek controls, and balancing bottom padding), Reader and Editor selection notes SHALL share `BubbleHighlightPanel` (removing dead `BubbleMenuDrawers` `"note"` code), and all 4 document task checkbox styles and read-mode rules SHALL align.

#### Scenario: Hovering wikilinks or taking selection notes in Reader vs Editor
- **WHEN** a user hovers a wikilink, unlinked mention, or outline link, or opens selection notes in Read vs Edit mode
- **THEN** every link preview renders uniform dimensions, balanced bottom spacing, and consistent side-peek/status metadata, and Read/Edit selection notes share the full multiline `BubbleHighlightPanel` experience

### Requirement: Site-Wide Sm Form Tier and Popover/Outline Geometry Polish
Inline control rows across drawers, members, trash, schema, digital garden, quick-capture, and public-site views SHALL align at `size="sm"` (`28px`), collapsible drawer sections SHALL use `GridDisclosure`, and typography/popover/scrubber/outline/milestone/graph/icon polish issues SHALL resolve alongside refreshed `docs/ui-baseline/` captures.

#### Scenario: Reviewing inline settings/drawer rows, Outline flow gutter, and Milestones headers
- **WHEN** a user inspects member, trash, garden, or drawer control rows, narrow Outline flow mode, `OutlineTickScrubber`, or `ProjectMilestonesSection`
- **THEN** inline controls align at 28px height, Outline flow mode keeps left gutter space without handle clipping, Milestone progress stays left-aligned beside title, and `GraphNodeDrawer` scopes loading spinners per `pendingTargetId`
