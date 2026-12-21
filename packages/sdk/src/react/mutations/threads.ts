import type { QueryClient, UseMutationResult } from "@tanstack/react-query";
import type { AdeThreadBinding, ThreadBindingId } from "@inkade/core";
import type {
  ApproveThreadBindingBodyInput,
  CancelThreadBindingInput,
  SteerThreadBindingBodyInput,
} from "@inkade/core/contracts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useInkadeMutation, type InkadeMutationOptions } from "./mutation-helpers.ts";

export interface ApproveThreadBindingVariables {
  readonly bindingId: ThreadBindingId;
  readonly input: ApproveThreadBindingBodyInput;
}

export interface SteerThreadBindingVariables {
  readonly bindingId: ThreadBindingId;
  readonly input: SteerThreadBindingBodyInput;
}

export interface CancelThreadBindingVariables {
  readonly bindingId: ThreadBindingId;
  readonly input?: CancelThreadBindingInput | undefined;
}

export function patchBindingInCaches(queryClient: QueryClient, updated: AdeThreadBinding): void {
  queryClient.setQueriesData<readonly AdeThreadBinding[]>(
    { queryKey: inkadeQueryKeys.threadBindingsPrefix() },
    (prev) => (prev ? prev.map((binding) => (binding.id === updated.id ? updated : binding)) : prev),
  );
}

export function useApproveThreadBindingMutation(
  options?: InkadeMutationOptions<AdeThreadBinding, ApproveThreadBindingVariables>,
): UseMutationResult<AdeThreadBinding, Error, ApproveThreadBindingVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { bindingId, input }) => client.threadBindings.approve(bindingId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        patchBindingInCaches(queryClient, data);
        return inkadeInvalidations.threadBindingChanged(queryClient);
      },
    },
    options,
  );
}

export function useUndoThreadApprovalMutation(
  options?: InkadeMutationOptions<AdeThreadBinding, AdeThreadBinding>,
): UseMutationResult<AdeThreadBinding, Error, AdeThreadBinding> {
  return useInkadeMutation(
    {
      mutationFn: async (client, binding) => {
        if (!binding.pendingApproval) return binding;
        return client.threadBindings.undoApproval(binding.id);
      },
      onSuccessInvalidate: ({ data, queryClient }) => {
        patchBindingInCaches(queryClient, data);
        return inkadeInvalidations.threadBindingChanged(queryClient);
      },
    },
    options,
  );
}

export function useSteerThreadBindingMutation(
  options?: InkadeMutationOptions<AdeThreadBinding, SteerThreadBindingVariables>,
): UseMutationResult<AdeThreadBinding, Error, SteerThreadBindingVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { bindingId, input }) => client.threadBindings.steer(bindingId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        patchBindingInCaches(queryClient, data);
        return [
          ...inkadeInvalidations.threadBindingChanged(queryClient),
          ...inkadeInvalidations.wakeChanged(queryClient),
        ];
      },
    },
    options,
  );
}

export function useReleaseThreadBindingMutation(
  options?: InkadeMutationOptions<AdeThreadBinding, ThreadBindingId>,
): UseMutationResult<AdeThreadBinding, Error, ThreadBindingId> {
  return useInkadeMutation(
    {
      mutationFn: (client, bindingId) => client.threadBindings.release(bindingId),
      onSuccessInvalidate: ({ data, queryClient }) => {
        patchBindingInCaches(queryClient, data);
        return inkadeInvalidations.threadBindingChanged(queryClient);
      },
    },
    options,
  );
}

export function useCancelThreadBindingMutation(
  options?: InkadeMutationOptions<AdeThreadBinding, CancelThreadBindingVariables>,
): UseMutationResult<AdeThreadBinding, Error, CancelThreadBindingVariables> {
  return useInkadeMutation(
    {
      mutationFn: (client, { bindingId, input }) => client.threadBindings.cancel(bindingId, input),
      onSuccessInvalidate: ({ data, queryClient }) => {
        patchBindingInCaches(queryClient, data);
        return [
          ...inkadeInvalidations.threadBindingChanged(queryClient),
          ...inkadeInvalidations.wakeChanged(queryClient),
        ];
      },
    },
    options,
  );
}
