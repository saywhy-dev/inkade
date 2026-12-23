export type OpenStringCategory =
  | "wire_boundary"
  | "external_protocol"
  | "local_ui_state"
  | "third_party_type"
  | "ui_package_boundary";

export interface OpenStringRegistryEntry {
  readonly file: string;
  readonly symbol: string;
  readonly literal?: string | undefined;
  readonly category: OpenStringCategory;
  readonly reason: string;
}

/**
 * Explicit registry of legitimate open-string boundaries, third-party unions, untyped
 * deserialization guards, and local non-core states. Zero-`@inkade/core` packages (`packages/ui/`,
 * `packages/i18n/`) are excluded by `ZERO_CORE_DEPENDENCY_PREFIXES` in
 * `scripts/lib/domain-literal-analysis.ts`.
 */
export const OPEN_STRING_REGISTRY: readonly OpenStringRegistryEntry[] = [
  // Core Zod pre-dispatch over unvalidated unknown wire payload.
  {
    file: "packages/core/src/sync/schemas-ops.ts",
    symbol: "raw.op",
    category: "wire_boundary",
    reason:
      "resolveMutationSchema dispatches unvalidated Record<string, unknown> sync payloads before Zod schema selection.",
  },
  // Local idempotency key state machine ('pending' | 'completed'), not domain AGENT_STEP_STATUSES.
  {
    file: "packages/db/src/repositories/sqlite/stores/sync-audit/idempotency-ops.ts",
    symbol: "row.status",
    literal: "completed",
    category: "local_ui_state",
    reason:
      "idempotency_keys.status is a local DB claim state ('pending' | 'completed'), distinct from domain agent step statuses.",
  },
  // Query sentinel 'all' accepted alongside TaskFilterDateBucket strings.
  {
    file: "packages/core/src/task-query-spec.ts",
    symbol: "input.dateBucket",
    literal: "all",
    category: "wire_boundary",
    reason:
      "TaskQuerySpecInput.dateBucket accepts the 'all' sentinel alongside TaskFilterDateBucket values to omit the date filter rule.",
  },
  // External third-party TanStack Query cache state.
  {
    file: "packages/client-runtime/src/replica/replica-cache-sync.ts",
    symbol: "query.state.status",
    literal: "error",
    category: "third_party_type",
    reason:
      "TanStack Query CacheSync target state status ('pending' | 'error' | 'success') originates from @tanstack/react-query.",
  },
  // Untyped server MCP projection helper and import/audit raw record boundaries.
  {
    file: "apps/server/src/mcp/handlers/entities.ts",
    symbol: "item.entityType",
    category: "wire_boundary",
    reason:
      "projectQueriedItemForMcp and sibling guards narrow Readonly<Record<string, unknown>> query rows at the MCP boundary.",
  },
  {
    file: "apps/server/src/services/import/parsers/obsidian.ts",
    symbol: "record.scopeType",
    literal: "workspace",
    category: "external_protocol",
    reason:
      "Obsidian import manifest parser reads unvalidated external JSON records.",
  },
  {
    file: "apps/server/src/application/audit-runner.ts",
    symbol: "args.action",
    category: "wire_boundary",
    reason:
      "resolveDynamicMutatingOp inspects dynamic MCP tool args (Record<string, unknown>) to classify mutating calls.",
  },
  // Web worker RPC envelope and local route restore snapshot kinds.
  {
    file: "apps/web/src/lib/sync-sqlite.worker.ts",
    symbol: "msg.kind",
    category: "external_protocol",
    reason:
      "withWorkerWasmLocateOptions inspects unknown Worker postMessage envelope before RPC dispatch.",
  },
  {
    file: "apps/web/src/features/shell/useWorkspaceListReturnRestore.ts",
    symbol: 'candidate["kind"]',
    literal: "list",
    category: "local_ui_state",
    reason:
      "isValidRouteSnapshot validates local route-restore snapshot kinds ('list' | 'doc' | 'graph').",
  },
];

function normalizeSymbol(symbol: string): string {
  return symbol
    .replace(/\s+/g, "")
    .replace(/\?\./g, ".")
    .replace(/\[(?:"([^"]+)"|'([^']+)')\]/g, ".$1$2");
}

function normalizeFilePath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.?\//, "");
}

function matchesEntry(
  entry: OpenStringRegistryEntry,
  normalizedFile: string,
  normalizedSymbol: string,
  literal?: string,
): boolean {
  const entryFile = normalizeFilePath(entry.file);
  if (normalizedFile !== entryFile && !normalizedFile.endsWith(`/${entryFile}`)) {
    return false;
  }
  const entrySymbol = normalizeSymbol(entry.symbol);
  if (normalizedSymbol !== entrySymbol) {
    return false;
  }
  if (entry.literal !== undefined && entry.literal !== literal) {
    return false;
  }
  return true;
}

export function findOpenStringRegistryEntry(
  file: string,
  symbol: string,
  literal?: string,
): OpenStringRegistryEntry | null {
  const normFile = normalizeFilePath(file);
  const normSymbol = normalizeSymbol(symbol);
  for (const entry of OPEN_STRING_REGISTRY) {
    if (matchesEntry(entry, normFile, normSymbol, literal)) {
      return entry;
    }
  }
  return null;
}

export function matchesOpenStringRegistry(
  file: string,
  symbol: string,
  literal?: string,
): boolean {
  return findOpenStringRegistryEntry(file, symbol, literal) !== null;
}
