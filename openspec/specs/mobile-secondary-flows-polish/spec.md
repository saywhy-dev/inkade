# mobile-secondary-flows-polish Specification

## Purpose

TBD - created by archiving change mobile-secondary-flows-polish. Update Purpose after archive.

## Requirements

### Requirement: Search Zero-Query Recents and Persisted Recent Searches
The mobile Search screen SHALL replace its barren empty state with persisted, clearable recent searches and recency-grouped recent documents when the query is empty.

#### Scenario: Empty query displays recent searches and recency-grouped documents
- **WHEN** the user opens `/search` with an empty query (`trimmedQuery.length === 0`) and has recorded recent searches or available workspace documents
- **THEN** `SearchResultsBody` renders a Recent Searches section (`testID="search-recent-queries"`) with tappable query chips and a clear-all button (`testID="search-recent-clear-btn"`), plus a Recents documents section (`testID="search-recent-docs"`) grouped into `Today`, `This Week`, and `Earlier`
- **AND** tapping a recent search chip populates the search input immediately
- **AND** tapping a recent document row navigates to `/doc/<docId>`
- **AND** switching `kindFilter` filters the recents list consistently

#### Scenario: Recent searches are deduplicated, bounded, and purged on session reset
- **WHEN** a user submits a search or opens a search result for a non-empty query
- **THEN** `recordRecentSearch` trims the query, deduplicates case-insensitively (moving the latest entry to the front), caps storage at 8 entries, and persists to `MOBILE_KV_KEYS.recentSearches`
- **AND** calling `purgeMobileUserKvData()` removes `MOBILE_KV_KEYS.recentSearches` so prior searches never leak across accounts or servers

---

### Requirement: Single-Source Capture Target Switcher and Single-Layer Glass Dock
Quick Capture SHALL expose a single explicit target selector in the header and a slim single-layer glass accessory dock at the bottom with zero duplicated target buttons.

#### Scenario: Header exposes explicit 3-option target switcher without silent cycling
- **WHEN** the user opens `/capture`
- **THEN** `CaptureModalHeader` renders an explicit 3-option target control (`testID="capture-target-segmented"` with `capture-target-daily`, `capture-target-inbox`, and `capture-target-clip`) instead of a silently-cycling chevron pill
- **AND** tapping any target switches directly to that destination in 1 tap
- **AND** `capture-cancel-btn` and `capture-submit-btn` (with `Save Capture` / `立即保存` accessibility label) remain intact

#### Scenario: Bottom accessory dock is single-layer with no duplicated target chips
- **WHEN** `/capture` is in `"daily"` or `"inbox"` mode
- **THEN** `CaptureAccessoryToolbar` renders a single-layer dock (`testID="capture-single-layer-dock"`) containing one glass capsule (`testID="capture-format-capsule"`) with formatting controls, trigger buttons, and (for `"inbox"`) `capture-dock-space-pill`, with zero duplicated target chips
- **AND** in `"clip"` mode, `CaptureAccessoryToolbar` renders only the compact space selector (`capture-dock-space-pill`), omitting `capture-format-capsule` and keeping zero duplicated target chips

---

### Requirement: 1-Tap Due Date Quick Actions in Task Quick Sheet
`MobileTaskQuickSheet` SHALL provide 1-tap due-date quick actions orthogonal to scheduling patches.

#### Scenario: Updating or clearing due date from task quick sheet
- **WHEN** the user opens `MobileTaskQuickSheet` (`testID="task-quick-sheet"`) for a task
- **THEN** the Due Date section renders interactive chips for `Today` (`task-quick-due-today`), `Tomorrow` (`task-quick-due-tomorrow`), `Next Week` (`task-quick-due-next-week`), and (when a due date is set) `Clear` (`task-quick-due-clear`)
- **AND** selecting a due-date chip calls `updateTaskDueDate` patching only `{ dueDate }` (never mutating `scheduledDate`), invalidates task queries, and shows an Undo toast

---

### Requirement: Connect Clipboard Server-URL Detection and Recovery Guidance
The Connect screen SHALL assist setup with safe clipboard server-URL detection and concise recovery hints while preserving existing input ordering and testIDs.

#### Scenario: Valid clipboard server URL shows 1-tap apply suggestion
- **WHEN** `ConnectScreen` mounts and the clipboard contains a valid `http://` or `https://` URL that normalizes differently from the current `serverUrl`
- **THEN** `ConnectFormFields` displays a 1-tap suggestion banner (`testID="connect-clipboard-url-banner"`) without silently overwriting `serverUrl`
- **AND** tapping the banner applies the normalized URL into `serverUrl` and dismisses the banner
- **AND** `EditText` order (`[0]` Server URL, `[1]` Token) and `connect-auth-mode-segmented` / `connect-auth-mode-*` testIDs remain unchanged

#### Scenario: Connection error includes actionable recovery hint
- **WHEN** a connection attempt fails and `displayedError` is shown
- **THEN** the error alert displays both the formatted error message and a concise recovery hint guiding the user to check the server address/port, network reachability, or authentication mode

---

### Requirement: Contextual Secondary Empty States and Gate Integrity
Threads, Inbox, and Tasks empty states SHALL provide clear guidance and a single contextual CTA while passing all Inkade static, i18n, health, and test gates.

#### Scenario: Threads, Inbox, and Tasks empty states include description and primary CTA
- **WHEN** Threads has no matches under an active filter, Inbox has zero items, or Tasks has zero items
- **THEN** Threads displays a descriptive empty state with a single reset-filter CTA when filtered
- **AND** Inbox zero-item state displays a descriptive subtitle and a single Quick Capture CTA (`testID="inbox-empty-capture-btn"`) navigating to `/capture?target=inbox`
- **AND** Tasks zero-item state displays a descriptive subtitle and a single New Task CTA (`testID="tasks-empty-create-btn"`) opening `TaskCreateSheet`

#### Scenario: Full quality gates and smoke contracts remain green
- **WHEN** all Pkg C changes are complete
- **THEN** `apps/mobile/app/{search,capture,connect,threads}.tsx` and `apps/mobile/app/(tabs)/inbox.tsx` remain `<= 220` lines
- **AND** `packages/i18n/src/locales/{zh-CN,en-US}/mobile.ts` maintain 100% key and interpolation symmetry
- **AND** `bun run check:static`, uncached `bun run lint`, `bun run typecheck`, `e2e/mobile/android-smoke.test.ts`, and `bun run test` pass with zero regressions
