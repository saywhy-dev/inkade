/**
 * Single source of truth classifying every scanned repository file into exactly one
 * bucket (`domain` | `display` | `residual`) for code-smell fallback metrics.
 *
 * Every file falls into one of the three buckets; there is no uncategorized bucket.
 * Ambiguous files default to `residual` so unreviewed logic never hides under `display`.
 */

export type CodeSmellPathClass = "domain" | "display" | "residual";

/** High-trust business, protocol, storage, pipeline, and backend logic paths. */
const DOMAIN_PATH_PREFIXES: readonly string[] = [
  "packages/core/src/",
  "packages/db/src/",
  "packages/sync-engine/src/",
  "packages/clipper-core/src/",
  "packages/ade-kit/src/",
  "packages/cli/src/",
  "packages/sdk/src/controllers/",
  "packages/sdk/src/resources/",
  "packages/sdk/src/embed/",
  "packages/sdk/src/react/sync/",
  "packages/sdk/src/react/replica/",
  "packages/client-runtime/src/sync/",
  "packages/client-runtime/src/replica/",
  "packages/client-runtime/src/controllers/",
  "apps/server/src/",
  "apps/clipper/src/core/",
  "apps/clipper/src/background/",
  "apps/mobile/src/api/",
  "apps/mobile/src/storage/",
  "apps/mobile/src/sync/",
  "apps/web/src/lib/sync-runtime/",
] as const;

const DOMAIN_EXACT_FILES: ReadonlySet<string> = new Set([
  "packages/sdk/src/client.ts",
  "packages/sdk/src/errors.ts",
  "packages/sdk/src/http-transport.ts",
  "packages/sdk/src/sse.ts",
  "packages/sdk/src/embed-host.ts",
  "packages/sdk/src/types.ts",
]);

/** Presentation/UI paths where visual empty-state defaults are often intentional copy. */
const DISPLAY_PATH_PREFIXES: readonly string[] = [
  "packages/ui/src/",
  "packages/editor/src/",
  "packages/editor-host/src/",
  "apps/clipper/src/ui/",
  "apps/mobile/app/",
] as const;

const DISPLAY_APP_TSX_PREFIXES: readonly string[] = [
  "apps/web/src/",
  "apps/mobile/src/",
  "apps/desktop/src/",
] as const;

const DISPLAY_FILENAME_RE =
  /(?:presenter|view-model|labels|copy|formatting|formatters|display)\.[cm]?tsx?$/i;

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Classifies a repository-relative POSIX path as `domain`, `display`, or `residual`.
 * Precedence: explicit domain rules -> display rules -> residual default.
 */
export function classifyCodeSmellPath(relPath: string): CodeSmellPathClass {
  const normalized = normalizeRelPath(relPath);
  if (
    DOMAIN_EXACT_FILES.has(normalized) ||
    DOMAIN_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return "domain";
  }
  if (DISPLAY_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return "display";
  }
  if (
    normalized.endsWith(".tsx") &&
    DISPLAY_APP_TSX_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return "display";
  }
  if (
    DISPLAY_APP_TSX_PREFIXES.some((prefix) => normalized.startsWith(prefix)) &&
    DISPLAY_FILENAME_RE.test(normalized)
  ) {
    return "display";
  }
  return "residual";
}
