import type {
  MutationAuditOptions,
  MutationAuditResult,
  MutationTargetConfig,
} from "./lib/mutation-runner.ts";
import {
  collectAstMutants,
  isProtectedMutationSource,
  parseMutationCli,
  runMutationAudit as runMutationAuditEngine,
} from "./lib/mutation-runner.ts";
import { REPO_ROOT } from "./lib/exec-parallel.ts";
import {
  auditAllProtectedMutationCoverage,
  auditMutationTargetCoverage,
  formatMutationCoverageReport,
} from "./lib/mutation-target-coverage.ts";

export type {
  MutationTargetConfig,
  MutationTargetTier,
  ZeroMutantContract,
} from "./lib/mutation-runner.ts";
export {
  applyMutantToSource,
  collectAstMutants,
  evaluateMutationVerdict,
  isProtectedMutationSource,
  LEGACY_LOWER_CORE_FLOORS,
  MAX_TARGET_TIMEOUT_RATE_PCT,
  NEW_CORE_MIN_KILL_RATE_PCT,
} from "./lib/mutation-runner.ts";

const V33_CORE_QUERY_AST_TESTS = [
  "packages/core/src/query/compiler.test.ts",
  "packages/core/src/query/ast-and-clauses.test.ts",
] as const;
const V33_CORE_QUERY_COMPILER_TESTS = [
  "packages/core/src/query/compiler.test.ts",
  "packages/core/src/query/ast-and-clauses.test.ts",
  "apps/server/src/query-compiler-golden-parity.test.ts",
] as const;
const V33_CORE_SYNC_CONTRACTS_TESTS = [
  "packages/core/src/sync/sync-v3-contracts.test.ts",
  "packages/core/src/sync/sync-core.test.ts",
  "packages/core/src/sync/op-metadata.test.ts",
] as const;
const V33_CORE_SYNC_TESTS = [
  "packages/core/src/sync/sync-v3-contracts.test.ts",
  "packages/core/src/sync/sync-core.test.ts",
] as const;
const V33_DB_TASK_TESTS = [
  "packages/db/src/tasks-repository.test.ts",
  "apps/server/src/services/task-query-parity.property.test.ts",
  "apps/server/src/query-compiler-golden-parity.test.ts",
] as const;
const V33_SERVER_PULL_TESTS = [
  "apps/server/src/services/sync/sync-pull-and-checksums.test.ts",
  "apps/server/src/services/sync/sync-pull-pagination.test.ts",
  "apps/server/src/services/sync/pull/scope-tombstone.test.ts",
  "apps/server/src/services/sync/sync-v3-cutover.test.ts",
] as const;
const V33_SERVER_PUSH_TESTS = [
  "apps/server/src/services/sync/sync-v3-cutover.test.ts",
  "apps/server/src/services/sync/sync-v3-cutover-integration.test.ts",
  "apps/server/src/services/sync/sync-push.test.ts",
  "apps/server/src/services/sync/sync-push-pipeline.test.ts",
  "apps/server/src/services/sync/sync-push-integrity.test.ts",
] as const;
const V33_SDK_SYNC_TESTS = [
  "packages/sdk/src/react/sync-provider.test.tsx",
  "packages/sdk/src/react/sync/local-first-entities.test.tsx",
] as const;
const V33_SE_CONFLICT_TESTS = [
  "packages/sync-engine/src/core/engine.test.ts",
  "packages/sync-engine/src/core/engine-v3-semantics.test.ts",
  "packages/sync-engine/src/core/conflict-duplicate-atomic.test.ts",
  "packages/sync-engine/src/core/outline-conflict-resolution.test.ts",
  "packages/sync-engine/src/core/wave0-sync.test.ts",
] as const;
const V33_SE_ENGINE_TESTS = [
  "packages/sync-engine/src/core/engine.test.ts",
  "packages/sync-engine/src/core/engine-v3-semantics.test.ts",
  "packages/sync-engine/src/core/engine-protocol-invariants.test.ts",
  "packages/sync-engine/src/core/engine-pull-cvr-stale-page.test.ts",
  "packages/sync-engine/src/core/engine-v2.pbt.test.ts",
] as const;
const V34B_SE_BROWSER_TESTS = [
  "packages/sync-engine/src/browser/browser-storage.test.ts",
] as const;
const V33_SE_SQLITE_TESTS = [
  "packages/sync-engine/src/sqlite/sqlite-adapter.test.ts",
  "packages/sync-engine/src/sqlite/outbox-spillover.test.ts",
  "packages/sync-engine/src/core/replica-store-parity.test.ts",
  "packages/sync-engine/src/core/engine-v3-semantics.test.ts",
] as const;

