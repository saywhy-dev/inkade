import type { BatchRollbackResult } from "@inkade/core";
import { t, type useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import type React from "react";

export interface UndoToastActionOptions {
  readonly title: string;
  readonly description?: string | undefined;
  readonly onUndo: () => Promise<void> | void;
  readonly undoLabel?: string | undefined;
  readonly undoErrorTitle?: string | undefined;
  readonly timeout?: number | undefined;
}

export interface ActionAndUndoToastOptions {
  readonly title: string;
  readonly description?:
    | React.ReactNode
    | ((helpers: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly onUndo: () => Promise<void> | void;
  readonly undoLabel?: string | undefined;
  readonly undoErrorTitle?: string | undefined;
  readonly timeout?: number | undefined;
}

export interface ActionToastOptions {
  readonly title: string;
  readonly description?: string | undefined;
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly type?: "info" | "success" | "warning" | undefined;
  readonly timeout?: number | undefined;
}

export interface InkadeNotifier {
  success(title: string, description?: string): void;
  warning(title: string, description?: string): void;
  error(title: string, error?: unknown): void;
  withAction(options: ActionToastOptions): void;
  withUndo(options: UndoToastActionOptions): void;
  withActionAndUndo(options: ActionAndUndoToastOptions): void;
}

function addUndoToast(options: ActionAndUndoToastOptions): void {
  const { title, description, onUndo, undoLabel, undoErrorTitle, timeout = 5000 } = options;
  let toastId = "";
  const close = () => {
    if (toastId) {
      toastManager.close(toastId);
    }
  };
  const resolvedDescription =
    typeof description === "function" ? description({ close }) : description;
  toastId = toastManager.add({
    title,
    ...(resolvedDescription !== undefined ? { description: resolvedDescription } : {}),
    type: "info",
    timeout,
    actionProps: {
      children: undoLabel ?? t("common.undo"),
      onClick: () => {
        close();
        void Promise.resolve(onUndo()).catch((err: unknown) => {
          toastManager.add({
            title: undoErrorTitle ?? t("common.undoFailed"),
            description: err instanceof Error ? err.message : t("common.pleaseRetry"),
            type: "error",
            timeout: 4000,
          });
        });
      },
    },
  });
}

export const inkadeNotifier: InkadeNotifier = {
  success: (title, description) => {
    toastManager.add({
      title,
      ...(description ? { description } : {}),
      type: "success",
      timeout: 3000,
    });
  },
  warning: (title, description) => {
    toastManager.add({
      title,
      ...(description ? { description } : {}),
      type: "warning",
      timeout: 6000,
    });
  },
  error: (title, error) => {
    toastManager.add({
      title,
      description:
        error instanceof Error ? error.message : typeof error === "string" ? error : undefined,
      type: "error",
      timeout: 5000,
    });
  },
  withAction: (options) => {
    const { title, description, actionLabel, onAction, type = "success", timeout = 6000 } = options;
    toastManager.add({
      title,
      ...(description ? { description } : {}),
      type,
      timeout,
      actionProps: {
        children: actionLabel,
        onClick: onAction,
      },
    });
  },
  withUndo: (options) => {
    addUndoToast(options);
  },
  withActionAndUndo: (options) => {
    addUndoToast(options);
  },
};

/** Displays an honest toast matching the actual batch rollback outcome instead of unconditionally showing success. */
export function notifyBatchRollbackOutcome(
  result: BatchRollbackResult,
  translate: ReturnType<typeof useInkadeTranslation>["t"],
  successKey:
    | "briefings.undoSuccessToast"
    | "inbox.undoBatchSuccess"
    | "importHub.rollbackSuccessToast",
): void {
  if (result.conflicts.length > 0 && result.rolledBackCount === 0) {
    inkadeNotifier.error(
      translate("briefings.undoBlockedByConflictsToast", {
        conflicts: result.conflicts.length,
      }),
    );
    return;
  }
  if (result.conflicts.length > 0 && result.rolledBackCount > 0) {
    toastManager.add({
      title: translate("briefings.undoPartialWithConflictsToast", {
        rolledBack: result.rolledBackCount,
        conflicts: result.conflicts.length,
      }),
      type: "warning",
      timeout: 5000,
    });
    return;
  }
  if (result.rolledBackCount === 0) {
    toastManager.add({
      title:
        result.skippedAlreadyReversedCount > 0
          ? translate("briefings.undoAlreadyReversedToast", {
              skipped: result.skippedAlreadyReversedCount,
            })
          : translate("briefings.undoNoChangesToast"),
      type: "info",
      timeout: 4000,
    });
    return;
  }
  inkadeNotifier.success(translate(successKey, { count: result.rolledBackCount }));
}
