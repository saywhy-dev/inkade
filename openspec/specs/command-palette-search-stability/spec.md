# command-palette-search-stability Specification

## Purpose

确保命令面板在快速连续输入与混合语义检索场景下可靠取消陈旧请求，避免较早查询的晚到失败或降级提示污染当前最新搜索结果与用户操作焦点。

## Requirements

### Requirement: B5 混合搜索取消与过期响应隔离
命令面板在执行混合关键词与语义检索时 SHALL 透传请求取消信号，且不得在旧查询异步失败时向当前新查询的界面状态写入错误提示或弹出降级通知。

#### Scenario: 快速连续输入时旧语义请求晚失败
- **WHEN** 用户在命令面板输入第一个查询触发语义检索，在其返回失败前迅速改输第二个查询并命中结果
- **THEN** 第一个查询被取消或被过期守卫丢弃，其失败回调既不覆盖当前选中结果，也不向界面弹出针对旧查询的错误 Toast

### Requirement: Isomorphic Two-Phase Instant Hybrid Search Across Web and Mobile
Web Command Palette and Mobile Unified Search SHALL share a headless two-phase `useInstantHybridSearch` hook supporting `keyword`, `hybrid`, and `semantic` modes that renders enriched local SQLite FTS5 matches immediately and merges remote hits asynchronously while preserving `activeSearchIdentity` cancellation isolation and deduplicated degraded-search toasts.

#### Scenario: Typing in hybrid or semantic mode displays local FTS5 results immediately while remote search runs
- **WHEN** an online user types a query in Web Command Palette (`hybrid` or `semantic` mode) or Mobile Search with a populated local SQLite replica
- **THEN** local enriched FTS5 hits render within the first local query frame without waiting for the remote `/api/v1/search` or `/api/v1/search/semantic` HTTP response
- **AND** when the remote response arrives for the same `activeSearchIdentity`, remote and semantic hits merge smoothly by canonical entity key without wiping visible local matches

#### Scenario: Zero-hit local search avoids full-workspace scan and preserves stale-response and toast isolation
- **WHEN** a user types a query that matches zero local documents or rapidly edits the query while a previous remote semantic request fails with a timeout or `403`
- **THEN** empty-replica detection uses O(1) `hasAnyEntities` checks instead of listing all workspace entities
- **AND** stale remote errors or responses from superseded `activeSearchIdentity` values are discarded cleanly without overwriting active results, and degraded remote-search failure toasts remain deduplicated per active search identity
