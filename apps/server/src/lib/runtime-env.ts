/**
 * Zero-dependency runtime environment checks shared by standalone entrypoints
 * (such as `logger.ts` and `worker.ts`) that must not pull in `@inkade/db`.
 */
export function isTestRuntime(): boolean {
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return true;
  }
  return typeof Bun !== "undefined" && Array.isArray(Bun.argv)
    ? Bun.argv.some((arg) => arg === "test" || arg.endsWith(".test.ts"))
    : false;
}
