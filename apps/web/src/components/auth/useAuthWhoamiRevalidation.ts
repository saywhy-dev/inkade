import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";

function isWhoamiQueryKey(queryKey: QueryKey): boolean {
  const whoamiKey = inkadeQueryKeys.whoami();
  return queryKey.length === whoamiKey.length && queryKey.every((part, index) => part === whoamiKey[index]);
}

function isForbiddenError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof InkadeApiError) return error.status === 403;
  const candidate = error as { readonly status?: unknown; readonly response?: { readonly status?: unknown } | undefined; readonly error?: { readonly code?: unknown } | undefined };
  return candidate.status === 403 || candidate.response?.status === 403 || candidate.error?.code === "FORBIDDEN";
}

export function useEventDrivenWhoamiRevalidation(
  queryClient: QueryClient,
  activeWorkspaceId: string | null,
  embed: boolean,
): void {
  const realtimeState = useWorkspaceShellStore((state) => state.realtimeState);

  useEffect(() => {
    const invalidateWhoami = (): void => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
    };
    const invalidateOnForbidden = (error: unknown, queryKey: QueryKey): void => {
      if (isWhoamiQueryKey(queryKey) || !isForbiddenError(error)) return;
      invalidateWhoami();
    };
    const unsubscribeQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.state.status === "error") {
        invalidateOnForbidden(event.query.state.error, event.query.queryKey as QueryKey);
      }
    });
    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.mutation.state.status === "error") {
        invalidateOnForbidden(
          event.mutation.state.error,
          event.mutation.options.mutationKey ?? [],
        );
      }
    });
    return () => {
      unsubscribeQueries();
      unsubscribeMutations();
    };
  }, [queryClient]);

  useEffect(() => {
    if (!embed && activeWorkspaceId && realtimeState === "fatal") {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
    }
  }, [activeWorkspaceId, embed, queryClient, realtimeState]);
}
