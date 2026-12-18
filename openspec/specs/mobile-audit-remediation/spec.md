# mobile-audit-remediation Specification

## Purpose

TBD - created by archiving change mobile-v2-3-audit-remediation. Update Purpose after archive.

## Requirements

### Requirement: Data Integrity and Anti-Data-Loss
The mobile client and shared sync/SDK layers SHALL prevent cross-day mutation corruption, editor suspend/navigation draft loss, and native media memory exhaustion.

#### Scenario: Daily date switch while query is pending
- **WHEN** the user switches dates in Daily while the target date query is loading
- **THEN** UI mutations MUST be guarded by `!isPlaceholderData && dailyDoc.dailyDate === selectedDate` and `resolveDailyTargetDoc` MUST verify `direct.dailyDate === date`.

#### Scenario: Editor suspend and navigation flush
- **WHEN** the app backgrounds or navigates away from `/doc/[docId]`
- **THEN** `flushOnSuspend` MUST await WebView flush before staging/flushing `DraftSafetyController` with `immediate: true`.

#### Scenario: Native media capture via Expo SDK 58 MIT stack
- **WHEN** the user captures photos, documents, or voice notes on mobile
- **THEN** custom `inkade-media` MUST be removed in favor of Expo SDK 58 official MIT packages (`expo-image-picker`, `expo-image-manipulator`, `expo-document-picker`, `expo-audio`, `expo-file-system`) using native URI streaming multipart upload (`<= 10 MiB`), 2048px photo downsampling, and offline voice recording/retry persistence.

### Requirement: Session Lifecycle, Offline-Shell Security and Fail-Closed Purge
The mobile client SHALL enforce fail-closed credential/storage boundaries, recoverable 401 session transitions, and safe archive/PRNG primitives.

#### Scenario: Runtime 401 session expiry recovery
- **WHEN** a runtime 401 `SESSION_EXPIRED` occurs and the user re-authenticates (including same-principal reconnect)
- **THEN** mobile MUST release `frozenGeneration`, invoke `engine.resumeAfterRelogin()`, and avoid calling destructive `consumePendingDeepLink()` during render.

#### Scenario: Offline-shell and archive security hardening
- **WHEN** mobile cleans SQLite files, serves attachments, decodes base64, generates random bytes, or extracts ZIP archives
- **THEN** `inkade-offline-shell` MUST enforce realpath + trailing-separator boundaries and 16 MiB HTTP response caps, `decodeBase64ToUint8Array` MUST validate base64 via `base64-js`, `runtime-polyfills` MUST use `expo-crypto` fail-closed outside tests, and `zip-archive-codec` MUST use streaming `fflate` with DEFLATE ZIP-bomb limits.

### Requirement: Dual-Track Sync Consistency and Core SSOT Write Access
Sync-Engine, SDK, Server, and Mobile SHALL maintain consistent local replica state and enforce permissions from `@inkade/core` SSOT.

#### Scenario: Chained blocked mutation discard and offline daily placeholder eviction
- **WHEN** discarding chained `blocked_by_dependency` mutations or settling/pulling/rejecting/discarding offline `daily.append`
- **THEN** `engine-dead-letters` MUST recompute remaining dependents without deadlocking or dangling `dependsOn`, prune all cascaded optimistic entities and reset `lastChecksumAt`, and evict `syncSeq === 0` daily placeholders without leaving duplicate ghost documents.

#### Scenario: Shared permission SSOT
- **WHEN** mobile evaluates space, entity-type, append, write, or hard-delete capabilities
- **THEN** rules MUST be evaluated from `@inkade/core` (`write-access.ts`), failing closed when `allowedSpaceIds` is restricted and `spaceId` is missing, with aligned `canAppend*` and `canWrite*` semantics.

### Requirement: Core Feature Closures, Lifecycle Modularity and Native Craft
Mobile features, Editor-Host, Server calendar helpers, and ESLint guardrails SHALL converge without regressions across Web and Mobile.

#### Scenario: Lifecycle modularity and native ergonomics
- **WHEN** validating structural health and UI craft across the monorepo
- **THEN** SDK and Mobile lifecycle modules MUST stay well under 1000 lines, `LibraryHighlightsFeed` MUST keep `MobileFilterBar` mounted during filter fetches, stacked sheets MUST serialize, warning contrast MUST meet WCAG AA, and all 5 Milestone Gates (`check:static`, `typecheck`, `verify:mobile-editor`, uncached `lint`, and full `bun run test`) MUST pass.