export const DEFAULT_MUTATION_TARGETS: readonly MutationTargetConfig[] = [
  { file: "packages/core/src/scope.ts", tests: ["packages/core/src/scope.test.ts", "packages/core/src/scope.property.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/scope-rules.ts", tests: ["packages/core/src/scope-rules.test.ts", "packages/core/src/scope.property.test.ts"], minKillRatePct: 85, tier: "core" },
  // Retired in M1: markdown-tasks.ts deleted per Zero-Legacy Kill List; moved into tasks.ts.
  { file: "packages/core/src/markdown-tasks.ts", tests: ["packages/core/src/markdown-tasks.test.ts", "packages/core/src/markdown-tasks.property.test.ts"], retired: true, replacedBy: ["packages/core/src/tasks.ts"], minKillRatePct: 84, sampleLimit: 60 },
  { file: "packages/core/src/tasks.ts", tests: ["packages/core/src/tasks.test.ts"], minKillRatePct: 84, tier: "advisory", sampleLimit: 60 },
  { file: "packages/core/src/agent-control.ts", tests: ["packages/core/src/agent-control.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 60 },
  { file: "packages/core/src/guidance.ts", tests: ["packages/core/src/guidance.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 50 },
  { file: "packages/core/src/thread-token-scope.ts", tests: ["packages/core/src/thread-token-scope.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "packages/core/src/entity-registry.ts", tests: ["packages/core/src/entity-registry.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 50 },
  { file: "packages/db/src/repositories/sqlite/scope-pushdown.ts", tests: ["packages/db/src/repositories/sqlite/scope-pushdown-and-storage.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  // Retired in V3.1: task.repo.ts split into repositories/sqlite/stores/work/task-ops.ts.
  { file: "packages/db/src/repositories/sqlite/task.repo.ts", tests: ["packages/db/src/tasks-repository.test.ts"], retired: true, replacedBy: ["packages/db/src/repositories/sqlite/stores/work/task-ops.ts"], minKillRatePct: 85, sampleLimit: 60 },
  { file: "packages/db/src/repositories/sqlite/stores/work/task-ops.ts", tests: ["packages/db/src/tasks-repository.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 60 },
  { file: "apps/server/src/application/command-pipeline.ts", tests: ["apps/server/src/application/command-pipeline.test.ts", "apps/server/src/application/command-pipeline-domain-commands.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "apps/server/src/application/audit-runner.ts", tests: ["apps/server/src/application/audit-runner.test.ts", "apps/server/src/application/command-pipeline.test.ts", "apps/server/src/mcp/tool-command.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  {
    file: "packages/sync-engine/src/core/namespace.ts",
    tests: ["packages/sync-engine/src/core/engine.test.ts"],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 30,
  },
  {
    file: "packages/sync-engine/src/core/partitioner.ts",
    tests: [
      "packages/sync-engine/src/core/partitioner-depgraph.test.ts",
      "packages/sync-engine/src/core/wave0-sync.test.ts",
      "packages/sync-engine/src/core/settlement-budgets.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 60,
  },
  {
    file: "packages/sync-engine/src/core/dependency-graph.ts",
    tests: [
      "packages/sync-engine/src/core/partitioner-depgraph.test.ts",
      "packages/sync-engine/src/core/wave0-sync.test.ts",
      "packages/sync-engine/src/core/settlement-budgets.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 60,
  },
  {
    file: "packages/sync-engine/src/core/replica-consistency.ts",
    tests: [
      "packages/sync-engine/src/core/replica-consistency.test.ts",
      "packages/sync-engine/src/core/replica-cascade-candidates.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 60,
  },
  {
    file: "apps/server/src/lib/ssrf-fetch.ts",
    tests: [
      "apps/server/src/lib/ssrf-fetch.test.ts",
      "apps/server/src/security/ssrf-and-egress.test.ts",
      "apps/server/src/security/security-boundaries.property.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/base64.ts",
    tests: ["packages/core/src/base64.test.ts"],
    minKillRatePct: 85, tier: "core",
  },
  {
    file: "apps/server/src/lib/safe-unzip.ts",
    tests: [
      "apps/server/src/lib/safe-unzip.test.ts",
      "apps/server/src/security/security-boundaries.property.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
  },
  {
    file: "apps/server/src/auth/principal.ts",
    tests: [
      "apps/server/src/auth/embed-ticket.test.ts",
      "apps/server/src/permission-matrix.test.ts",
      "apps/server/src/security/realtime-sse-yjs-security.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 40,
  },
  {
    file: "packages/sdk/src/offline-queue.ts",
    tests: [
      "packages/sdk/src/offline-queue.test.ts",
      "packages/sdk/src/offline-queue.property.test.ts",
    ],
    retired: true,
    // Retired in V3.4a Wave 3 (D3): @inkade/sdk/offline removed; retry policy migrated to Clipper.
    minKillRatePct: 85,
    sampleLimit: 50,
  },
  {
    file: "apps/clipper/src/core/offline-queue.ts",
    tests: [
      "apps/clipper/src/core/offline-queue.test.ts",
      "apps/clipper/src/core/offline-queue-single-writer.test.ts",
      "apps/clipper/src/core/clip-sync-protocol.test.ts",
      "apps/clipper/src/core/offline-fallback.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
    sampleLimit: 40,
  },
  {
    file: "apps/clipper/src/core/offline-queue-policy.ts",
    tests: [
      "apps/clipper/src/core/offline-queue.test.ts",
      "apps/clipper/src/core/offline-queue-policy.property.test.ts",
      "apps/clipper/src/core/clipper-security.property.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
    sampleLimit: 40,
  },
  {
    file: "apps/server/src/auth/embed-ticket.ts",
    tests: ["apps/server/src/auth/embed-ticket.test.ts"],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 40,
  },
  {
    file: "apps/server/src/auth/embed-session-guard.ts",
    tests: [
      "apps/server/src/auth/embed-ticket.test.ts",
      "apps/server/src/security/pre-launch-regression-gates.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/sync/scope-hash.ts",
    tests: [
      "packages/core/src/sync/sync-core.test.ts",
      "apps/server/src/routes/v1/sync.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
  },
  {
    file: "packages/core/src/sync/deterministic-ids.ts",
    tests: [
      "packages/core/src/sync/sync-core.test.ts",
      "apps/server/src/routes/v1/sync.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/sync/outline-baseline.ts",
    tests: ["packages/core/src/sync/outline-baseline.test.ts"],
    minKillRatePct: 85, tier: "core",
  },
  {
    file: "packages/core/src/view-query.ts",
    tests: ["packages/core/src/property-schema.test.ts"],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 50,
  },
  {
    file: "packages/core/src/property-validation.ts",
    tests: ["packages/core/src/property-schema.test.ts"],
    minKillRatePct: 85, tier: "advisory",
    sampleLimit: 50,
  },
  {
    file: "packages/ade-kit/src/steering.ts",
    tests: ["packages/ade-kit/src/ade-kit.test.ts"],
    minKillRatePct: 85, tier: "advisory",
    sampleLimit: 40,
  },
  // Frontend / Mobile state-machine targets: hardened to the standard >= 85% mutation kill floor.
  {
    file: "packages/core/src/projections/inbox-rules.ts",
    tests: [
      "packages/core/src/projections/projections.test.ts",
      "apps/mobile/src/__tests__/mobile-native-screens-w1.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "apps/mobile/src/storage/credentials.ts",
    tests: ["apps/mobile/src/storage/credentials.test.ts"],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "apps/mobile/src/api/mobile-http-transport.ts",
    tests: [
      "apps/mobile/src/api/mobile-http-transport.test.ts",
      "apps/mobile/src/__tests__/mobile-security-workspace.test.ts",
      "apps/mobile/src/storage/runtime-polyfills.test.ts",
      "apps/mobile/src/__tests__/mobile-core.test.ts",
      "apps/mobile/src/__tests__/mobile-offline-sync.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "apps/web/src/features/mobile-editor/mobile-editor-protocol.ts",
    tests: [
      "apps/web/src/features/mobile-editor/mobile-editor-bridge.test.ts",
      "apps/web/src/features/mobile-editor/useMobileEditorListeners.test.ts",
    ],
    retired: true,
    // Relocated in V3.5 to packages/editor-host/src/bridge-contract.ts; floor stays 85%.
    replacedBy: ["packages/editor-host/src/bridge-contract.ts"],
    minKillRatePct: 85,
  },
  {
    file: "packages/editor-host/src/bridge-contract.ts",
    tests: [
      "packages/editor-host/src/bridge-contract.test.ts",
      "packages/editor-host/src/mobile-editor-bridge.test.ts",
      "packages/editor-host/src/mobile-editor-handshake.test.ts",
      "packages/editor-host/src/useMobileEditorListeners.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
  },
  // Server route/service targets. `apps/server/src/{routes,services}` carried 189 production
  // files with zero mutation coverage (DEF-04), so a PR touching them could run zero mutants and
  // still exit 0. Each floor below is the *measured* kill rate of the current suite rounded down:
  // it is an honest ratchet (only ever increases as tests land), never a blanket 85% that would
  // force a red gate on day one.
  {
    file: "apps/server/src/services/scope-guard.ts",
    tests: [
      "apps/server/src/security/multi-tenant-scope-hardening.test.ts",
      "apps/server/src/security/p1-07-token-trust-scope.test.ts",
      "apps/server/src/permission-matrix.test.ts",
      "apps/server/src/server.test.ts",
    ],
    minKillRatePct: 85, tier: "core",
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/idempotency-service.ts",
    tests: [
      "apps/server/src/services/idempotency-service.test.ts",
      "apps/server/src/security/cors-idempotency-headers.test.ts",
    ],
    minKillRatePct: 70, tier: "advisory",
    sampleLimit: 20,
  },
  {
    file: "apps/server/src/services/task/recurrence.ts",
    tests: [
      "apps/server/src/tasks-recurrence.test.ts",
      "apps/server/src/tasks-calendar-workflows.test.ts",
    ],
    minKillRatePct: 65, tier: "advisory",
    sampleLimit: 20,
  },
  { file: "apps/server/src/services/sync/sync-checksums-service.ts", tests: ["apps/server/src/services/sync/sync-pull-and-checksums.test.ts"], minKillRatePct: 55, tier: "core", sampleLimit: 14 },
  { file: "apps/server/src/routes/validation.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/routes/v1/sync.test.ts"], minKillRatePct: 85, tier: "advisory" },
  { file: "packages/core/src/filter-rules.ts", tests: ["packages/core/src/filter-rules.test.ts"], minKillRatePct: 80, tier: "core", zeroMutantContract: "delegation", sampleLimit: 30 },
  { file: "packages/core/src/filter-rules-pure.ts", tests: ["packages/core/src/filter-rules.test.ts", "packages/core/src/pure-subpaths.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/services/tag-service.ts", tests: ["apps/server/src/services/tag-service.test.ts", "apps/server/src/routes/v1/wave0-routes.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 75, tier: "advisory", sampleLimit: 20 },
  { file: "apps/server/src/services/inbox-feed-service.ts", tests: ["apps/server/src/routes/v1/wave0-inbox-tasks-mcp.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 70, tier: "advisory", sampleLimit: 20 },
  // Retired in V3.3: tag/attachment handlers absorbed into sync-push-workspace-entities.ts and sync-push-comments-links.ts; tag metadata logic is still covered by tag-service.ts.
  { file: "apps/server/src/services/sync/sync-push-tag-attachment.ts", tests: ["apps/server/src/services/sync/wave0-sync.test.ts"], retired: true, replacedBy: ["apps/server/src/services/tag-service.ts"], minKillRatePct: 75, sampleLimit: 20 },
  { file: "apps/server/src/services/sync/protected-fields.ts", tests: ["apps/server/src/services/sync/sync-v3-cutover.test.ts", "apps/server/src/services/sync/sync-push.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 20 },
  { file: "apps/server/src/services/sync/sync-push-open-objects.ts", tests: ["apps/server/src/services/sync/sync-v3-cutover.test.ts", "apps/server/src/services/sync/sync-push.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 20 },
  // Stage B W1 (B2) newly registered protected MCP/route modules.
  { file: "apps/server/src/mcp/handlers/artifacts-admin.ts", tests: ["apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/mcp-v2-architecture.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/handlers/comments.ts", tests: ["apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/comments-context-embed.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/handlers/entities.ts", tests: ["apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/mcp-v2-architecture.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/handlers/work-items.ts", tests: ["apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/mcp-v2-architecture.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/audio-ingest.ts", tests: ["apps/server/src/routes/v1/multipart-input-boundary.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/document-transfer.ts", tests: ["apps/server/src/routes/v1/multipart-input-boundary.test.ts", "apps/server/src/docx-presentation.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/realtime.ts", tests: ["apps/server/src/realtime/sse-hub.test.ts", "apps/server/src/mcp-realtime.test.ts", "apps/server/src/security/realtime-sse-yjs-security.test.ts", "apps/server/src/comments-context-embed.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/ade.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/artifacts.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/index.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/projects.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/tasks.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  // V3.1.1 pipeline-stabilization PR diff: every protected source file with executable AST
  // mutants is registered so `--mutate <changed>` can never run zero mutants and exit 0.
  // Floors below are the measured kill rate of the paired suite rounded down with a one-mutant
  // safety margin for suite-order variance (never relaxed afterwards).
  { file: "apps/server/src/mcp/handlers/ade-wake.ts", tests: ["apps/server/src/mcp/handlers/ade-wake.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 65, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/handlers/core-spaces.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/mcp-v2-architecture.test.ts"], minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/handlers/docs-packs.ts", tests: ["apps/server/src/mcp/docs-packs-handlers.test.ts", "apps/server/src/mcp/tool-command.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 24 },
  { file: "apps/server/src/mcp/handlers/outline-tasks.ts", tests: ["apps/server/src/mcp/write-limits-mcp.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "apps/server/src/mcp/handlers/types.ts", tests: ["apps/server/src/mcp/write-limits-mcp.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/mcp/handlers/tool-command.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/mcp/tool-command.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 87, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/resolvers.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/mcp-v2-architecture.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/mcp/server.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/mcp-v2-architecture.test.ts", "apps/server/src/mcp-realtime.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/static-spa.ts", tests: ["apps/server/src/sidecar-runtime.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 40 },
  { file: "apps/server/src/routes/v1/account.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/security/p1-16-mobile-signout-token-contract.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/admin.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/security/p1-16-mobile-signout-token-contract.test.ts"], minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/attachments.ts", tests: ["apps/server/src/routes/v1/base64-strict-rejection.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/routes/v1/wave0-routes.test.ts", "apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts", "apps/server/src/services/template-and-attachment.test.ts"], minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/briefings.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing/private-gateway.test.ts"], minKillRatePct: 47, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/calendar.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/tasks-recurrence.test.ts", "apps/server/src/calendar-enterprise.test.ts"], minKillRatePct: 53, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/context-packs.ts", tests: ["apps/server/src/routes/routes-core-guards.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/context-pack-render-adhoc.test.ts", "apps/server/src/lib/context-pack-assembler.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/documents.ts", tests: ["apps/server/src/services/document/trash-generation.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/routes/v1/documents-idempotency.test.ts", "apps/server/src/server-dual-engine.test.ts", "apps/server/src/services/document/write-validation.test.ts"], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/ingest-feeds-webhooks.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/graph-digital-garden.test.ts"], minKillRatePct: 53, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/outline.ts", tests: ["apps/server/src/services/search-route.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/security/p1-07-token-trust-scope.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/pdf.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/security/rollback-and-pdf-isolation.test.ts"], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/threads.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/mcp-realtime.test.ts"], minKillRatePct: 29, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/ai-rewrite-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/ai-secret-redaction.test.ts", "apps/server/src/lib/ai-stream.test.ts", "apps/server/src/security/ai-private-egress-tenant-isolation.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/artifact/crud.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/artifact-sandbox.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/attachment-orphan-gc.ts", tests: ["apps/server/src/services/attachment-orphan-gc.test.ts", "apps/server/src/services/attachment-lease-and-orphan-gc.test.ts"], minKillRatePct: 55, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/attachment-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/template-and-attachment.test.ts", "apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts", "apps/server/src/services/sync/sync-infra.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing-scheduler.test.ts", "apps/server/src/services/briefing/private-gateway.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing-scheduler.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/execution.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing-scheduler.test.ts", "apps/server/src/services/briefing/private-gateway.test.ts"], minKillRatePct: 29, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/external-wakeup.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing-scheduler.test.ts", "apps/server/src/services/briefing/private-gateway.test.ts"], minKillRatePct: 29, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/job-ops.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/services/briefing-scheduler.test.ts", "apps/server/src/services/briefing/private-gateway.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/calendar-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/calendar-enterprise.test.ts", "apps/server/src/services/calendar-service-timeout.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/calendar/commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/services/calendar-service-timeout.test.ts", "apps/server/src/services/calendar/commands.test.ts"], minKillRatePct: 44, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/clipper-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/clipper-prepare-commit.test.ts", "apps/server/src/clipper-adapters.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/context-pack-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/context-pack-render-adhoc.test.ts", "apps/server/src/lib/context-pack-assembler.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/create-services.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/server-contracts-and-lifecycle.test.ts", "apps/server/src/service-layer-decomposition.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/create.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/lifecycle.ts", tests: ["apps/server/src/services/document/trash-generation.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 50, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/links-and-promote.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/patch-section.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/revisions.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/trust-and-props.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/types.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 70, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/document/update.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/document/write-validation.test.ts", "apps/server/src/services/document/lifecycle-post-commit.test.ts", "apps/server/src/server-dual-engine.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-comment-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/comments-context-embed.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-link-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/mcp/mcp-handlers-behavior.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts", "apps/server/src/services/import/import-commit-safety.test.ts", "apps/server/src/services/import/commit-atomicity.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/commit/commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts", "apps/server/src/services/import/import-commit-safety.test.ts", "apps/server/src/services/import/commit-atomicity.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/commit/doc-writer.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts", "apps/server/src/services/import/import-commit-safety.test.ts", "apps/server/src/services/import/commit-atomicity.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/commit/scope-preflight.ts", tests: ["apps/server/src/services/import/import-write-limits.test.ts", "apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts", "apps/server/src/services/import/import-commit-safety.test.ts", "apps/server/src/services/import/commit-atomicity.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/ingest-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/graph-digital-garden.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/ingest/commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/graph-digital-garden.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/ingest/feeds.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/graph-digital-garden.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/ingest/webhooks.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/graph-digital-garden.test.ts"], minKillRatePct: 53, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/batch.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/daily.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts", "apps/server/src/scaffold-pending-blocks.test.ts", "apps/server/src/server-dual-engine.test.ts", "apps/server/src/security/scope-daily-mirror-hardening.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/mirrors.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/mutations.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts", "apps/server/src/scaffold-pending-blocks.test.ts", "apps/server/src/server-dual-engine.test.ts", "apps/server/src/security/scope-daily-mirror-hardening.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/node-ops.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/outline/types.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/pdf-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/security/rollback-and-pdf-isolation.test.ts"], minKillRatePct: 55, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/pdf/commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/security/rollback-and-pdf-isolation.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/preferences-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/user-preferences.test.ts", "apps/server/src/services/post-commit-deferral.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/project-helpers.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/project-helpers.test.ts", "apps/server/src/services/project-task-stats-service.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/share-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/public-share-attachment.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/space-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/routes/v1/wave0-routes.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-commands.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts", "apps/server/src/services/sync/wave0-sync.test.ts", "apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/sync-push-inline-refs.test.ts", "apps/server/src/services/sync/sync-v3-cutover.test.ts", "apps/server/src/services/sync/sync-staging-isolation.test.ts"], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-document.ts", tests: ["apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts"], minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-document-merge.ts", tests: ["apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts"], minKillRatePct: 74, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-document-helpers.ts", tests: ["apps/server/src/services/document/trash-generation.test.ts", "apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts"], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-entity-types.ts", tests: ["apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "apps/server/src/services/orama-index-service.ts", tests: ["apps/server/src/services/orama-index-service.test.ts", "apps/server/src/scale-indexing-wake.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 24 },
  { file: "apps/server/src/services/large-doc-worker.ts", tests: ["apps/server/src/services/large-doc-worker.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 24 },
  { file: "apps/server/src/services/fts-index-job-runner.ts", tests: ["apps/server/src/services/fts-index-job-runner.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 24 },
  { file: "apps/server/src/services/sync/sync-push-outline.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts", "apps/server/src/services/sync/wave0-sync.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  {
    file: "apps/server/src/routes/v1/tasks.ts",
    tests: ["apps/server/src/routes/v1/task-delete-contract.test.ts"],
    minKillRatePct: 85, tier: "core",
  },
  {
    file: "apps/server/src/routes/v1/sync.ts",
    tests: ["apps/server/src/routes/v1/sync.test.ts"],
    minKillRatePct: 85, tier: "core",
  },
  { file: "apps/server/src/routes/v1/import-hub.ts", tests: ["apps/server/src/routes/v1/import-hub.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  {
    file: "apps/server/src/services/sync/sync-blob-io.ts",
    tests: [
      "apps/server/src/services/sync/sync-blob-store-quota.test.ts",
      "apps/server/src/services/sync/sync-infra.test.ts",
    ],
    minKillRatePct: 85, tier: "core", sampleLimit: 8,
  },
  {
    file: "apps/server/src/services/sync/sync-blob-store.ts",
    tests: [
      "apps/server/src/services/sync/sync-infra.test.ts",
      "apps/server/src/services/sync/sync-blob-store-quota.test.ts",
    ],
    minKillRatePct: 85, tier: "core", sampleLimit: 8,
  },
  { file: "apps/server/src/services/sync/protocol-mismatch.ts", tests: ["apps/server/src/routes/v1/sync.test.ts", "apps/server/src/services/sync/sync-pull-and-checksums.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/sync/sync-push-pipeline.test.ts", "apps/server/src/services/sync/sync-push-integrity.test.ts", "apps/server/src/services/sync/wave0-sync.test.ts", "apps/server/src/services/sync/sync-push-post-commit.test.ts"], minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  {
    file: "apps/server/src/services/sync/sync-push-staged-auth.ts",
    tests: [
      "apps/server/src/services/sync/sync-staging-isolation.test.ts",
      "apps/server/src/services/sync/sync-push-pipeline.test.ts",
    ],
    minKillRatePct: 85, tier: "core", sampleLimit: 8,
  },
  { file: "apps/server/src/services/task/batch-reschedule.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/tasks-recurrence.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/task/delegation.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/tasks-recurrence.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/task/mutations.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/tasks-recurrence.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/task/types.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/tasks-recurrence.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/template-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/services/template-and-attachment.test.ts", "apps/server/src/template-input-validation.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/thread-binding-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/token-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/p1-16-mobile-signout-token-contract.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts"], minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/wake-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/binding-ops.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/bridges.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/claim.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/decision-ops.ts", tests: ["apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/delivery.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/enqueue.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/sessions.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts", "apps/server/src/security/thread-binding-wake-ownership.test.ts"], minKillRatePct: 74, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/wake/sweep.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/services/wake/wake-loop-and-cancel.test.ts"], minKillRatePct: 44, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/workspace-health-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts", "apps/server/src/security/server-csrf-startup-hardening.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/wake-routing.test.ts", "apps/server/src/tasks-sync-engine.test.ts", "apps/server/src/briefing-jobs.test.ts", "apps/server/src/import-pdf-ingest-mirror.test.ts", "apps/server/src/services/domain-edge-cases.test.ts", "apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/workspace-saas-service.ts", tests: ["apps/server/src/server.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts", "apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/server-contracts-and-lifecycle.test.ts"], minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/kernel.ts", tests: ["packages/db/src/repositories/sqlite/entity-kernel.test.ts", "packages/db/src/repositories/sqlite/transaction-and-fts-resilience.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 87, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/document-ops.ts", tests: ["packages/db/src/repositories/sqlite/document-outline-cascade.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts", "apps/server/src/tasks-sync-engine.test.ts"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/transaction.ts", tests: ["packages/db/src/repositories/sqlite/transaction-and-fts-resilience.test.ts", "packages/db/src/repositories/sqlite/tx-concurrency-fuzz.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  // V3.2 open-objects / blob-decoupling PR diff. Every new protected module is registered with
  // the standard >= 85% floor; floors below are the measured kill rate of the paired suite, never
  // a blanket exemption.
  { file: "apps/server/src/mcp/handlers/objects.ts", tests: ["apps/server/src/mcp/mcp-handlers-behavior.test.ts", "apps/server/src/open-object-zero-kernel-proof.test.ts", "apps/server/src/mcp/objects.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/public-view-renderer.ts", tests: ["apps/server/src/security/public-share-attachment.test.ts", "apps/server/src/services/v32-w3a-security.test.ts"], minKillRatePct: 25, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/attachment-binding-auth.ts", tests: ["apps/server/src/services/attachment-binding-auth.test.ts", "apps/server/src/security/public-share-attachment.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/blob-workspace-lock.ts", tests: ["apps/server/src/services/blob-workspace-lock.test.ts", "apps/server/src/open-object-zero-kernel-proof.test.ts", "apps/server/src/services/export-workspace-attachments.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/blob/derivative-commands.ts", tests: ["apps/server/src/services/blob/processor-registry.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/blob/processor-registry.ts", tests: ["apps/server/src/services/blob/processor-registry.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/blob/processor-types.ts", tests: ["apps/server/src/services/blob/processor-registry.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/export/standalone-objects.ts", tests: ["apps/server/src/services/export/standalone-objects.test.ts", "apps/server/src/services/export-workspace-attachments.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/commit/standalone-objects.ts", tests: ["apps/server/src/services/import/standalone-object-zip-roundtrip.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts", "apps/server/src/export-import-hardening.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/standalone-object-zip.ts", tests: ["apps/server/src/services/import/standalone-object-zip-roundtrip.test.ts", "apps/server/src/services/import/import-command-pipeline.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/inline-blob-refs.ts", tests: ["apps/server/src/services/inline-blob-refs.test.ts", "apps/server/src/services/object/object-service.test.ts", "apps/server/src/open-object-zero-kernel-proof.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/object/object-service.ts", tests: ["apps/server/src/services/object/object-service.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/object/object-type-service.ts", tests: ["apps/server/src/services/object/object-service.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/public-attachment-binding.ts", tests: ["apps/server/src/services/public-attachment-binding.test.ts", "apps/server/src/security/public-share-attachment.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-inline-refs.ts", tests: ["apps/server/src/services/sync/sync-push-inline-refs.test.ts", "apps/server/src/services/sync/sync-push.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/open-objects/blob-refs.ts", tests: ["packages/core/src/open-objects/contracts.test.ts", "packages/core/src/open-objects/contracts.property.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/open-objects/json-schema.ts", tests: ["packages/core/src/open-objects/contracts.test.ts", "packages/core/src/open-objects/contracts.property.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/open-objects/types.ts", tests: ["packages/core/src/open-objects/contracts.test.ts", "packages/core/src/open-objects/contracts.property.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/attachment-claim.ts", tests: ["packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/inline-blob-refs.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/object-types-seed.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/objects-root.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/blob/attachment-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts", "packages/db/src/repositories/sqlite/rag-and-attachment.test.ts", "apps/server/src/services/attachment-lease-and-orphan-gc.test.ts", "apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts", "apps/server/src/open-object-zero-kernel-proof.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/blob/entity-attachment-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts", "packages/db/src/repositories/sqlite/rag-and-attachment.test.ts", "apps/server/src/routes/v1/attachment-orphans-p1-15.test.ts", "apps/server/src/open-object-zero-kernel-proof.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/object-ops.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/object-type-ops.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/resources/objects.ts", tests: ["packages/sdk/src/resources/objects.test.ts"], minKillRatePct: 85, tier: "advisory", zeroMutantContract: "delegation", sampleLimit: 8 },
  // V3.2 open-objects / blob-decoupling PR diff: previously unregistered protected modules
  // touched only for cascaded type alignment. Each floor is the measured kill rate of the
  // paired suite rounded down (honest ratchet: only ever increases as tests land).
  { file: "apps/server/src/mcp/projections-docs.ts", tests: ["apps/server/src/mcp/drift-guard.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/realtime/entity-events.ts", tests: ["apps/server/src/realtime/entity-events.test.ts"], minKillRatePct: 75, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/realtime/scope-filter.ts", tests: ["apps/server/src/realtime/sse-hub.test.ts"], minKillRatePct: 45, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/api-v1.ts", tests: ["apps/server/src/routes/routes-core-guards.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/routes/v1/entities.ts", tests: ["apps/server/src/routes/routes-core-guards.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/ask/retrieval.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/ask/scope-narrowing.ts", tests: ["apps/server/src/services/ask/scope-narrowing.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/audit-service.ts", tests: ["apps/server/src/services/audit-rollback/entity-rollback-and-batch.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/evidence.ts", tests: ["apps/server/src/services/briefing-scheduler.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/briefing/schedule.ts", tests: ["apps/server/src/services/briefing-scheduler.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-property-schema-service.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-query-helpers.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-schema-discover.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/entity-target-auth.ts", tests: ["apps/server/src/services/entity-target-auth.test.ts", "apps/server/src/services/sync/sync-infra.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/export-service.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/graph-service.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/bundle.ts", tests: ["apps/server/src/services/import/import-command-pipeline.test.ts"], minKillRatePct: 50, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/import/commit/attachments.ts", tests: ["apps/server/src/services/import/import-command-pipeline.test.ts"], minKillRatePct: 25, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/ingest/audio.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/public-site-service.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/saved-view-service.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/semantic/orama-schema.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/semantic/search-exec.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/semantic/search-helpers.ts", tests: ["apps/server/src/server.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/pull/scope.ts", tests: ["apps/server/src/services/sync/pull/scope-tombstone.test.ts"], minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-comments-links.ts", tests: ["apps/server/src/services/sync/sync-push.test.ts"], minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-outline-ops.ts", tests: ["apps/server/src/services/sync/sync-push.test.ts", "apps/server/src/services/sync/wave0-sync.test.ts"], minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-outline-helpers.ts", tests: ["apps/server/src/services/sync/sync-push-outline-helpers.test.ts", "apps/server/src/services/sync/sync-v3-write-limits.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-tasks.ts", tests: ["apps/server/src/services/sync/sync-push.test.ts"], minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/ai.ts", tests: ["packages/core/src/context-pack-chunking.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/chunking.ts", tests: ["packages/core/src/guidance.test.ts", "packages/core/src/sync/sync-core.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/ids-pure.ts", tests: ["packages/core/src/entity-registry.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/ids.ts", tests: ["packages/core/src/foundation.test.ts", "packages/core/src/governance.test.ts"], minKillRatePct: 100, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tool-builder.ts", tests: ["packages/core/src/mcp/tool-builder-and-schemas.test.ts", "packages/core/src/governance.test.ts", "packages/core/src/foundation.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tool-filter.ts", tests: ["packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 87, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/comments.ts", tests: ["packages/core/src/mcp/tool-builder-and-schemas.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/mcp/tools/entities.ts", tests: ["packages/core/src/mcp/tool-builder-and-schemas.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 65, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/projections/search-merge.ts", tests: ["packages/core/src/projections/projections.test.ts"], minKillRatePct: 50, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/property-index.ts", tests: ["packages/core/src/property-schema.test.ts"], minKillRatePct: 87, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/types/entity-comment.ts", tests: ["packages/core/src/markdown.test.ts", "packages/core/src/foundation.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/types/entity-link.ts", tests: ["packages/core/src/markdown.test.ts", "packages/core/src/foundation.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/types/export.ts", tests: ["packages/core/src/markdown.test.ts", "packages/core/src/foundation.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/types/property-schema.ts", tests: ["packages/core/src/foundation.test.ts", "packages/core/src/governance.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/core/src/wake.ts", tests: ["packages/core/src/wake.test.ts"], minKillRatePct: 100, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/migrations-inline.ts", tests: ["packages/db/src/migrations-inline.test.ts", "packages/db/src/migrations-fts5.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/fts.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/links.ts", tests: ["packages/db/src/repositories/sqlite/links-helpers.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 57, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/space-migrate.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/helpers/tags.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], retired: true, replacedBy: ["packages/db/src/repositories/sqlite/stores/object/tag-helpers.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/mappers/assets.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/revision-retention.test.ts"], minKillRatePct: 50, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/mappers/automation.ts", tests: ["packages/db/src/sqlite-repository.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/mappers/documents.ts", tests: ["packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts", "packages/db/src/repositories/sqlite/scope-pushdown-and-storage.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/mappers/entities.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/revision-retention.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/mappers/wake.ts", tests: ["packages/db/src/repositories/sqlite/scope-pushdown-and-storage.test.ts", "packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/batch-targets.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 75, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/briefing.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/entity-comment.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/entity-link.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/entity-property.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/entity-tag.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 25, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/saved-view.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/sync-tracker-lookups.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], retired: true, replacedBy: ["packages/db/src/repositories/sqlite/sync-tracker-lookups.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/sync-tracker.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/tag-doc-mutation.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/tag-helpers.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts", "packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts", "packages/db/src/migrations-fts5.test.ts", "packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/entity-kernel.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/thread-binding.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/wake-claims.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/wake-events.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/object/wake.ts", tests: ["packages/db/src/repositories/sqlite/stores/object/object-store.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/document-create.ts", tests: ["packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/document-helpers.ts", tests: ["packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/document-lifecycle.ts", tests: ["apps/server/src/services/document/trash-generation.test.ts", "packages/db/src/repositories/sqlite/document-outline-cascade.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/outline-helpers.ts", tests: ["packages/db/src/repositories/sqlite/document-outline-cascade.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/prose-tree/outline-lifecycle.ts", tests: ["packages/db/src/repositories/sqlite/document-outline-cascade.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/search-rag/rag-index-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/search-rag/search-fts-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/sync-audit/storage-stats-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/work/project-ops.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/guidance-doc.ts", tests: ["packages/db/src/repositories/sqlite/stores/workspace-auth/guidance-and-templates.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/space-ops.ts", tests: ["packages/db/src/repositories/sqlite/stores/workspace-auth/space-ops.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts", "packages/db/src/repositories/sqlite/attachment-lease-gc.test.ts"], minKillRatePct: 65, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/workspace-templates-ops.ts", tests: ["packages/db/src/repositories/sqlite/stores/workspace-auth/guidance-and-templates.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/workspace-membership-ops.ts", tests: ["packages/db/src/repositories/sqlite/workspace-saas.test.ts"], minKillRatePct: 87, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-hydrate-core.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 50, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-hydrate-documents.ts", tests: ["packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-hydrate-metadata.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts"], minKillRatePct: 25, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-hydrate-scope.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/blob-store-objects.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-hydrate-work.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-tracker-lookups.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts"], minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/sync-tracker.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/p1-08-tag-sync-index.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/task-tree.ts", tests: ["packages/db/src/tasks-repository.test.ts"], minKillRatePct: 100, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/seed.ts", tests: ["packages/db/src/document-seed-identity.test.ts", "packages/db/src/sqlite-repository.test.ts"], minKillRatePct: 75, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/property-index.ts", tests: ["packages/sdk/src/property-index.test.ts"], minKillRatePct: 50, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/query-invalidations.ts", tests: ["packages/sdk/src/wave0-sdk.test.ts", "packages/sdk/src/react/invalidation-symmetry.test.ts"], minKillRatePct: 20, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/query-keys.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/mutations/entities.ts", tests: ["packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/attachments-artifacts.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx", "packages/sdk/src/react/react.test.ts"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/entities.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/unified-search.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/realtime.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-cache-sync.ts", tests: ["packages/sdk/src/react/replica/replica-tasks.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-entity-readers.ts", tests: ["packages/sdk/src/react/replica/replica-entity-readers.test.ts", "packages/sdk/src/react/replica/replica-tasks.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sdk/src/react/replica/replica-reader-primitives.ts", tests: ["packages/sdk/src/react/replica/replica-tasks.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-entity-comments.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/resources/admin.ts", tests: ["packages/sdk/src/resources/admin.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/alias-rewriter-helpers.ts", tests: ["packages/sync-engine/src/core/alias-rewriter-helpers.test.ts", "packages/sync-engine/src/core/wave0-sync.test.ts"], minKillRatePct: 55, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/dependency-graph-helpers.ts", tests: ["packages/sync-engine/src/core/wave0-sync.test.ts", "packages/sync-engine/src/core/partitioner-depgraph.test.ts"], minKillRatePct: 50, tier: "core", sampleLimit: 8 },
  // V3.3 new and core rewritten Sync V3 & unified query compiler modules (>= 75-85% floor)
  { file: "packages/core/src/query/operator-matrix.ts", tests: V33_CORE_QUERY_AST_TESTS, minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "packages/core/src/query/ast.ts", tests: V33_CORE_QUERY_AST_TESTS, minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "packages/core/src/query/compiler-clauses.ts", tests: V33_CORE_QUERY_COMPILER_TESTS, minKillRatePct: 80, tier: "core", sampleLimit: 40 },
  { file: "packages/core/src/query/compiler.ts", tests: V33_CORE_QUERY_COMPILER_TESTS, minKillRatePct: 75, tier: "core", sampleLimit: 40 },
  { file: "packages/core/src/sync/protected-fields.ts", tests: V33_CORE_SYNC_CONTRACTS_TESTS, minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "packages/core/src/sync/schemas-ops.ts", tests: V33_CORE_SYNC_CONTRACTS_TESTS, minKillRatePct: 82, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/core/protocol-mismatch-guard.ts", tests: ["packages/sync-engine/src/core/protocol-mismatch-guard.test.ts", "packages/sync-engine/src/core/engine-protocol-invariants.test.ts", "packages/sync-engine/src/core/engine-v3-semantics.test.ts"], minKillRatePct: 75, tier: "core", sampleLimit: 40 },
  {
    file: "packages/sync-engine/src/core/local-codecs.ts",
    tests: [
      "packages/sync-engine/src/core/local-codecs.test.ts",
      "packages/sync-engine/src/sqlite/sqlite-stores-unit.test.ts",
      "packages/sync-engine/src/browser/browser-tab-rpc-validation.test.ts",
    ],
    minKillRatePct: 85,
    tier: "core",
  },
  { file: "packages/sync-engine/src/core/memory-query-evaluator.ts", tests: ["packages/sync-engine/src/core/memory-query-evaluator.test.ts", "apps/server/src/query-compiler-golden-parity.test.ts"], minKillRatePct: 77, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/sqlite/property-index.ts", tests: ["packages/sync-engine/src/sqlite/property-index.test.ts", "packages/sync-engine/src/sqlite/sqlite-adapter.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 40 },
  // V3.3 remaining touched existing protected modules (honest measured floors)
  { file: "packages/core/src/sync/protocol.ts", tests: V33_CORE_SYNC_TESTS, minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/core/src/sync/hash.ts", tests: ["packages/core/src/sync/sync-core.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "packages/core/src/sync/schemas.ts", tests: ["packages/core/src/sync/schemas-bounds.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/stores/sync-audit/sync-ops.ts", tests: ["packages/db/src/repositories/sqlite/sync-engine.test.ts", "packages/db/src/repositories/sqlite/sync-tracker-tombstone.test.ts", "packages/db/src/repositories/sqlite/scope-pushdown-and-storage.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/task-queries.ts", tests: V33_DB_TASK_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/db/src/repositories/sqlite/task-query-conditions.ts", tests: V33_DB_TASK_TESTS, minKillRatePct: 49, tier: "advisory", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/pull/bootstrap.ts", tests: ["apps/server/src/services/sync/sync-pull-pagination.test.ts", "apps/server/src/services/sync/sync-v3-cutover.test.ts"], minKillRatePct: 58, tier: "core" },
  { file: "apps/server/src/services/sync/pull/cvr.ts", tests: V33_SERVER_PULL_TESTS, minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/pull/delta.ts", tests: V33_SERVER_PULL_TESTS, minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/pull/helpers.ts", tests: ["apps/server/src/services/sync/pull/keyset-pagination.test.ts", "apps/server/src/services/sync/sync-pull-pagination.test.ts"], minKillRatePct: 71, tier: "core" },
  { file: "apps/server/src/services/sync/pull/types.ts", tests: ["apps/server/src/services/sync/pull/keyset-pagination.test.ts", "apps/server/src/services/sync/pull/scope-tombstone.test.ts"], minKillRatePct: 70, tier: "core" },
  { file: "apps/server/src/services/sync/sync-pull-service.ts", tests: V33_SERVER_PULL_TESTS, minKillRatePct: 74, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-alias-lookup.ts", tests: ["apps/server/src/services/sync/sync-push-alias-lookup.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-alias-rewrite.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-aliases.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-entities.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 85, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-entity-kernel.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-pdf-entities.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-work-items.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/sync/sync-push-workspace-entities.ts", tests: V33_SERVER_PUSH_TESTS, minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "apps/server/src/services/view-query-service.ts", tests: ["apps/server/src/routes/v1/views.test.ts", "apps/server/src/property-schema-views.test.ts", "apps/server/src/query-compiler-golden-parity.test.ts"], minKillRatePct: 25, tier: "advisory" },
  { file: "packages/sdk/src/entity-invalidation-dispatch.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/invalidation-symmetry.test.ts", "packages/sdk/src/wave0-sdk.test.ts"], minKillRatePct: 33, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-hydrate-invalidations.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate-invalidations.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 37, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-readers.ts", tests: ["packages/sdk/src/react/replica/replica-readers.test.ts", "packages/sdk/src/react/replica/replica-tasks.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/sync/local-first-entities.test.tsx", "packages/sdk/src/react/sync/document-sync-status.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sdk/src/react/sync-provider.tsx", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 87, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/document-sync-status.ts", tests: ["packages/sdk/src/react/sync/document-sync-status.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-daily.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-document-meta.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-documents.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-entity-links.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-entity-properties.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-outline.ts", tests: ["packages/sdk/src/react/sync/local-first-outline.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-projects.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 24, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-spaces.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-tasks.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/local-first-workflows.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/pending-create.ts", tests: ["packages/sdk/src/react/sync/local-first-entities.test.tsx"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/sync/sync-hook-helpers.ts", tests: [...V33_SDK_SYNC_TESTS, "packages/sdk/src/react/sync/local-first-outline.test.ts"], minKillRatePct: 12, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sdk/src/react/sync/sync-engine-store.ts", tests: V33_SDK_SYNC_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/alias-rewriter-ops.ts", tests: ["packages/sync-engine/src/core/alias-rewriter-ops.test.ts"], minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/alias-rewriter.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 75, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/attachment-gc.ts", tests: ["packages/sync-engine/src/core/attachment-eviction.test.ts", "packages/sync-engine/src/core/attachment-gc.test.ts", "packages/sync-engine/src/core/attachment-recovery.test.ts", "packages/sync-engine/src/core/engine-v3-semantics.test.ts", "packages/sync-engine/src/core/engine.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/sync-engine/src/core/attachment-refs.ts", tests: ["packages/sync-engine/src/core/attachment-refs.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/compactor-merge.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/compactor.ts", tests: ["packages/sync-engine/src/core/compactor-unit.test.ts", ...V33_SE_CONFLICT_TESTS], minKillRatePct: 80, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/core/conflict-duplicate-projection.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/conflict-resolution-helpers.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-baselines.ts", tests: ["packages/sync-engine/src/core/engine-baselines-unit.test.ts", "packages/sync-engine/src/core/projection-parity.test.ts", ...V33_SE_ENGINE_TESTS], minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/core/engine-bootstrap.ts", tests: V33_SE_ENGINE_TESTS, minKillRatePct: 24, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-checksum-phase.ts", tests: V33_SE_ENGINE_TESTS, minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-conflict-resolver.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 12, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-dead-letters.ts", tests: ["packages/sync-engine/src/core/dead-letter-recovery.test.ts", ...V33_SE_ENGINE_TESTS], minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-drafts.ts", tests: ["packages/sync-engine/src/core/engine-unit.test.ts", ...V33_SE_ENGINE_TESTS], minKillRatePct: 80, tier: "core" },
  { file: "packages/sync-engine/src/core/engine-helpers.ts", tests: ["packages/sync-engine/src/core/engine-helpers-unit.test.ts", "packages/sync-engine/src/core/projection-parity.test.ts", ...V33_SE_ENGINE_TESTS], minKillRatePct: 80, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/core/engine-lifecycle.ts", tests: ["packages/sync-engine/src/core/engine-lifecycle-unit.test.ts", ...V33_SE_ENGINE_TESTS], minKillRatePct: 80, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/core/engine-pull-apply.ts", tests: V33_SE_ENGINE_TESTS, minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-pull-phase.ts", tests: V33_SE_ENGINE_TESTS, minKillRatePct: 62, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/engine-push-phase.ts", tests: ["packages/sync-engine/src/core/engine-baselines-unit.test.ts", "packages/sync-engine/src/core/engine.test.ts", "packages/sync-engine/src/core/engine-v3-semantics.test.ts", "packages/sync-engine/src/core/engine-protocol-invariants.test.ts", "packages/sync-engine/src/core/settlement-budgets.test.ts", "packages/sync-engine/src/core/projection-parity.test.ts"], minKillRatePct: 55, tier: "core" },
  { file: "packages/sync-engine/src/core/engine-push-wire.ts", tests: ["packages/sync-engine/src/core/engine-unit.test.ts", ...V33_SE_ENGINE_TESTS, "packages/sync-engine/src/core/attachment-eviction.test.ts", "packages/sync-engine/src/core/settlement-budgets.test.ts"], minKillRatePct: 80, tier: "core" },
  { file: "packages/sync-engine/src/core/engine.ts", tests: ["packages/sync-engine/src/core/engine-unit.test.ts", "packages/sync-engine/src/core/projection-parity.test.ts"], minKillRatePct: 80, tier: "core" },
  { file: "packages/sync-engine/src/core/memory-outbox-store.ts", tests: ["packages/sync-engine/src/core/engine.test.ts", "packages/sync-engine/src/core/engine-v3-semantics.test.ts", "packages/sync-engine/src/core/outbox-summaries-retention.test.ts"], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/memory-replica-store.ts", tests: ["packages/sync-engine/src/core/engine.test.ts", "packages/sync-engine/src/core/engine-v3-semantics.test.ts", "packages/sync-engine/src/core/replica-consistency.test.ts"], minKillRatePct: 74, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/rebase-merge.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/rebase-outbox.ts", tests: ["packages/sync-engine/src/core/rebase-outbox.test.ts", ...V33_SE_CONFLICT_TESTS], minKillRatePct: 49, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/rebase-replica.ts", tests: ["packages/sync-engine/src/core/rebase-replica.test.ts", "packages/sync-engine/src/core/projection-parity.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/rebase.ts", tests: V33_SE_CONFLICT_TESTS, minKillRatePct: 37, tier: "core", sampleLimit: 8 },
  { file: "packages/sync-engine/src/core/sdk-transport.ts", tests: ["packages/sync-engine/src/core/sdk-transport.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 8 },
  // Retired in V3.4b Wave 2B: Dexie / IDB adapters physically deleted after Web SQLite cutover.
  { file: "packages/sync-engine/src/idb/namespace-registry.ts", tests: V34B_SE_BROWSER_TESTS, retired: true, minKillRatePct: 24, sampleLimit: 8 },
  { file: "packages/sync-engine/src/idb/outbox-db.ts", tests: V34B_SE_BROWSER_TESTS, retired: true, minKillRatePct: 62, sampleLimit: 8 },
  { file: "packages/sync-engine/src/idb/outbox-schema.ts", tests: V34B_SE_BROWSER_TESTS, retired: true, minKillRatePct: 0, sampleLimit: 8 },
  { file: "packages/sync-engine/src/idb/replica-db.ts", tests: V34B_SE_BROWSER_TESTS, retired: true, minKillRatePct: 74, sampleLimit: 8 },
  { file: "packages/sync-engine/src/idb/replica-helpers.ts", tests: V34B_SE_BROWSER_TESTS, retired: true, minKillRatePct: 12, sampleLimit: 8 },
  { file: "packages/sync-engine/src/sqlite/fts-search.ts", tests: V33_SE_SQLITE_TESTS, minKillRatePct: 62, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sync-engine/src/sqlite/outbox-mappers.ts", tests: ["packages/sync-engine/src/sqlite/sqlite-stores-unit.test.ts", ...V33_SE_SQLITE_TESTS], minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/sqlite/outbox-store.ts", tests: ["packages/sync-engine/src/sqlite/sqlite-stores-unit.test.ts", ...V33_SE_SQLITE_TESTS, "packages/sync-engine/src/core/outbox-summaries-retention.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/sqlite/replica-cascade.ts", tests: V33_SE_SQLITE_TESTS, minKillRatePct: 71, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sync-engine/src/sqlite/replica-mappers.ts", tests: V33_SE_SQLITE_TESTS, minKillRatePct: 12, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sync-engine/src/sqlite/replica-store.ts", tests: ["packages/sync-engine/src/sqlite/sqlite-stores-unit.test.ts", ...V33_SE_SQLITE_TESTS], minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/sqlite/schema.ts", tests: [...V33_SE_SQLITE_TESTS, "packages/sync-engine/src/browser/browser-storage.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  // V3.4b new & cutover modules (>= 80% kill rate)
  { file: "packages/sync-engine/src/sqlite/outbox-dedup.ts", tests: ["packages/sync-engine/src/sqlite/outbox-spillover.test.ts", "packages/sync-engine/src/browser/browser-storage.test.ts"], minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/sqlite/outbox-sql.ts", tests: ["packages/sync-engine/src/sqlite/outbox-spillover.test.ts", "packages/sync-engine/src/sqlite/sqlite-adapter.test.ts"], minKillRatePct: 80, tier: "advisory", zeroMutantContract: "sql-binding" },
  { file: "packages/sync-engine/src/core/engine-cycle.ts", tests: [...V33_SE_ENGINE_TESTS, "packages/sync-engine/src/core/attachment-eviction.test.ts"], minKillRatePct: 80, tier: "core" },
  { file: "packages/sync-engine/src/core/quota.ts", tests: ["packages/sync-engine/src/core/quota-degradation.test.ts"], minKillRatePct: 80, tier: "core", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/browser-sqlite-executor.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/browser/browser-tab-rpc.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/leader-elector.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/namespace-registry.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/opfs-blob-storage.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/quota.ts", tests: [...V34B_SE_BROWSER_TESTS, "packages/sync-engine/src/core/quota-degradation.test.ts"], minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/browser/wa-sqlite-backend.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sync-engine/src/browser/wa-sqlite-worker.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sync-engine/src/browser/worker-protocol.ts", tests: V34B_SE_BROWSER_TESTS, minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sdk/src/react/replica/replica-ast-query.ts", tests: ["packages/sdk/src/react/replica/replica-tasks.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 80, tier: "advisory" },
  { file: "packages/sdk/src/react/replica/replica-tasks.ts", tests: ["packages/sdk/src/react/replica/replica-tasks.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sdk/src/react/replica/replica-hydrate.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/replica/replica-hydrate-invalidations.test.ts", "packages/sdk/src/react/replica/replica-hydrate-outline.test.ts", "packages/sdk/src/react/replica/replica-hydrate-delta.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 40 },
  { file: "packages/sdk/src/errors.ts", tests: ["packages/sdk/src/errors.test.ts"], minKillRatePct: 85, tier: "advisory" },
  { file: "packages/core/src/errors.ts", tests: ["packages/core/src/errors.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  { file: "apps/server/src/mcp/errors.ts", tests: ["apps/server/src/mcp/errors.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  {
    file: "packages/sdk/src/controllers/session-lifecycle-escape.ts",
    tests: ["packages/sdk/src/controllers/session-lifecycle.test.ts"],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "packages/sdk/src/controllers/session-lifecycle.ts",
    tests: ["packages/sdk/src/controllers/session-lifecycle.test.ts"],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "packages/sdk/src/controllers/draft-safety.ts",
    tests: ["packages/sdk/src/controllers/draft-safety.test.ts"],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "packages/sdk/src/controllers/object-replica.ts",
    tests: ["packages/sdk/src/controllers/object-replica.test.ts"],
    minKillRatePct: 85, tier: "advisory",
  },
  {
    file: "apps/web/src/features/shell/new-doc-offline-queue.ts",
    tests: [
      "apps/web/src/features/shell/new-doc-offline-queue.test.ts",
      "apps/web/src/features/shell/new-doc-draft.test.ts",
    ],
    minKillRatePct: 85, tier: "advisory",
    sampleLimit: 40,
  },
  // Isomorphic Web x Mobile Perf W1-W4: every new/modified protected source with executable AST
  // mutants is registered with its honest measured kill floor (ratchet only tightens from here).
  { file: "apps/server/src/routes/v1/bootstrap.ts", tests: ["apps/server/src/routes/v1/session-boot.test.ts", "apps/server/src/permission-matrix.test.ts", "apps/server/src/sidecar-runtime.test.ts", "apps/server/src/server.test.ts"], minKillRatePct: 30, tier: "core", sampleLimit: 20 },
  { file: "packages/sdk/src/controllers/sync-runtime-coordinator.ts", tests: ["packages/sdk/src/controllers/sync-runtime-coordinator.test.ts"], minKillRatePct: 45, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sdk/src/react/replica/replica-fallback.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 50, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sync-engine/src/sqlite/tx.ts", tests: ["packages/sync-engine/src/sqlite/tx.test.ts", "packages/sync-engine/src/sqlite/sqlite-adapter.test.ts"], minKillRatePct: 35, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sdk/src/react/replica/synced-entity-registry.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/replica/replica-hydrate-delta.test.ts", "packages/sdk/src/react/replica/replica-hydrate-invalidations.test.ts", "packages/sdk/src/react/replica/replica-fallback.test.tsx"], minKillRatePct: 25, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sdk/src/react/replica/replica-hydrate-active-collections.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/replica/replica-hydrate-delta.test.ts", "packages/sdk/src/react/replica/perf-budget-regressions.test.tsx"], minKillRatePct: 45, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sdk/src/react/queries/unified-search-executors.ts", tests: ["packages/sdk/src/react/queries/unified-search.test.tsx"], minKillRatePct: 35, tier: "advisory", sampleLimit: 20 },
  { file: "packages/sdk/src/resources/bootstrap.ts", tests: ["packages/sdk/src/resources/workspaces-and-transport.test.ts"], minKillRatePct: 80, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/preferences-sync.ts", tests: ["packages/sdk/src/react/react.test.ts", "packages/sdk/src/react/sync-provider.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-document-readers.ts", tests: ["packages/sdk/src/react/replica/replica-readers.test.ts", "packages/sdk/src/react/replica/replica-hydrate.test.ts"], minKillRatePct: 30, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-hydrate-lists.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/replica/replica-hydrate-delta.test.ts"], minKillRatePct: 85, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/replica/replica-inbox-feed-sync.ts", tests: ["packages/sdk/src/react/replica/replica-hydrate.test.ts", "packages/sdk/src/react/replica/replica-hydrate-delta.test.ts"], minKillRatePct: 10, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/documents.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 20, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/infinite-documents.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 10, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/infinite-tasks.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 20, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/outline-tasks.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/projects.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/query-helpers.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 20, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/tasks.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/workflows.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/queries/workspace.ts", tests: ["packages/sdk/src/react/replica/replica-fallback.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 0, tier: "advisory", sampleLimit: 8 },
  { file: "packages/sdk/src/react/mutations/mutation-helpers.ts", tests: ["packages/sdk/src/react/mutations/mutation-helpers.test.tsx", "packages/sdk/src/react/shared-hooks.test.tsx"], minKillRatePct: 50, tier: "advisory", sampleLimit: 20 },
  { file: "apps/server/src/routes/v1/spaces.ts", tests: ["apps/server/src/template-input-validation.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 20, tier: "core", zeroMutantContract: "delegation", sampleLimit: 8 },
  { file: "packages/core/src/sync/budgets.ts", tests: ["packages/core/src/sync/budgets.test.ts", "packages/sync-engine/src/core/partitioner-depgraph.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/sync/settlement.ts", tests: ["packages/core/src/sync/budgets.test.ts", "packages/sync-engine/src/core/settlement-budgets.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/sync/utf8.ts", tests: ["packages/core/src/sync/utf8.test.ts", "packages/core/src/sync/budgets.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/search.ts", tests: ["apps/server/src/services/search-route.test.ts", "apps/server/src/services/semantic/embedding-timeout.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/tools/docs-read.ts", tests: ["apps/server/src/mcp/docs-packs-handlers.test.ts", "apps/server/src/mcp/drift-guard.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/tools/admin.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/tools/core.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/tools/docs-write.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts", "apps/server/src/mcp/drift-guard.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/mcp/toolsets.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/mcp/domain-drift.test.ts", "apps/server/src/mcp/drift-guard.test.ts", "apps/server/src/mcp-v2-architecture.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/sync/op-metadata.ts", tests: ["packages/core/src/sync/op-metadata.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/query/bound-cursor.ts", tests: ["packages/core/src/query/bound-cursor.test.ts", "packages/db/src/repositories/sqlite/b7a-pagination.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 40 },
  // Stage D D1e: register the 3 previously unprotected protected-prefix targets at the full 85% new-core floor.
  { file: "apps/server/src/application/sqlite-close.ts", tests: ["apps/server/src/application/sqlite-close.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/auth/origin-policy.ts", tests: ["apps/server/src/auth/origin-policy-and-guard.test.ts", "apps/server/src/auth/origin-policy-parity.test.ts", "apps/server/src/cors.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/ai-config-ops.ts", tests: ["packages/db/src/sqlite-repository.test.ts"], minKillRatePct: 85, tier: "core" },
  // Slice 5D-1: 14 P0 previously unprotected security/auth/scope/merge/blob/route targets (>= 85% new-core floor).
  { file: "apps/server/src/auth/better-auth.ts", tests: ["apps/server/src/auth-startup.test.ts", "apps/server/src/auth/embed-ticket.test.ts", "apps/server/src/services/v1-domain-security.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/auth/principal-resolver.ts", tests: ["apps/server/src/auth/principal-resolver.test.ts", "apps/server/src/auth/embed-ticket.test.ts", "apps/server/src/services/briefing/scheduler-principal.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/auth/tokens.ts", tests: ["apps/server/src/auth/embed-ticket.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/application/pre-write-guards.ts", tests: ["apps/server/src/application/pre-write-guards.test.ts", "apps/server/src/application/command-pipeline.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/services/scope-rule-service.ts", tests: ["apps/server/src/services/scope-rule-service.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/services/blob/blob-unlink-ops.ts", tests: ["apps/server/src/services/blob/blob-unlink-ops.test.ts", "apps/server/src/services/attachment-lease-and-orphan-gc.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/lib/docx/url-safety.ts", tests: ["apps/server/src/lib/docx.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/sync/merge3.ts", tests: ["packages/core/src/sync/sync-core.test.ts", "packages/sync-engine/src/core/engine.pbt.test.ts"], minKillRatePct: 85, tier: "core", sampleLimit: 60 },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/token-rule-ops.ts", tests: ["packages/db/src/repositories/sqlite/stores/workspace-auth/token-rule-ops.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/workspace-invitations-sessions-ops.ts", tests: ["packages/db/src/repositories/sqlite/workspace-saas.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/workspace-ops.ts", tests: ["packages/db/src/repositories/sqlite/workspace-saas.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/write-command.ts", tests: ["apps/server/src/routes/v1/write-command.test.ts", "apps/server/src/routes/v1/documents-idempotency.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/workspaces.ts", tests: ["apps/server/src/security/multi-workspace-saas.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/share-links.ts", tests: ["apps/server/src/security/public-share-attachment.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  // Slice 5D-2: remaining 30 unprotected protected-prefix targets (unprotected 30 -> 0; >= 85% new-core floor).
  { file: "packages/core/src/sync/attachment-url-refs.ts", tests: ["packages/sync-engine/src/core/attachment-refs.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/sync/partition-key.ts", tests: ["packages/sync-engine/src/core/partitioner-depgraph.test.ts", "packages/sync-engine/src/core/wave0-sync.test.ts", "packages/sync-engine/src/core/settlement-budgets.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/application/command-contract.ts", tests: ["apps/server/src/application/command-effects.test.ts", "apps/server/src/application/command-pipeline-domain-commands.test.ts", "apps/server/src/application/command-pipeline.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/application/execution-context.ts", tests: ["apps/server/src/application/audit-runner.test.ts", "apps/server/src/application/command-effects.test.ts", "apps/server/src/application/command-pipeline.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/application/post-commit.ts", tests: ["apps/server/src/application/command-effects.test.ts", "apps/server/src/application/command-pipeline.test.ts", "apps/server/src/services/post-commit-deferral.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/audit-middleware.ts", tests: ["apps/server/src/routes/v1/audit-middleware.test.ts", "apps/server/src/routes/v1/security-wiring-hardening.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/objects.ts", tests: ["apps/server/src/routes/v1/objects.test.ts", "apps/server/src/services/export/standalone-objects.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/entity-comments.ts", tests: ["apps/server/src/routes/v1/contract-parity.test.ts", "apps/server/src/security/multi-tenant-scope-hardening.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/entity-links.ts", tests: ["apps/server/src/routes/v1/contract-parity.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/artifacts.ts", tests: ["apps/server/src/artifact-sandbox.test.ts", "apps/server/src/security/scope-existence-oracle.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/projects.ts", tests: ["apps/server/src/routes/v1/projects-task-stats.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/task-tracking.ts", tests: ["apps/server/src/routes/v1/tasks-p1-10.test.ts", "apps/server/src/routes/v1/task-delete-contract.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/workflows.ts", tests: ["apps/server/src/routes/v1/workflows.test.ts", "apps/server/src/tasks-calendar-workflows.test.ts", "apps/server/src/property-schema-views.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/clips.ts", tests: ["apps/server/src/clipper-lookup.test.ts", "apps/server/src/clipper-adapters.test.ts", "apps/server/src/routes/v1/capture-source-handoff.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/tags.ts", tests: ["apps/server/src/routes/v1/wave0-routes.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/maintenance.ts", tests: ["apps/server/src/permission-matrix.test.ts", "apps/server/src/security/pre-launch-regression-gates.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/migration.ts", tests: ["apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/ai.ts", tests: ["apps/server/src/ai-generation-service.test.ts", "apps/server/src/mcp-realtime.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/services/sync/server-instance-id.ts", tests: ["apps/server/src/services/sync/sync-infra.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/sync-engine/src/core/engine-timers.ts", tests: ["packages/sync-engine/src/core/engine-timers.test.ts", "packages/sync-engine/src/core/attachment-eviction.test.ts", "packages/sync-engine/src/core/attachment-recovery.test.ts", "packages/sync-engine/src/core/engine-baselines-unit.test.ts", "packages/sync-engine/src/core/engine-helpers-unit.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/sync-engine/src/core/quota-eviction.ts", tests: ["packages/sync-engine/src/core/engine-replica-delta.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "apps/server/src/routes/v1/inbox.ts", tests: ["apps/server/src/routes/v1/wave0-inbox-tasks-mcp.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/routes/v1/preferences.ts", tests: ["apps/server/src/user-preferences.test.ts", "apps/server/src/permission-matrix.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "apps/server/src/services/blob/image-ocr.ts", tests: ["apps/server/src/services/blob/image-ocr.test.ts", "apps/server/src/services/blob/processor-registry.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/db/src/repositories/sqlite/stores/workspace-auth/preferences-ops.ts", tests: ["packages/db/src/sqlite-repository.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/sync-engine/src/core/base64.ts", tests: ["packages/sync-engine/src/core/base64.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/sync-engine/src/core/merge-review-retention.ts", tests: ["packages/sync-engine/src/core/outbox-summaries-retention.test.ts"], minKillRatePct: 85, tier: "core" },
  { file: "packages/core/src/mcp/instructions.ts", tests: ["packages/core/src/mcp/domain-drift.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/schemas.ts", tests: ["packages/core/src/mcp/strict-action-unions.test.ts", "packages/core/src/wave0-contracts.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
  { file: "packages/core/src/mcp/tools/outline.ts", tests: ["packages/core/src/mcp/domain-drift.test.ts", "packages/core/src/mcp/strict-action-unions.test.ts"], minKillRatePct: 85, tier: "core", zeroMutantContract: "delegation" },
];

/**
 * Runs the mutation audit against the repo's locked default targets. The AST/execution engine and
 * CLI parsing live in `./lib/mutation-runner.ts`, which never imports back here: the dependency is
 * strictly 1-way (entry point -> lib) and `DEFAULT_MUTATION_TARGETS` stays a static literal in this
 * file so `scripts/check-ratchet-lock.ts` can keep parsing it.
 */
export async function runMutationAudit(
  options?: MutationAuditOptions & {
    readonly targetsOverride?: readonly MutationTargetConfig[] | undefined;
  },
): Promise<MutationAuditResult> {
  return runMutationAuditEngine({
    ...options,
    targetsOverride: options?.targetsOverride ?? DEFAULT_MUTATION_TARGETS,
  });
}

if (import.meta.main) {
  const parsed = parseMutationCli(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(parsed.error);
    process.exit(2);
  }
  if (parsed.auditTargetCoverage || parsed.auditAllProtected) {
    const inputs = {
      targets: DEFAULT_MUTATION_TARGETS,
      repoRoot: REPO_ROOT,
      isProtected: isProtectedMutationSource,
      collectMutantCount: (file: string, source: string) => collectAstMutants(file, source, 1).length,
    };
    const coverage = parsed.auditAllProtected
      ? auditAllProtectedMutationCoverage(inputs)
      : auditMutationTargetCoverage({ ...inputs, mutateFiles: parsed.mutateFiles });
    if (parsed.auditAllProtected && coverage.checked.length === 0) {
      console.error("[mutation:coverage] FAIL: repository scan matched no protected sources.");
      process.exit(1);
    }
    if (parsed.json) {
      const status = coverage.passed ? "covered" : "failed";
      const result = coverage.checked.length > 0
        ? { ...coverage, status }
        : { ...coverage, status: "not-applicable", passed: null };
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        formatMutationCoverageReport(coverage, parsed.auditAllProtected ? "all" : "changed"),
      );
    }
    if (!coverage.passed) process.exit(1);
    process.exit(0);
  }
  const { summaries, passed, failure } = await runMutationAudit({
    mutateFiles: parsed.mutateFiles.length > 0 ? parsed.mutateFiles : undefined,
    thresholdOverride: Number.isFinite(parsed.thresholdOverride) ? parsed.thresholdOverride : undefined,
  });
  const totalMutants = summaries.reduce((sum, s) => sum + s.total, 0);
  const totalKilled = summaries.reduce((sum, s) => sum + s.killed, 0);
  const totalTimeouts = summaries.reduce((sum, s) => sum + s.timeouts, 0);
  const totalEvaluated = totalMutants - totalTimeouts;
  const overall = totalEvaluated > 0 ? ((totalKilled / totalEvaluated) * 100).toFixed(2) : "100.00";
  console.log(
    `[mutation] Overall: ${totalKilled}/${totalEvaluated} killed (${overall}%) across ${summaries.length} security/core target(s)` +
      (totalTimeouts > 0 ? `; ${totalTimeouts} timeout(s) excluded from the kill rate` : "") +
      ". Report: coverage/mutation-report.json",
  );
  if (failure) {
    console.error(
      `[mutation] FAIL-CLOSED: ${failure.reason} (${failure.files.length} file(s): ${failure.files.join(", ")}).`,
    );
  }
  if (!passed) {
    process.exit(1);
  }
}
