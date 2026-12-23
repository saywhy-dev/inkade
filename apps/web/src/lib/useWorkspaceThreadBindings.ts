import { useInkadeThreadBindings } from "@inkade/client-runtime";

type ThreadBindingsParams = NonNullable<Parameters<typeof useInkadeThreadBindings>[0]>;
type ThreadBindingsOptions = NonNullable<Parameters<typeof useInkadeThreadBindings>[1]>;

/** Shared web cache policy: one query key per scope, refreshed only when intentionally invalidated. */
const WORKSPACE_THREAD_BINDINGS_STALE_TIME_MS = 30_000;

/**
 * Single web-facing subscription for ADE thread bindings.
 *
 * Every caller uses the same SDK query key for the same scope, so React Query deduplicates requests.
 * Callers must pass `enabled` when the data is only needed by an open dialog or a visible section.
 */
export function useWorkspaceThreadBindings(
  params: ThreadBindingsParams = {},
  options: ThreadBindingsOptions = {},
): ReturnType<typeof useInkadeThreadBindings> {
  return useInkadeThreadBindings(params, {
    staleTime: WORKSPACE_THREAD_BINDINGS_STALE_TIME_MS,
    ...options,
  });
}
