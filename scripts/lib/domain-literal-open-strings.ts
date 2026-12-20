export type OpenStringCategory =
  | "wire_boundary"
  | "external_protocol"
  | "local_ui_state"
  | "third_party_type"
  | "legacy_raw_record"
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
 * deserialization guards, local non-core states, and the zero-`@inkade/core` UI package mirror.
 *
 * Narrowable Bucket B sites (e.g. `task-query-spec.ts`, `workspace-stats-service.ts`,
 * `delegation.ts`, `deep-link-mapper.ts`, `clipper/sync-protocol.ts`) are intentionally NOT
 * registered here and must be narrowed during W5-B.
 */
export const OPEN_STRING_REGISTRY: readonly OpenStringRegistryEntry[] = [
  // Zero-@inkade/core package boundary mirror locked 1:1 by error-metadata-parity.test.ts.
  {
    file: "packages/ui/src/composites/notifier.ts",
    symbol: "UI_ERROR_CATEGORIES",
    category: "ui_package_boundary",
    reason:
      "@inkade/ui must not import @inkade/core (ui-pure-of-domain-and-router); 1:1 parity with INKADE_ERROR_CATEGORIES is locked by error-metadata-parity.test.ts.",
  },
  {
    file: "packages/ui/src/theme/semantic-palette.ts",
    symbol: "SEMANTIC_HUES",
    category: "ui_package_boundary",
    reason:
      "@inkade/ui must not import @inkade/core (ui-pure-of-domain-and-router); 10-hue semantic CSS palette is owned by the UI design system.",
  },
  {
    file: "packages/ui/src/primitives/domain-badges.tsx",
    symbol: "UI_HOST_BADGE_TONES",
    category: "ui_package_boundary",
    reason:
      "@inkade/ui must not import @inkade/core (ui-pure-of-domain-and-router); deterministic host badge tone hash order is a UI presentation palette.",
  },
  {
    file: "packages/i18n/src/locale.ts",
    symbol: "SUPPORTED_LOCALES",
    category: "ui_package_boundary",
    reason:
      "@inkade/i18n has zero internal workspace dependencies and cannot import @inkade/core; zh-CN/en-US locale symmetry is enforced by check:i18n.",
  },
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
  // Zod-free host badge palette in clipper-lite; distinct semantic domain from property option colors.
  {
    file: "packages/core/src/hosts-pure.ts",
    symbol: "HOST_BADGE_TONES",
    category: "local_ui_state",
    reason:
      "Zod-free host badge color palette in hosts-pure.ts (exported via clipper-lite); distinct from PROPERTY_OPTION_COLORS in Zod-coupled property-schema.ts.",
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
    file: "packages/sdk/src/react/replica/replica-cache-sync.ts",
    symbol: "query.state.status",
    literal: "error",
    category: "third_party_type",
    reason:
      "TanStack Query CacheSync target state status ('pending' | 'error' | 'success') originates from @tanstack/react-query.",
  },
  // Untyped ProseMirror node attribute deserialization.
  {
    file: "packages/editor/src/outline/outline-schema.ts",
    symbol: 'attrs["authorType"]',
    literal: "agent",
    category: "legacy_raw_record",
    reason:
      "ProseMirror outline node attrs are untyped Record<string, unknown> during schema hydration.",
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
  // Raw SQLite / replica / wire Record<string, unknown> readers pending typed accessors.
  {
    file: "packages/sync-engine/src/core/rebase-replica.ts",
    symbol: "data.visibility",
    literal: "system_hidden",
    category: "legacy_raw_record",
    reason:
      "isDocumentHiddenFromSearch reads raw Record<string, unknown> replica payload before typed entity decoding.",
  },
  {
    file: "packages/sync-engine/src/core/engine-helpers.ts",
    symbol: "data.visibility",
    literal: "system_hidden",
    category: "legacy_raw_record",
    reason:
      "buildSearchDocInputFromRecord inspects raw Record<string, unknown> replica payload when building search index docs.",
  },
  {
    file: "packages/sync-engine/src/core/engine-pull-apply.ts",
    symbol: "dataRec.kind",
    literal: "outline",
    category: "legacy_raw_record",
    reason:
      "Pull apply reads untyped pulled record payload (dataRec: Record<string, unknown>) to route outline reindexing.",
  },
  {
    file: "packages/sync-engine/src/sqlite/outline-fts-sync.ts",
    symbol: "data.kind",
    literal: "outline",
    category: "legacy_raw_record",
    reason:
      "isOutlineDocumentData guards unknown replica payload via isPlainRecord(data) before reading kind.",
  },
  // SDK replica query/filter boundary decoding from unknown payloads.
  {
    file: "packages/sdk/src/react/replica/replica-tasks.ts",
    symbol: "entity.data.target.entityType",
    literal: "task",
    category: "legacy_raw_record",
    reason:
      "isTaskThreadBinding validates untyped replica entity.data.target with string entityType.",
  },
  {
    file: "packages/sdk/src/react/replica/replica-hydrate.ts",
    symbol: "filter?.targetType",
    literal: "document",
    category: "legacy_raw_record",
    reason:
      "collectTargetCachedDocumentIds inspects TanStack queryKey filter decoded from unknown.",
  },
  // Web worker RPC, cached snapshot JSON validators, and local route restore kinds.
  {
    file: "apps/web/src/lib/sync-runtime/env-and-namespace.ts",
    symbol: "d.visibility",
    literal: "system_hidden",
    category: "legacy_raw_record",
    reason:
      "Search index warm-up inspects raw Record<string, unknown> rows from fallback replica scan.",
  },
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
