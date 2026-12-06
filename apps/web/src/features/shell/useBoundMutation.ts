import { useMutation, type UseMutationOptions, type UseMutationResult } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { inkadeNotifier } from "./notifier.ts";

export interface UseBoundMutationOptions<
  TData,
  TError,
  TInput,
  TBound extends Readonly<Record<string, unknown>>,
  TContext = unknown,
> extends Omit<
    UseMutationOptions<TData, TError, TInput, TContext>,
    "mutationFn" | "onSuccess" | "onError"
  > {
  readonly bound: TBound;
  readonly mutationFn: (input: TInput, bound: TBound) => Promise<TData>;
  readonly successTitle?: string | ((data: TData, input: TInput, bound: TBound) => string | null) | undefined;
  readonly errorTitle?: string | ((error: TError, input: TInput, bound: TBound) => string | null) | undefined;
  readonly onSuccess?:
    | ((data: TData, input: TInput, context: TContext, bound: TBound) => Promise<void> | void)
    | undefined;
  readonly onError?:
    | ((
        error: TError,
        input: TInput,
        context: TContext | undefined,
        bound: TBound,
      ) => Promise<void> | void)
    | undefined;
}

/**
 * Wraps React Query's `useMutation` with latest-bound closure parameters (date, document, filter context),
 * stable `mutate` / `mutateAsync` callbacks, and standardized `inkadeNotifier` toast reporting.
 */
export function useBoundMutation<
  TData,
  TError = Error,
  TInput = void,
  TBound extends Readonly<Record<string, unknown>> = Readonly<Record<string, never>>,
  TContext = unknown,
>(
  options: UseBoundMutationOptions<TData, TError, TInput, TBound, TContext>,
): UseMutationResult<TData, TError, TInput, TContext> {
  const { bound, mutationFn, successTitle, errorTitle, onSuccess, onError, ...rest } = options;

  const latestRef = useRef({
    bound,
    mutationFn,
    successTitle,
    errorTitle,
    onSuccess,
    onError,
  });
  useLayoutEffect(() => {
    latestRef.current = {
      bound,
      mutationFn,
      successTitle,
      errorTitle,
      onSuccess,
      onError,
    };
  });

  return useMutation<TData, TError, TInput, TContext>({
    ...rest,
    mutationFn: (input) => latestRef.current.mutationFn(input, latestRef.current.bound),
    onSuccess: async (data, input, _onMutateResult, context) => {
      const current = latestRef.current;
      await current.onSuccess?.(data, input, context as TContext, current.bound);
      const resolvedTitle =
        typeof current.successTitle === "function"
          ? current.successTitle(data, input, current.bound)
          : current.successTitle;
      if (resolvedTitle) {
        inkadeNotifier.success(resolvedTitle);
      }
    },
    onError: async (error, input, _onMutateResult, context) => {
      const current = latestRef.current;
      await current.onError?.(error, input, context as TContext | undefined, current.bound);
      const resolvedTitle =
        typeof current.errorTitle === "function"
          ? current.errorTitle(error, input, current.bound)
          : current.errorTitle;
      if (resolvedTitle) {
        inkadeNotifier.error(resolvedTitle, error);
      }
    },
  });
}
