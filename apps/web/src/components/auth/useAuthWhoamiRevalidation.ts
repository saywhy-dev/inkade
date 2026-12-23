import { invalidateSessionCaches } from "../../lib/query-invalidation.ts";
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

function forbiddenMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (!error || typeof error !== "object") return "";
  const candidate = error as { readonly message?: unknown; readonly error?: { readonly message?: unknown } | undefined };
  if (typeof candidate.message === "string") return candidate.message;
  return typeof candidate.error?.message === "string" ? candidate.error.message : "";
}

const MEMBERSHIP_REVOCATION_PATTERN =
  /requested workspace is forbidden|no accessible workspace|workspace membership is no longer active/i;
const WRITE_DENIAL_PATTERN = /cannot perform\s+["'`]?write|read[- ]only|viewer/i;

function shouldInvalidateWhoamiOnForbidden(error: unknown, isMutation: boolean): boolean {
  if (!isForbiddenError(error)) return false;
  const message = forbiddenMessage(error);
  if (MEMBERSHIP_REVOCATION_PATTERN.test(message)) return true;
  return isMutation && WRITE_DENIAL_PATTERN.test(message);
}

export function useEventDrivenWhoamiRevalidation(
  queryClient: QueryClient,
  activeWorkspaceId: string | null,
  embed: boolean,
): void {
  const realtimeState = useWorkspaceShellStore((state) => state.realtimeState);

  useEffect(() => {
    const invalidateWhoami = (): void => {
      void invalidateSessionCaches(queryClient, { whoami: true });
    };
    const unsubscribeQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.state.status !== "error") return;
      if (isWhoamiQueryKey(event.query.queryKey as QueryKey)) return;
      if (shouldInvalidateWhoamiOnForbidden(event.query.state.error, false)) invalidateWhoami();
    });
    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.mutation.state.status !== "error") return;
      if (shouldInvalidateWhoamiOnForbidden(event.mutation.state.error, true)) invalidateWhoami();
    });
    return () => {
      unsubscribeQueries();
      unsubscribeMutations();
    };
  }, [queryClient]);

  useEffect(() => {
    if (!embed && activeWorkspaceId && realtimeState === "fatal") {
      void invalidateSessionCaches(queryClient, { whoami: true });
    }
  }, [activeWorkspaceId, embed, queryClient, realtimeState]);
}
