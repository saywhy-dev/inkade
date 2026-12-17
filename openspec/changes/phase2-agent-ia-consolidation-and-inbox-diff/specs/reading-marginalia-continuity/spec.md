# Spec Delta

## ADDED Requirements

### Requirement: Unified Agent Mention Primitive with Honest Idle Placeholders
Annotations, task comments, document discussions, and selection notes SHALL unify `@agent` autocomplete and wake dispatch through the shared `agent-mention` core primitive, clearing stale `mentionBindingId` selections automatically when a session becomes inactive and displaying neutral Agent-free placeholders whenever no active session or online Bridge exists.

#### Scenario: Task comment or document discussion when no active session or online Bridge exists
- **WHEN** a user opens Task Comments, Document Discussion (`InspectorAnnotationsTab`), `MarginaliaReplyComposer`, or `SuggestionHunkCard` with zero active sessions and no online Bridge
- **THEN** input placeholders present neutral non-Agent text without misleading `@agent` / ADE prompts, and any previously selected `mentionBindingId` that becomes released/inactive clears before submit

#### Scenario: Triggering `@agent` across unified comment and discussion surfaces with active sessions
- **WHEN** an active session exists and a user types `@` in any annotation, task comment, or document discussion composer
- **THEN** the shared `@agent` mention selector attaches the target binding cleanly and forwards mention wake on submit

### Requirement: Inherited Agent Provenance Noise Reduction in Daily Outline
When a parent outline node has `authorType === "agent"`, descendant child nodes in Daily Outline SHALL inherit agent provenance by default without rendering bright blue `Agent` pills under every row, reserving provenance indicators for mixed human/agent boundaries or on-demand inspection.

#### Scenario: Viewing a multi-item agent-authored Morning Briefing tree in Daily Outline
- **WHEN** an agent-authored parent outline node contains 10+ agent-authored child briefing items
- **THEN** child rows omit repetitive per-row bright blue `Agent` pill badges while preserving provenance lookup on the parent/boundary node
