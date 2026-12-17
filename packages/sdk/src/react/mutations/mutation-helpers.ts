import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationOptions,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { InkadeClient } from "../../client.ts";
import { useInkadeClient } from "../provider.tsx";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";

export type InkadeMutationOptions<TData, TVariables> = Omit<
  UseMutationOptions<TData, Error, TVariables>,
  "mutationFn"
>;

export interface InkadeMutationConfig<TData, TVariables> {
  readonly mutationFn: (client: InkadeClient, variables: TVariables) => Promise<TData>;
  readonly onSuccessInvalidate?: (args: {
    readonly data: TData;
    readonly variables: TVariables;
    readonly queryClient: QueryClient;
  }) => readonly unknown[] | Promise<void>;
  /**
   * Controls whether `onSuccessInvalidate` awaits before or after caller `options.onSuccess`.
   * Defaults to `"beforeOnSuccess"`; use `"afterOnSuccess"` when caller `onSuccess` switches active
   * client state (e.g. deleting the active workspace) prior to refetching invalidated queries.
   */
  readonly invalidateOrder?: "beforeOnSuccess" | "afterOnSuccess" | undefined;
}

async function runInvalidationBatch<TData, TVariables>(
  config: InkadeMutationConfig<TData, TVariables>,
  args: {
    readonly data: TData;
    readonly variables: TVariables;
    readonly queryClient: QueryClient;
  },
  syncCtx: SyncEngineContextValue | null,
): Promise<void> {
  if (!config.onSuccessInvalidate) return;
  if (syncCtx?.engine && syncCtx.engine.getState().online !== false) {
    syncCtx.realtimeFreshness?.requestCatchupPull();
  }
  const pending = config.onSuccessInvalidate(args);
  if (Array.isArray(pending)) {
    await Promise.all(pending);
  } else {
    await pending;
  }
}

/**
 * Shared TanStack Mutation factory wiring `InkadeClient`, awaited query invalidation batches, and
 * caller `onSuccess` hooks with zero boilerplate.
 */
export function useInkadeMutation<TData, TVariables>(
  config: InkadeMutationConfig<TData, TVariables>,
  options?: InkadeMutationOptions<TData, TVariables>,
): UseMutationResult<TData, Error, TVariables> {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  return useMutation({
    ...options,
    mutationFn: (variables) => config.mutationFn(client, variables),
    onSuccess: async (data, variables, onMutateResult, context) => {
      if (config.invalidateOrder === "afterOnSuccess") {
        await options?.onSuccess?.(data, variables, onMutateResult, context);
        await runInvalidationBatch(config, { data, variables, queryClient }, syncCtx);
        return;
      }
      await runInvalidationBatch(config, { data, variables, queryClient }, syncCtx);
      await options?.onSuccess?.(data, variables, onMutateResult, context);
    },
  });
}
