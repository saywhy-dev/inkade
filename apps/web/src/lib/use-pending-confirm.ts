import { useState } from "react";

export interface UsePendingConfirmOptions {
  readonly externalPending?: boolean | undefined;
}

export interface PendingConfirmState<T> {
  readonly target: T | null;
  readonly open: boolean;
  readonly pending: boolean;
  readonly requestOpen: (target: T) => void;
  readonly close: () => void;
  readonly confirm: () => void;
  readonly handleOpenChange: (nextOpen: boolean) => void;
}

/**
 * Holds a ConfirmActionDialog open in `pending` state until an async or sync callback settles;
 * closes only on success and locks dismissal while the action is in flight.
 */
export function usePendingConfirm<T>(
  action: (target: T) => unknown,
  options: UsePendingConfirmOptions = {},
): PendingConfirmState<T> {
  const [target, setTarget] = useState<T | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pending = Boolean(options.externalPending || submitting);

  const confirm = async (): Promise<void> => {
    if (target === null || pending) return;
    setSubmitting(true);
    try {
      await new Promise<unknown>((resolve) => {
        resolve(action(target));
      }).then(
        () => {
          setTarget(null);
        },
        // Error feedback is handled by the caller/mutation; keep confirm dialog open for retry or cancel.
        () => undefined,
      );
    } finally {
      setSubmitting(false);
    }
  };

  return {
    target,
    open: target !== null,
    pending,
    requestOpen: (nextTarget) => {
      if (!pending) setTarget(nextTarget);
    },
    close: () => {
      if (!pending) setTarget(null);
    },
    confirm: () => {
      void confirm();
    },
    handleOpenChange: (nextOpen) => {
      if (!nextOpen && !pending) setTarget(null);
    },
  };
}
