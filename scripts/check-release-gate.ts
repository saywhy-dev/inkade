import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import { runR11TableFidelityProbe } from "./lib/release-r11-probe.ts";
import {
  assessMobileReleaseEvidence,
  MOBILE_RELEASE_SCENARIO_PROBES,
  parseMobileReleaseEvidence,
} from "./verify-mobile-release.ts";

type Stage = "A" | "B";
type Status = "PASS" | "FAIL" | "BLOCKED";
interface Scenario {
  id: string;
  scenario: string;
  owner: string;
  platform: string;
  expected: string;
}

// The plan owns the assertions. Pin the release denominator independently of table edits.
const REQUIRED = {
  A: "#1 #2 #3 #4 #5 #6 #10 #11 #12 #13 #14 #16 #19 R1 R2 R3 R4 R5 R6 R7",
  B: "#7a #7b #8 #9 #15 #17 #18 #20 #21 R8 R9 R10 R11",
  C: "R12",
} as const;

// Probe bindings are stable even if the plan's descriptions or row order change.
const ORIGINAL = new Map([
  ["#1", "mobile-android-1"],
  ["#2", "mobile-android-3"],
  ["#3", "web-capture-docs-1"],
  ["#4", "web-capture-docs-2"],
  ["#5", "web-work-planning-1"],
  ["#6", "server-api-scope-1"],
  ["#7a", "server-api-scope-2"],
  ["#7b", "server-mcp-cli-2"],
  ["#8", "server-mcp-cli-1"],
  ["#9", "server-sync-v3-1"],
  ["#10", "server-api-scope-3"],
  ["#11", "server-sync-v3-2"],
  ["#12", "server-sync-v3-3"],
  ["#13", "server-sync-v3-4"],
  ["#14", "mobile-android-2"],
  ["#15", "server-api-scope-4"],
  ["#16", "server-api-scope-5"],
  ["#17", "server-mcp-cli-3"],
  ["#18", "server-mcp-cli-4"],
  ["#19", "mobile-android-4"],
  ["#20", "mobile-android-5"],
  ["#21", "web-work-planning-2"],
]);

function platformOf(name: string): string {
  if (name.startsWith("mobile-android-")) return "android";
  if (name.startsWith("web-")) return "web";
  if (name.startsWith("server-")) return "server";
  throw new Error(`Unknown release platform: ${name}`);
}

