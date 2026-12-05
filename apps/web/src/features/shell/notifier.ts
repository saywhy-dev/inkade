import type { BatchRollbackResult } from "@inkade/core";
import { t, type useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";

export interface InkadeNotifier {
  success(title: string, description?: string): void;
  error(title: string, error?: unknown): void;
  withUndo(options: {
    readonly title: string;
    readonly description?: string | undefined;
    readonly onUndo: () => Promise<void> | void;
  }): void;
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
  error: (title, error) => {
    toastManager.add({
      title,
      description:
        error instanceof Error ? error.message : typeof error === "string" ? error : undefined,
      type: "error",
      timeout: 5000,
    });
  },
  withUndo: ({ title, description, onUndo }) => {
    let toastId = "";
    toastId = toastManager.add({
      title,
      ...(description ? { description } : {}),
      type: "info",
      timeout: 5000,
      actionProps: {
        children: t("common.undo"),
        onClick: () => {
          if (toastId) {
            toastManager.close(toastId);
          }
          void Promise.resolve(onUndo()).catch((err: unknown) => {
            toastManager.add({
              title: t("common.undoFailed"),
              description: err instanceof Error ? err.message : t("common.pleaseRetry"),
              type: "error",
              timeout: 4000,
            });
          });
        },
      },
    });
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
