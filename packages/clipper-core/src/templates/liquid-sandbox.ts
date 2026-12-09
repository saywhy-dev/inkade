import type { FS, LiquidOptions } from "liquidjs";

/**
 * Error code prefix used by the deny-all Liquid template file-system adapter so that
 * `{% include %}` / `{% render %}` / `{% layout %}` calls are loudly and traceably refused
 * instead of silently reading `process.cwd()` or any absolute path.
 */
export const LIQUID_FS_DENIED_ERROR_CODE = "INKADE_LIQUID_FS_DENIED";

/** Returns the canonical refusal message for any template-driven file-system access. */
export function liquidFsDeniedMessage(operation: string, filepath?: string): string {
  const target = filepath?.trim() ? ` "${filepath.trim()}"` : "";
  return `${LIQUID_FS_DENIED_ERROR_CODE}: template file-system access is disabled (${operation}${target})`;
}

function denyReadSync(operation: string, filepath: string): never {
  throw new Error(liquidFsDeniedMessage(operation, filepath));
}

/**
 * Strict deny-all `FS` adapter for LiquidJS.
 *
 * Clipper templates are untrusted page-derived input rendered inside extension/WebView
 * runtimes; the engine therefore never gets a real file-system module. Existence checks
 * answer `false` (so lookups fail closed and never probe the disk) and any read attempt
 * throws a named error instead of leaking host files such as `/etc/passwd` or cwd canaries.
 */
export function createLiquidDenyAllFs(): FS {
  return {
    existsSync: () => false,
    exists: () => Promise.resolve(false),
    readFileSync: (filepath: string) => denyReadSync("readFileSync", filepath),
    readFile: (filepath: string) => Promise.reject(new Error(liquidFsDeniedMessage("readFile", filepath))),
    // Never resolve to a real path: returning an empty string makes downstream lookups fail closed.
    resolve: () => "",
    containsSync: () => false,
    contains: () => Promise.resolve(false),
    dirname: () => "",
    sep: "/",
    fallback: () => undefined,
  };
}

/** DoS limits shared by every Inkade LiquidJS engine (main render engine + filter pipeline). */
export const LIQUID_SANDBOX_LIMITS = {
  parseLimit: 1_000_000,
  renderLimit: 5000,
  memoryLimit: 50_000_000,
} as const;

/**
 * Single source of truth for sandboxed LiquidJS construction options: prototype access is
 * restricted to own properties, relative partial/layout references are off, and all file
 * system interaction is denied. Both `createInkadeLiquidEngine()` and the filter-only sibling
 * engine must be built from this object so they can never drift apart.
 */
export function createLiquidSandboxOptions(
  overrides: LiquidOptions = {},
): LiquidOptions {
  return {
    ownPropertyOnly: true,
    jsTruthy: true,
    strictFilters: false,
    strictVariables: false,
    relativeReference: false,
    ...LIQUID_SANDBOX_LIMITS,
    fs: createLiquidDenyAllFs(),
    ...overrides,
  };
}