export function readReleasePlan(source: string, stage: Stage) {
  const pending = new Map<string, string>();
  for (const [phase, list] of Object.entries(REQUIRED)) {
    for (const id of list.split(" ")) pending.set(id, phase);
  }
  const cases: Scenario[] = [];
  const observations: Scenario[] = [];
  const names = new Set<string>();
  for (const line of source.split(/\r?\n/)) {
    if (!/^\|\s*(?:#\d|R\d)/.test(line)) continue;
    const columns = line.split("|").slice(1, -1).map((s) => s.trim());
    const [label, name, slice, description] = columns;
    if (!label || !name) throw new Error("Incomplete release row");
    const [id, detail] = label.split(/\s+/, 2);
    if (!id || !detail) throw new Error(`Invalid release label: ${label}`);
    const original = id.startsWith("#");
    const scenario = original ? name : id;
    const owner = (original ? slice : detail)?.split("（")[0];
    const expected = original ? description : name;
    const phase = pending.get(id);
    if (!phase || !owner?.startsWith(phase) || !expected || names.has(scenario) ||
        (original && ORIGINAL.get(id) !== scenario) ||
        columns.length !== (original ? 4 : 2)) {
      throw new Error(`Unexpected, duplicate or reclassified release case: ${id}`);
    }
    const platform = original ? platformOf(scenario) : "cross-surface";
    pending.delete(id);
    names.add(scenario);
    const row = { id, scenario, owner, platform, expected };
    if (phase === "C") observations.push(row);
    else if (phase === "A" || stage === "B") cases.push(row);
  }
  if (pending.size > 0) throw new Error(`Missing release cases: ${[...pending.keys()].join(", ")}`);
  return { stage, cases, observations };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A negative observation disproves a contract. A positive subset cannot prove the remainder. */
export function assessEvidence(value: unknown, required: readonly string[], stable: boolean): Status {
  if (!stable || !required.length || !record(value) || value.control !== true || !record(value.checks)) {
    return "BLOCKED";
  }
  const checks = value.checks;
  if (Object.values(checks).includes(false)) return "FAIL";
  return required.every((key) => checks[key] === true) ? "PASS" : "BLOCKED";
}

// Only repository-owned probes are executable. Names or commands in a document never reach a shell.
export const WEB_SELECTION_TEST_FILE = "apps/web/src/pages/TrashPage.test.tsx";
export const WEB_SELECTION_TEST_NAME =
  "pending restore clears the trash row and selection despite a stale remote page";
const WEB_SELECTION_SCENARIO = "web-capture-docs-1";
const WEB_OVERWRITE_TEST_FILE = "apps/web/src/features/docs/useDocumentSaveAndOutlineMutations.test.tsx";
const WEB_OVERWRITE_TEST_NAME =
  "ADV-04 overwrite save clears conflict, banner, and same emergency backup while preserving concurrent new drafts";
const WEB_OVERWRITE_SCENARIO = "web-capture-docs-2";
const WEB_TRASH_R4_TEST_FILE = "apps/web/src/pages/trash/TrashPage.snapshots.test.tsx";
const WEB_TRASH_R4_TEST_NAME =
  "empty trash over 50 pages deletes across chunks and displays remaining items on partial failure without success toast";
const WEB_TRASH_R4_SCENARIO = "R4";
const WEB_WORK_PLANNING_1_TEST_FILE =
  "apps/web/src/features/tasks/tasks-bulk-schedule-120.test.tsx";
const WEB_WORK_PLANNING_1_TEST_NAME =
  "selects all 120 tasks, bulk schedules with independent mutations, syncs follow-up edit, and marks only the single failed item";
const WEB_WORK_PLANNING_1_SCENARIO = "web-work-planning-1";
const WEB_RECOVERY_R1_TEST_FILE =
  "apps/web/src/pages/settings/offline-sync/dead-letter-discard.test.tsx";
const WEB_RECOVERY_R1_TEST_NAME =
  "R1 disables verbatim retry for PAYLOAD_TOO_LARGE, exports redacted JSON, and recovers blocked mutations with preview stale guard";
const WEB_RECOVERY_R1_SCENARIO = "R1";
const SDK_PROJECTION_R3_TEST_FILE = "packages/client-runtime/src/replica/projection-parity.test.ts";
const SDK_PROJECTION_R3_TEST_NAME =
  "authoritative rollback delta replaces equal-version document, list, and inbox-feed entries and removes deleted ghost inbox item";
const SDK_PROJECTION_R3_SCENARIO = "R3";
const WEB_WORK_PLANNING_2_TEST_FILE =
  "apps/web/src/pages/settings/web-diagnostics-localization-21.test.tsx";
const WEB_WORK_PLANNING_2_TEST_NAME =
  "renders bilingual settings, banners, screen-reader labels, and notifications without leaking raw internal diagnostics";
const WEB_WORK_PLANNING_2_SCENARIO = "web-work-planning-2";
const WEB_DIAGNOSTICS_R10_TEST_NAME =
  "R10 separates unknown write outcome, redacts ViewErrorBoundary and ViewLoadErrorCard details, and blocks blind retry";
const WEB_DIAGNOSTICS_R10_SCENARIO = "R10";
const WEB_SELECTION_SURFACE = "http + web-dom (not real browser)";

interface WebDomProbeBinding {
  readonly scenario: string;
  readonly testFile: string;
  readonly testName: string;
  readonly checkKey: string;
  readonly summaryField: string;
}

const WEB_DOM_BINDINGS: readonly WebDomProbeBinding[] = [
  {
    scenario: WEB_SELECTION_SCENARIO,
    testFile: WEB_SELECTION_TEST_FILE,
    testName: WEB_SELECTION_TEST_NAME,
    checkKey: "selectionCleared",
    summaryField: "webSelection",
  },
  {
    scenario: WEB_OVERWRITE_SCENARIO,
    testFile: WEB_OVERWRITE_TEST_FILE,
    testName: WEB_OVERWRITE_TEST_NAME,
    checkKey: "webOverwriteClearsAndPreservesDraft",
    summaryField: "webOverwrite",
  },
  {
    scenario: WEB_TRASH_R4_SCENARIO,
    testFile: WEB_TRASH_R4_TEST_FILE,
    testName: WEB_TRASH_R4_TEST_NAME,
    checkKey: "webOver50AndPartialFailure",
    summaryField: "webTrashR4",
  },
  {
    scenario: WEB_WORK_PLANNING_1_SCENARIO,
    testFile: WEB_WORK_PLANNING_1_TEST_FILE,
    testName: WEB_WORK_PLANNING_1_TEST_NAME,
    checkKey: "webBulk120AndSingleFailureBadge",
    summaryField: "webWorkPlanning1",
  },
  {
    scenario: WEB_RECOVERY_R1_SCENARIO,
    testFile: WEB_RECOVERY_R1_TEST_FILE,
    testName: WEB_RECOVERY_R1_TEST_NAME,
    checkKey: "webRecoveryUi",
    summaryField: "webRecoveryR1",
  },
  {
    scenario: SDK_PROJECTION_R3_SCENARIO,
    testFile: SDK_PROJECTION_R3_TEST_FILE,
    testName: SDK_PROJECTION_R3_TEST_NAME,
    checkKey: "sdkHydrationParity",
    summaryField: "sdkProjectionR3",
  },
  {
    scenario: WEB_WORK_PLANNING_2_SCENARIO,
    testFile: WEB_WORK_PLANNING_2_TEST_FILE,
    testName: WEB_WORK_PLANNING_2_TEST_NAME,
    checkKey: "webBilingualDiagnosticsSeparated",
    summaryField: "webWorkPlanning2",
  },
  {
    scenario: WEB_DIAGNOSTICS_R10_SCENARIO,
    testFile: WEB_WORK_PLANNING_2_TEST_FILE,
    testName: WEB_DIAGNOSTICS_R10_TEST_NAME,
    checkKey: "userFacingErrorLocalizedNoRawLeak",
    summaryField: "webDiagnosticsR10",
  },
];

export const SERVER_PROBES = new Map([
  [WEB_SELECTION_SCENARIO, {
    fixture: "Isolated owner restores a document before an old trash confirmation is submitted",
    required: [
      "restoredSurvives",
      "newTrashGenerationSurvives",
      "selectionCleared",
      "attachmentsIntact",
      "confirmedPurge",
    ],
  }],
  [WEB_OVERWRITE_SCENARIO, {
    fixture: "HTTP 409 conflict + overwrite save read-back paired with Web ADV-04 banner/backup/concurrent-draft DOM probe",
    required: [
      "conflictDetected",
      "overwriteAccepted",
      "readBackMatches",
      "staleAfterOverwriteRejected",
      "webOverwriteClearsAndPreservesDraft",
    ],
  }],
  [WEB_TRASH_R4_SCENARIO, {
    fixture: "HTTP single/bulk/undo/52-page trash pagination/auth/tx-rollback paired with Web >50-page partial-failure DOM probe",
    required: [
      "singlePurgeAndAuth",
      "bulkPartialAndGeneration",
      "emptyOver50Pages",
      "undoRestoreRoundTrip",
      "txRollbackNoLeak",
      "webOver50AndPartialFailure",
    ],
  }],
  ["server-api-scope-1", {
    fixture: "Isolated small and 2004-doc backups export and re-import into empty instances with itemized manifest diagnostics",
    required: ["smallRoundTrip", "scale2004RoundTrip", "diagnosticsRejectPartial"],
  }],
  ["server-sync-v3-1", {
    fixture: "Unauthenticated 401, legacy push/pull/checksums protocol-mismatch priority, valid-version bad-op 400, and real SyncEngine D5 blocking without dead-letters",
    required: [
      "unauthenticatedRejectedBeforeProtocolCheck",
      "pushOldEnvelopeAndLegacyOpMismatchFirst",
      "pushValidVersionBadOpValidationError",
      "pullOldRangeAndLegacyBodyMismatchFirst",
      "checksumsOldVersionMismatchFirst",
      "clientD5BlocksWithoutDeadLetter",
    ],
  }],
  ["server-sync-v3-2", {
    fixture: "Owner writes ASCII and multibyte Markdown at the domain limit and attempts one unit over it",
    required: [
      "inlineAtLimit", "stagedAtLimit", "multibyteReadBack", "inlineRejected", "inlineAbsent",
      "stagedRejected", "stagedAbsent",
    ],
  }],
  ["server-sync-v3-3", {
    fixture: "Two identities, one workspace, isolated staging, identical document bytes",
    required: ["metadataIsolated", "otherCannotConsume", "ownerReadBack", "sameBytesIndependent"],
  }],
  ["server-sync-v3-4", {
    fixture: "Isolated server writes 2 MiB 16,384-line docs via REST POST/PATCH and Sync V3 staged+push with concurrent 50ms /health probe, searchability check, and RSS curve",
    required: [
      "restLargeDocWriteAndReadBack",
      "syncLargeDocWriteAndReadBack",
      "healthResponsiveDuringWrite",
      "writeLatencyAndSearchable",
      "rssBoundedAndRecovers",
    ],
  }],
  ["R5", {
    fixture: "Two writers, digest mismatch, restaging after commit, replay and an ignored upsert",
    required: [
      "releasedAfterCommit", "replayPreservesUpload", "ignoredUpsertPreservesUpload", "completeIsolated", "ownerRetained",
      "quotaIsolated", "concurrentUploadsIsolated", "expiryIsolated", "authorizedBeforeRead", "releaseGenerationBound",
    ],
  }],
  ["R2", {
    fixture: "Isolated server + SyncEngine + SDK outline batching 500/501 ops, single-op overflow, atomic group, mid-chunk retry, and independent inbox partition",
    required: [
      "outline500And501",
      "singleOpOverflowClean",
      "atomicGroupPreserved",
      "midChunkFailureRecovers",
      "inboxNotStarved",
    ],
  }],
  [SDK_PROJECTION_R3_SCENARIO, {
    fixture: "Isolated server + persisted SQLite SyncEngine across 12 entity classes x 5 terminal paths paired with SDK QueryClient hydration rollback probe",
    required: [
      "allTwelveEntityClassesCovered",
      "rejectRollbackAndReplayM2",
      "conflictProjectionMatchesAuthoritative",
      "discardClearsGhostProjections",
      "restartPreservesExactProjection",
      "lateAckNeverClobbersNewerEdit",
      "sdkHydrationParity",
    ],
  }],
  ["server-api-scope-3", {
    fixture: "Binary round trip and malformed Base64 in attachment, PDF and import paths",
    required: ["attachmentRejected", "attachmentUnchanged", "pdfRejected", "importRejected"],
  }],
  ["R6", {
    fixture: "Merged final-state limits across REST/MCP documents, daily outlines, tasks, imports, and archive bombs",
    required: ["restAndMcpFinalLimits", "dailyAndTaskNoteLimits", "importFinalLimitsAndZipBomb"],
  }],
  ["server-api-scope-5", {
    fixture: "2 MiB multi-line, tail-only, and single no-space-word docs searched concurrently alongside /health and 8 normal searches",
    required: [
      "healthResponsiveDuringSearch",
      "frequentTermBounded",
      "tailMatchRelevant",
      "noSpaceWordBounded",
      "concurrentNormalSearch",
    ],
  }],
  ["R7", {
    fixture: "Rowid-mapped FTS deletes, bounded local SQLite FTS queries, and 5-state Server SQL vs SQLite Replica outline parity",
    required: [
      "rowidDeleteNoUnindexedScan",
      "localFtsQueryBounded",
      "outlineFiveStateParity",
      "lastNodeDeletedNoResurrect",
      "crossPageRehydrated",
    ],
  }],
  [WEB_WORK_PLANNING_1_SCENARIO, {
    fixture: "120-task independent bulk schedule across push batches (100+20), follow-up edit version bump, and single-item conflict isolation paired with Web DOM 120-select & single-badge probe",
    required: [
      "bulk120AllSynced",
      "followUpEditSynced",
      "singleFailureIsolated",
      "webBulk120AndSingleFailureBadge",
    ],
  }],
  [WEB_WORK_PLANNING_2_SCENARIO, {
    fixture: "Server REST/MCP/Sync unknown error redaction and 6-category alignment paired with bilingual Web settings/banners/a11y/notifications DOM probe",
    required: [
      "restUnknownErrorRedacted",
      "mcpErrorAndWakeRedacted",
      "syncUnknownErrorRedacted",
      "structuredErrorCategoriesAligned",
      "webBilingualDiagnosticsSeparated",
    ],
  }],
  [WEB_RECOVERY_R1_SCENARIO, {
    fixture: "Oversized dead-letter non-retry guard, exact atomic/transitive discard preview + stale check, redacted JSON export, and blocked list retry/discard recovery paired with Web DOM recovery UI probe",
    required: [
      "oversizedNoInfiniteRetry",
      "previewExactClosureAndStaleGuard",
      "exportRedactedPayload",
      "blockedListAndRecovery",
      "webRecoveryUi",
    ],
  }],
  ["server-mcp-cli-1", {
    fixture: "Normalized document slugs without silent suffixes, trash/cross-space semantics, >500-doc MCP upsert/get, concurrent retry, and zero hidden-slug leakage",
    required: [
      "normalizedSlugStrictNoSuffix",
      "crossSpaceAndTrashSemantics",
      "mcpUpsertOver500Docs",
      "concurrentUpsertRetrySingleWinner",
      "hiddenSlugConflictNoLeak",
    ],
  }],
  ["server-api-scope-2", {
    fixture: "REST GET /api/v1/search 12-item 5/page keyset pagination with stable rank/entity_key ordering and tampered/cross-query/cross-scope cursor rejection",
    required: ["restSearch12By5AndCursorGuards"],
  }],
  ["server-mcp-cli-2", {
    fixture: "MCP search_documents keyword 12-item 5/page pagination envelope, SQL allowedTrustTiers pushdown, hybrid/semantic cursor rejection, and SDK envelope preservation (B7a server/MCP; awaits B7b SDK)",
    required: ["mcpSearchKeywordEnvelopeAndGuards", "sdkSearchEnvelopePreserved"],
  }],
  ["server-api-scope-4", {
    fixture: "GET /api/v1/documents and MCP list_documents regular/trash keyset pagination with tampered/cross-mode cursor rejection and caller migration off legacy offset (B7a server/MCP; awaits B7b caller cutover)",
    required: ["docsRegularAndTrashKeysetAndGuards", "legacyOffsetRemoved"],
  }],
  ["server-mcp-cli-3", {
    fixture: "Owner, read-only, denyHardDelete, and scoped tokens exercise hard delete across documents, tasks, custom objects, audit rollback, REST, MCP, and Sync V3",
    required: [
      "docRestDenyAndHidden",
      "taskRestDenyAndHidden",
      "objectRestAndMcpDenyAndHidden",
      "mcpNoDocTaskHardDeleteBypass",
      "syncHardDeleteConsistent",
      "auditRollbackDenyAndHidden",
    ],
  }],
  ["server-mcp-cli-4", {
    fixture: "CLI hook against hanging headers/body and never-EOF stdin exits bounded, releases resources, obeys non-critical/critical exit policy, and marks write timeouts timeout_unknown",
    required: [
      "hookTimesOutOnHangingServer",
      "hookReleasesResourcesAndStdin",
      "hookNonCriticalExitsZeroWithEmptyOutput",
      "writeTimeoutReportedUnknownNotSuccess",
    ],
  }],
  ["R8", {
    fixture: "Cross-layer error projection, sync protocol mismatch, MCP/multipart boundaries, slug/tag/scopeHash normalization, query contracts, and REST/MCP/Sync outline/audit/trustTier/version-conflict parity (B1+B2+B4+B5-DB+B8)",
    required: [
      "errorProjectionR8",
      "visibleReadOnlyForbidden",
      "dailyProjectionNoOracle",
      "idempotencyReasonStructured",
      "unknownErrorsRedacted",
      "syncAndInputErrorProjectionR8",
      "tagAndSlugCollisionR8",
      "queryContractR8",
      "outlineAndQueryContractR8",
      "displayAndAuditParityR8",
      "outlineKindRejectedAllThreeEntries",
      "outlineCycleHandledConsistently",
      "outlineTrustTierSseAndRestoreParity",
      "metadataVersionConflictUniform",
      "revisionDiffAndAuditParity",
    ],
  }],
  ["R9", {
    fixture: "5-entity-type 100-item deep K-way pagination (10/10 pages), summary/body separation across revisions/tasks/comments/outline search, bounded get_document outline nodes, and authorized scheduledState=unscheduled count",
    required: [
      "queryEntities5Types100DeepPages10Of10",
      "summariesOmitFullBodyAndBoundedOutline",
      "tasksScheduledStateAuthorizedTotal300",
    ],
  }],
  ["R10", {
    fixture: "SDK/SSE/embed/SSRF/AI-stream/realtime/MCP/Clipper deadlines and abort propagation paired with server redaction and Web localized user-facing error separation (B6+B8)",
    required: [
      "sdkRequestAndBodyDeadline",
      "sseConnectIdleAndAbortBounded",
      "ssrfAndAiStreamBounded",
      "realtimeAndMcpCleanup",
      "clipperNestedFetchBounded",
      "restUnknownErrorRedacted",
      "mcpErrorAndWakeRedacted",
      "syncUnknownErrorRedacted",
      "structuredErrorCategoriesAligned",
      "userFacingErrorLocalizedNoRawLeak",
      "diagnosticsRedactedAndSeparable",
    ],
  }],
  ["R11", {
    fixture: "Production ArticleEditor/ArticleReader and Mobile editor-host GFM table fidelity (<, &, pipes, <br>, malformed/ragged verbatim 2-save fixed point) paired with verify:mobile-editor SHA-256 parity",
    required: [
      "webEditorTableRoundtrip",
      "mobileEditorHostTableRoundtrip",
      "mobileEditorBundleParity",
    ],
  }],
]);

function git(...args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8", cwd: REPO_ROOT, timeout: 10_000 });
  if (result.status !== 0) throw new Error(`Cannot establish candidate: git ${args[0]}`);
  return result.stdout.trim();
}

function candidate() {
  const head = git("rev-parse", "--verify", "HEAD");
  return { head, sourceTree: git("rev-parse", `${head}^{tree}`),
    clean: git("status", "--porcelain", "--untracked-files=all") === "" };
}

export interface WebSelectionJunitResult {
  readonly status: Status;
  readonly reason?: string | undefined;
  readonly tests: number;
  readonly assertions: number;
  readonly failures: number;
  readonly errors: number;
  readonly skipped: number;
}

function parseAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of raw.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) {
    if (m[1] !== undefined && m[2] !== undefined) {
      attrs.set(
        m[1],
        m[2]
          .replaceAll("&quot;", "\"")
          .replaceAll("&apos;", "'")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&amp;", "&"),
      );
    }
  }
  return attrs;
}

function readInt(attrs: ReadonlyMap<string, string>, name: string, fallback: number | null = null): number | null {
  const raw = attrs.get(name);
  if (raw === undefined) return fallback;
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

function blockedJunit(reason: string, tests = 0, assertions = 0, failures = 0, errors = 0, skipped = 0): WebSelectionJunitResult {
  return { status: "BLOCKED", reason, tests, assertions, failures, errors, skipped };
}

/** Strictly parses a complete Bun JUnit report for the single Web DOM selection test. */
export function parseWebSelectionJunit(
  xml: string,
  expectedName: string = WEB_SELECTION_TEST_NAME,
  expectedFile: string = WEB_SELECTION_TEST_FILE,
): WebSelectionJunitResult {
  if (typeof xml !== "string") return blockedJunit("empty-junit-report");
  const root = xml.match(/^\s*(?:<\?xml[^?]*\?>\s*)?<testsuites\b([^>]*)>([\s\S]*)<\/testsuites>\s*$/);
  if (!root?.[1] || root[2] === undefined) return blockedJunit("incomplete-junit-report");
  const inner = root[2];
  const openSuites = inner.match(/<testsuite\b/g);
  const closeSuites = inner.match(/<\/testsuite>/g);
  if (!openSuites || !closeSuites || openSuites.length !== closeSuites.length) {
    return blockedJunit("unbalanced-testsuite-elements");
  }
  const rootAttrs = parseAttrs(root[1]);
  const tests = readInt(rootAttrs, "tests");
  const failures = readInt(rootAttrs, "failures", 0);
  const errors = readInt(rootAttrs, "errors", 0);
  const skipped = readInt(rootAttrs, "skipped", 0);
  const rootAssertions = readInt(rootAttrs, "assertions");
  if (tests === null || failures === null || errors === null || skipped === null) {
    return blockedJunit("invalid-testsuites-counts");
  }
  const rawCaseCount = inner.match(/<testcase\b/g);
  const cases = [...inner.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => {
    const attrs = parseAttrs(m[1] === undefined ? "" : m[1]);
    const body = m[2] === undefined ? "" : m[2];
    const file = attrs.get("file");
    return {
      name: attrs.get("name"),
      file: file === undefined ? undefined : file.replaceAll("\\", "/"),
      assertions: readInt(attrs, "assertions"),
      skipped: /<(?:skipped|disabled)\b/.test(body),
      error: /<error\b/.test(body),
      failure: /<failure\b/.test(body),
    };
  });
  if (!rawCaseCount || rawCaseCount.length !== cases.length || cases.length === 0 || tests !== cases.length) {
    return blockedJunit("unexpected-testcase-count", tests, rootAssertions === null ? 0 : rootAssertions, failures, errors, skipped);
  }
  const targetMatches = cases.filter((tc) => tc.name === expectedName);
  const executed = cases.filter((tc) => !tc.skipped);
  const actualSkipped = cases.length - executed.length;
  if (targetMatches.length !== 1) return blockedJunit("testcase-name-mismatch", tests, 0, failures, errors, actualSkipped);
  const target = targetMatches[0]!;
  const targetAssertions = target.assertions === null ? 0 : target.assertions;
  if (executed.length !== 1 || executed[0] !== target) {
    return blockedJunit(target.skipped ? "web-selection-skipped" : "unexpected-executed-testcases", tests, targetAssertions, failures, errors, actualSkipped);
  }
  const expectedNorm = expectedFile.replaceAll("\\", "/");
  if (target.file === undefined || (target.file !== expectedNorm && !target.file.endsWith(`/${expectedNorm}`))) {
    return blockedJunit("testcase-file-mismatch", tests, targetAssertions, failures, errors, actualSkipped);
  }
  if (skipped !== actualSkipped) return blockedJunit("inconsistent-skipped-count", tests, targetAssertions, failures, errors, actualSkipped);
  const anyFailure = failures > 0 || cases.some((tc) => tc.failure);
  const anyError = errors > 0 || cases.some((tc) => tc.error);
  if (anyFailure) {
    return { status: "FAIL", reason: "web-selection-assertion-failed", tests, assertions: targetAssertions, failures: failures > 0 ? failures : 1, errors, skipped: actualSkipped };
  }
  if (anyError) return blockedJunit("web-selection-error", tests, targetAssertions, failures, errors > 0 ? errors : 1, actualSkipped);
  if (target.assertions === null || target.assertions < 1 || (rootAssertions !== null && rootAssertions !== target.assertions)) {
    return blockedJunit("missing-or-invalid-assertions", tests, targetAssertions, failures, errors, actualSkipped);
  }
  return { status: "PASS", tests, assertions: target.assertions, failures: 0, errors: 0, skipped: actualSkipped };
}

export interface WebSelectionProbeResult {
  readonly status: Status;
  readonly reason?: string | undefined;
  readonly rawXml: string | null;
  readonly reportSha256?: string | undefined;
  readonly junit?: WebSelectionJunitResult | undefined;
  readonly exitCode: number | null;
}

function runWebDomProbe(
  testFile: string = WEB_SELECTION_TEST_FILE,
  testName: string = WEB_SELECTION_TEST_NAME,
): WebSelectionProbeResult {
  const root = mkdtempSync(join(tmpdir(), "inkade-release-web-"));
  const reportPath = join(root, "junit.xml");
  try {
    const escapedPattern = testName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const child = spawnSync(
      process.execPath,
      [
        "test",
        testFile,
        "-t",
        escapedPattern,
        "--reporter=junit",
        `--reporter-outfile=${reportPath}`,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 25_000,
        killSignal: "SIGKILL",
        env: { ...process.env, TMPDIR: root },
      },
    );
    if (child.error) {
      return {
        status: "BLOCKED",
        reason: `web probe ${child.error.name}`,
        rawXml: null,
        exitCode: child.status,
      };
    }
    let rawXml: string;
    try {
      rawXml = readFileSync(reportPath, "utf8");
    } catch {
      return {
        status: "BLOCKED",
        reason: `web probe missing junit report (exit ${child.status})`,
        rawXml: null,
        exitCode: child.status,
      };
    }
    const reportSha256 = createHash("sha256").update(rawXml).digest("hex");
    const junit = parseWebSelectionJunit(rawXml, testName, testFile);
    if (junit.status === "FAIL") {
      return { status: "FAIL", reason: junit.reason, rawXml, reportSha256, junit, exitCode: child.status };
    }
    if (junit.status !== "PASS") {
      return { status: "BLOCKED", reason: junit.reason, rawXml, reportSha256, junit, exitCode: child.status };
    }
    if (child.status !== 0) {
      return {
        status: "BLOCKED",
        reason: `web probe exited ${child.status}`,
        rawXml,
        reportSha256,
        junit,
        exitCode: child.status,
      };
    }
    return { status: "PASS", rawXml, reportSha256, junit, exitCode: child.status };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "web probe unavailable";
    console.error("[release] Cannot collect web dom evidence:", reason);
    return { status: "BLOCKED", reason, rawXml: null, exitCode: null };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

export function mergeWebDomEvidence(
  serverEvidence: unknown,
  web: WebSelectionProbeResult,
  binding: Pick<WebDomProbeBinding, "testFile" | "testName" | "checkKey" | "summaryField">,
): unknown {
  const webSummary = {
    surface: "web-dom",
    testFile: binding.testFile,
    testName: binding.testName,
    status: web.status,
    ...(web.reason !== undefined ? { reason: web.reason } : {}),
    ...(web.reportSha256 !== undefined ? { reportSha256: web.reportSha256 } : {}),
    ...(web.junit !== undefined
      ? {
          tests: web.junit.tests,
          assertions: web.junit.assertions,
          failures: web.junit.failures,
          errors: web.junit.errors,
          skipped: web.junit.skipped,
        }
      : {}),
  };
  if (!record(serverEvidence)) {
    return { control: false, checks: {}, [binding.summaryField]: webSummary };
  }
  const mergedChecks: Record<string, unknown> = record(serverEvidence.checks)
    ? { ...serverEvidence.checks }
    : {};
  // Server HTTP cannot self-certify Web DOM checks; keep only explicit negatives.
  if (mergedChecks[binding.checkKey] !== false) {
    if (web.status === "BLOCKED") delete mergedChecks[binding.checkKey];
    else mergedChecks[binding.checkKey] = web.status === "PASS";
  }
  return { ...serverEvidence, checks: mergedChecks, [binding.summaryField]: webSummary };
}

export function mergeWebSelectionEvidence(
  serverEvidence: unknown,
  web: WebSelectionProbeResult,
): unknown {
  return mergeWebDomEvidence(serverEvidence, web, {
    testFile: WEB_SELECTION_TEST_FILE,
    testName: WEB_SELECTION_TEST_NAME,
    checkKey: "selectionCleared",
    summaryField: "webSelection",
  });
}

function runServer() {
  const root = mkdtempSync(join(tmpdir(), "inkade-release-"));
  try {
    const child = spawnSync(process.execPath, ["run", "apps/server/src/verify-release.ts", root], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 160_000, killSignal: "SIGKILL",
    });
    if (child.status !== 0) {
      const errorLabel = child.error ? child.error.name : `server probe exited ${child.status}`;
      return { error: errorLabel, results: null, rawJson: null };
    }
    const raw = readFileSync(join(root, "observations.json"), "utf8");
    const results: unknown = JSON.parse(raw);
    if (!record(results)) throw new Error("Invalid server evidence");
    return { results, rawJson: raw, evidenceSha256: createHash("sha256").update(raw).digest("hex") };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "probe unavailable";
    console.error("[release] Cannot collect server evidence:", reason);
    return { results: null, rawJson: null, error: reason };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

interface LoadedMobileEvidence {
  readonly rawJson: string | null;
  readonly parsed: unknown;
  readonly sha256?: string | undefined;
  readonly error?: string | undefined;
}

function loadMobileEvidence(evidencePath: string | undefined): LoadedMobileEvidence | null {
  if (!evidencePath) return null;
  try {
    const rawJson = readFileSync(evidencePath, "utf8");
    const sha256 = createHash("sha256").update(rawJson).digest("hex");
    const parsed = parseMobileReleaseEvidence(rawJson);
    if (!parsed.ok) {
      return { rawJson, parsed: null, sha256, error: parsed.reason };
    }
    return { rawJson, parsed: parsed.value, sha256 };
  } catch {
    return { rawJson: null, parsed: null, error: "missing-mobile-evidence-file" };
  }
}

function evaluateMobileScenarioRow(
  row: Scenario,
  mobileEvidence: LoadedMobileEvidence | null,
  before: ReturnType<typeof candidate>,
  stable: boolean,
) {
  const mobileProbe = MOBILE_RELEASE_SCENARIO_PROBES.get(row.scenario);
  if (!mobileProbe) return null;
  if (!mobileEvidence) {
    return {
      ...row,
      ...mobileProbe,
      surface: "android-device",
      status: "BLOCKED" as const,
      reason: "missing-mobile-device-evidence",
    };
  }
  if (mobileEvidence.error) {
    return {
      ...row,
      ...mobileProbe,
      surface: "android-device",
      status: "BLOCKED" as const,
      reason: mobileEvidence.error,
    };
  }
  const assessed = assessMobileReleaseEvidence(
    mobileEvidence.parsed,
    before,
    row.scenario,
    stable,
  );
  return {
    ...row,
    ...mobileProbe,
    surface: "android-device",
    status: assessed.status,
    ...(assessed.reason !== undefined ? { reason: assessed.reason } : {}),
    ...(assessed.evidence !== undefined ? { evidence: assessed.evidence } : {}),
  };
}

function execute(
  plan: ReturnType<typeof readReleasePlan>,
  before: ReturnType<typeof candidate>,
  mobileEvidencePath?: string,
) {
  const server = runServer();
  const webResults = new Map<string, { binding: WebDomProbeBinding; result: WebSelectionProbeResult }>();
  for (const binding of WEB_DOM_BINDINGS) {
    if (plan.cases.some((row) => row.scenario === binding.scenario)) {
      webResults.set(binding.scenario, { binding, result: runWebDomProbe(binding.testFile, binding.testName) });
    }
  }
  const webSelection = webResults.get(WEB_SELECTION_SCENARIO)?.result ?? null;
  const r11Outcome = plan.cases.some((row) => row.scenario === "R11")
    ? runR11TableFidelityProbe((testFile, testName) => runWebDomProbe(testFile, testName))
    : null;
  const mobileEvidence = loadMobileEvidence(mobileEvidencePath);
  const after = candidate();
  const stable = before.clean && after.clean && before.head === after.head;
  const webJunit = webSelection !== null ? webSelection.rawXml : null;
  const extraWebJunits = Object.fromEntries(
    [...webResults.entries()]
      .filter(([scenario]) => scenario !== WEB_SELECTION_SCENARIO)
      .map(([scenario, entry]) => [scenario, entry.result.rawXml]),
  );
  const combinedEvidenceSha256 =
    server.rawJson !== null || webResults.size > 0 || r11Outcome !== null || mobileEvidence?.rawJson !== undefined
      ? createHash("sha256")
          .update(
            JSON.stringify({
              server: server.rawJson,
              webJunit,
              ...(Object.keys(extraWebJunits).length > 0 ? { extraWebJunits } : {}),
              ...(r11Outcome !== null ? { r11: r11Outcome.digestPayload } : {}),
              ...(mobileEvidence?.sha256 !== undefined ? { mobileSha256: mobileEvidence.sha256 } : {}),
            }),
          )
          .digest("hex")
      : undefined;
  const cases = plan.cases.map((row) => {
    const mobileCase = evaluateMobileScenarioRow(row, mobileEvidence, before, stable);
    if (mobileCase) return mobileCase;
    const probe = SERVER_PROBES.get(row.scenario);
    if (!probe) return { ...row, status: "BLOCKED", reason: "not-implemented" };
    if (row.scenario === "R11" && r11Outcome !== null) {
      const status = assessEvidence(r11Outcome.evidence, probe.required, stable);
      let reason = r11Outcome.reason;
      if (!stable) reason = "dirty-or-changed-candidate";
      else if (!reason && status === "BLOCKED") reason = "missing-control-or-incomplete-checks";
      return {
        ...row,
        ...probe,
        surface: r11Outcome.evidence.surface,
        status,
        reason,
        evidence: r11Outcome.evidence,
      };
    }
    const webEntry = webResults.get(row.scenario);
    const rawServerEvidence = server.results?.[row.scenario];
    const evidence = webEntry
      ? mergeWebDomEvidence(rawServerEvidence, webEntry.result, webEntry.binding)
      : rawServerEvidence;
    const status = assessEvidence(evidence, probe.required, stable);
    let reason = server.error;
    if (!stable) reason = "dirty-or-changed-candidate";
    else if (!reason && webEntry && webEntry.result.status !== "PASS" && webEntry.result.reason) {
      reason = webEntry.result.reason;
    } else if (!reason && status === "BLOCKED") reason = "missing-control-or-incomplete-checks";
    const reportedSurface =
      record(evidence) && typeof evidence.surface === "string" ? evidence.surface : undefined;
    const surface = webEntry
      ? WEB_SELECTION_SURFACE
      : (reportedSurface ?? "server-http");
    return {
      ...row,
      ...probe,
      surface,
      status,
      reason,
      evidence,
    };
  });
  return {
    ...before, ...plan, mode: "run", stable, runtime: Bun.version,
    command: `bun run release:gate -- --stage ${plan.stage} --json`,
    evidenceSha256: combinedEvidenceSha256,
    ...(server.evidenceSha256 !== undefined ? { serverEvidenceSha256: server.evidenceSha256 } : {}),
    ...(webSelection?.reportSha256 !== undefined ? { webEvidenceSha256: webSelection.reportSha256 } : {}),
    ...(mobileEvidence?.sha256 !== undefined ? { mobileEvidenceSha256: mobileEvidence.sha256 } : {}),
    cases,
    passed: stable && cases.length > 0 && cases.every((c) => c.status === "PASS"),
  };
}

function main(args: string[]): number {
  const flags = new Set<string>();
  let stage: Stage = "B";
  let mobileEvidencePath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg || flags.has(arg)) throw new Error(`Invalid or duplicate argument: ${arg}`);
    flags.add(arg);
    if (arg === "--stage") {
      const next = args[++i];
      if (next !== "A" && next !== "B") throw new Error("Expected --stage A or --stage B");
      stage = next;
    } else if (arg === "--mobile-evidence") {
      const next = args[++i];
      if (!next?.trim()) throw new Error("Expected --mobile-evidence <path>");
      mobileEvidencePath = next.trim();
    } else if (arg !== "--json" && arg !== "--list") throw new Error(`Unknown option: ${arg}`);
  }
  const envMobileEvidence = process.env.INKADE_RELEASE_MOBILE_EVIDENCE?.trim();
  const resolvedMobileEvidence = mobileEvidencePath ?? (envMobileEvidence || undefined);
  const before = candidate();
  const plan = readReleasePlan(readFileSync(join(REPO_ROOT, "docs/ARCH-PLAN.md"), "utf8"), stage);
  if (flags.has("--list")) {
    console.log(JSON.stringify({ mode: "list", ...before, ...plan }, null, 2));
    return 0;
  }
  const report = execute(plan, before, resolvedMobileEvidence);
  if (flags.has("--json")) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Release ${stage} @ ${report.head} (stable=${report.stable})`);
    for (const c of report.cases) console.log(`${c.status} ${c.id} ${c.scenario}: ${c.reason ?? c.expected}`);
  }
  return report.passed ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const reason = error instanceof Error ? error.message : "release setup failed";
    console.log(JSON.stringify({ status: "BLOCKED", reason }));
    process.exitCode = 2;
  }
}
