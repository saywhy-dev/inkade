import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import {
  MobileBottomSheet,
  MobileEmptyState,
  type MobileEmptyStateVariant,
} from "../../components/native/index.ts";
import type { MobileTaskDetailStatus } from "./useMobileTaskDetail.ts";

export type TaskDetailStateStatus = Exclude<MobileTaskDetailStatus, "idle" | "ready">;

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

interface TaskDetailStateCopy {
  readonly title: string;
  readonly description: string;
  readonly action?: "retry" | "close" | undefined;
}

function resolveTaskDetailStateCopy(
  status: TaskDetailStateStatus,
  t: TranslateFn,
): TaskDetailStateCopy {
  switch (status) {
    case "loading":
      return { title: t("mobile.library.taskDetailLoading"), description: "" };
    case "offline_not_cached":
      return {
        title: t("mobile.library.taskDetailOfflineTitle"),
        description: t("mobile.library.taskDetailOfflineDescription"),
        action: "retry",
      };
    case "forbidden":
      return {
        title: t("mobile.library.taskDetailForbiddenTitle"),
        description: t("mobile.library.taskDetailForbiddenDescription"),
        action: "close",
      };
    case "not_found":
      return {
        title: t("mobile.library.taskDetailNotFoundTitle"),
        description: t("mobile.library.taskDetailNotFoundDescription"),
        action: "close",
      };
    case "trashed":
      return {
        title: t("mobile.library.taskDetailTrashedTitle"),
        description: t("mobile.library.taskDetailTrashedDescription"),
        action: "close",
      };
    case "error":
      return {
        title: t("mobile.library.taskDetailErrorTitle"),
        description: t("mobile.library.taskDetailErrorDescription"),
        action: "retry",
      };
  }
}

function resolveActionLabel(action: TaskDetailStateCopy["action"], t: TranslateFn): string | undefined {
  if (action === "retry") return t("mobile.common.retry");
  if (action === "close") return t("mobile.common.back");
  return undefined;
}

function resolveActionHandler(
  action: TaskDetailStateCopy["action"],
  onClose: () => void,
  onRetry: () => void,
): (() => void) | undefined {
  if (action === "retry") return onRetry;
  if (action === "close") return onClose;
  return undefined;
}

function resolveStateVariant(status: TaskDetailStateStatus): MobileEmptyStateVariant {
  if (status === "loading") return "loading";
  if (status === "error") return "error";
  return "empty";
}

export interface TaskDetailStateSheetProps {
  readonly visible?: boolean | undefined;
  readonly status: TaskDetailStateStatus;
  readonly onClose: () => void;
  readonly onRetry: () => void;
}

export interface TaskDetailStateContentProps {
  readonly status: TaskDetailStateStatus;
  readonly onClose: () => void;
  readonly onRetry: () => void;
}

/**
 * Shared terminal-state view (loading, offline-not-cached, forbidden, not-found, trashed, error)
 * rendered inside both `TaskDetailStateSheet` and the standalone `/task/[taskId]` screen.
 */
export function TaskDetailStateContent({
  status,
  onClose,
  onRetry,
}: TaskDetailStateContentProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const copy = resolveTaskDetailStateCopy(status, t);
  const actionLabel = resolveActionLabel(copy.action, t);
  const onAction = resolveActionHandler(copy.action, onClose, onRetry);

  return (
    <MobileEmptyState
      testID={`task-detail-state-${status}`}
      variant={resolveStateVariant(status)}
      title={copy.title}
      description={copy.description}
      actionLabel={actionLabel}
      onAction={onAction}
    />
  );
}

/**
 * Explicit terminal-state sheet for a task opened by ID: loading, offline-not-cached,
 * forbidden, not-found/deleted, trashed, and transient failure. It keeps the detail
 * container visible instead of silently closing it and leaving the user on the list.
 */
export function TaskDetailStateSheet({
  visible = true,
  status,
  onClose,
  onRetry,
}: TaskDetailStateSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="half"
      title={t("mobile.library.taskDetailTitle")}
      testID="task-detail-state-sheet"
    >
      <TaskDetailStateContent status={status} onClose={onClose} onRetry={onRetry} />
    </MobileBottomSheet>
  );
}
