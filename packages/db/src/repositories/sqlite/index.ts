/**
 * Concrete SQLite storage layer.
 *
 * V3.1 deleted the legacy narrow port interfaces (`repositories/ports/**`) and the 38 `*.repo.ts`
 * adapters that implemented them. The public surface is now the concrete `InkadeDbKernel` and its
 * seven domain stores, each re-exported with the exact option/record types apps consume.
 */
export {
  createInkadeDbKernel,
  type CreateInkadeDbKernelOptions,
  type InkadeDbKernel,
} from "./kernel.ts";
export * from "./transaction.ts";
export * from "./stores/index.ts";

// 6-mouth scope pushdown is a storage-layer contract (not a domain store), and apps still build
// `EntityScopePushdownFilter` values in their authorization paths.
export {
  ASYNC_FTS_THRESHOLD_CHARS,
  ensureSearchFtsTokenizerVersionSync,
} from "./helpers/fts.ts";
export type { EntityScopePushdownFilter } from "./scope-pushdown.ts";
