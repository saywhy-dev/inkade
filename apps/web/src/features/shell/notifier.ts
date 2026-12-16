import type { BatchRollbackResult } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import {
  inkadeNotifier,
  type ActionToastOptions,
  type InkadeNotifier,
  type ToastManagerLike,
  type UndoToastActionOptions,
} from "@inkade/ui";

export {
  inkadeNotifier,
  type ActionToastOptions,
  type InkadeNotifier,
  type ToastManagerLike,
  type UndoToastActionOptions,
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
    inkadeNotifier.warning(
      translate("briefings.undoPartialWithConflictsToast", {
        rolledBack: result.rolledBackCount,
        conflicts: result.conflicts.length,
      }),
    );
    return;
  }
  if (result.rolledBackCount === 0) {
    inkadeNotifier.info(
      result.skippedAlreadyReversedCount > 0
        ? translate("briefings.undoAlreadyReversedToast", {
            skipped: result.skippedAlreadyReversedCount,
          })
        : translate("briefings.undoNoChangesToast"),
    );
    return;
  }
  inkadeNotifier.success(translate(successKey, { count: result.rolledBackCount }));
}
