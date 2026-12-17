# Spec Delta

## ADDED Requirements

### Requirement: Domain-Matched Loading Skeletons Across All Workspace Surfaces
Tasks (list/board/agenda), `TaskDetailDrawer`, Agenda `overviewLoading`, `DocumentDetailSkeleton` (honoring `compact` and header slots), `AuthLoadingSkeleton` (route-aware), `PublicSitePage` (two-column), `SpaceHubView` tasks tab, `DailyOutlineView` tasks mode, `ProjectDetailView`, and `GraphCanvas` SHALL render domain-matched skeletons instead of borrowed or unpadded shapes.

#### Scenario: Loading Tasks Agenda, Document Split Detail, Public Site, or Space Tasks
- **WHEN** any workspace view transitions through initial load or Agenda date-range refresh
- **THEN** each surface renders a structured skeleton matching its layout geometry and horizontal padding without mismatched outline dots or edge-to-edge card strips

### Requirement: Zero-Occlusion Hover Actions and Touch-Reachable Node Controls
Row/card hover action bars (`TaskItemRowActions`, `LibraryGridCard`, `LibraryListRowItem`, `InspectorOutboundRelationsSection`, `BacklinksPanel`) SHALL occupy dedicated layout slots so neither desktop hover nor touch visibility obscures titles or metadata, and `OutlineItemNodeView`, `InkadeTaskBlock`, and `CalloutNodeView` SHALL expose touch-accessible node/action triggers without hover.

#### Scenario: Inspecting cards and outline nodes on touch devices or narrow viewports
- **WHEN** a user views Library cards, Task rows, Backlinks, Outline nodes, Task embeds, or Callout blocks on a touch device without pointer hover
- **THEN** action buttons never overlap trailing titles or dates, and Outline node menus, Task jump triggers, and Callout type switchers remain directly reachable by tap
