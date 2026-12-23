import type { DocumentId } from "@inkade/core";
import { invalidateInboxTriageCaches } from "../../lib/query-invalidation.ts";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

/** Wraps a mutation to resolve and bind `itemId` eagerly at invocation time. */
export function useBoundItemMutation<TData, TArg, TVars>(
  base: UseMutationResult<TData, Error, TVars>,
  resolveVars: (arg: TArg) => TVars,
) {
  const { mutate: baseMutate, mutateAsync: baseMutateAsync } = base;
  const mutate = useCallback(
    (arg: TArg, options?: Parameters<typeof baseMutate>[1]) => {
      if (options !== undefined) baseMutate(resolveVars(arg), options);
      else baseMutate(resolveVars(arg));
    },
    [baseMutate, resolveVars],
  );
  const mutateAsync = useCallback(
    (arg: TArg, options?: Parameters<typeof baseMutateAsync>[1]) =>
      options !== undefined
        ? baseMutateAsync(resolveVars(arg), options)
        : baseMutateAsync(resolveVars(arg)),
    [baseMutateAsync, resolveVars],
  );
  return useMemo(() => ({ ...base, mutate, mutateAsync }), [base, mutate, mutateAsync]);
}

export function useDocIdWrapMutation<TData>(
  base: UseMutationResult<TData, Error, { readonly docId: DocumentId; readonly itemId: string }>,
  prefix: "clip" | "rev",
  resolveDocItemId: (docId: DocumentId, prefix?: "clip" | "rev") => string,
) {
  const resolveVars = useCallback(
    (arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined }) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      return { docId, itemId: (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, prefix) };
    },
    [prefix, resolveDocItemId],
  );
  return useBoundItemMutation(base, resolveVars);
}

/** Provides a stable query invalidation callback across all inbox triage data sources. */
export function useInboxQueryInvalidator() {
  const queryClient = useQueryClient();
  return useCallback(
    (docId?: DocumentId) => {
      void invalidateInboxTriageCaches(queryClient, docId);
    },
    [queryClient],
  );
}

/** Shows a toast with an undo action when supported by the notifier, falling back to a plain success toast. */
export function notifyWithUndo(title: string, onUndo: () => Promise<void>, description?: string): void {
  const opts = { title, ...(description !== undefined ? { description } : {}), onUndo };
  if (inkadeNotifier.withUndo) inkadeNotifier.withUndo(opts);
  else inkadeNotifier.success(title, description);
}
