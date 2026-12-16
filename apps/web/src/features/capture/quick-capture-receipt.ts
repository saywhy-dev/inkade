import { isPrefixedId, ID_PREFIXES, type Space, type SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";

export type QuickCaptureReceiptTargetKind = "document" | "task" | "daily_outline" | "clip";

/**
 * Receipt shown after any QuickCapture commit (`document | task | daily_outline | clip`).
 * Derived strictly from the persisted object, destination name, offline queue state, and
 * attachment binding outcome so the toast never claims a different destination or leaks raw IDs.
 */
export interface QuickCaptureReceipt {
  readonly targetKind: QuickCaptureReceiptTargetKind;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly severity: "success" | "warning";
  readonly partial: boolean;
}

export interface QuickCaptureReceiptInput {
  readonly targetKind?: QuickCaptureReceiptTargetKind | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly spaces: readonly Space[];
  readonly isInbox?: boolean | undefined;
  readonly isOffline: boolean;
  readonly attachmentFailureCount: number;
  readonly documentTitle: string;
  readonly targetDate?: string | undefined;
  readonly projectName?: string | undefined;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

function isOpaqueInternalId(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    isPrefixedId(ID_PREFIXES.document, trimmed) ||
    isPrefixedId(ID_PREFIXES.task, trimmed) ||
    isPrefixedId(ID_PREFIXES.space, trimmed) ||
    isPrefixedId(ID_PREFIXES.project, trimmed) ||
    isPrefixedId(ID_PREFIXES.outlineNode, trimmed)
  );
}

/** Resolves a human-readable destination label without leaking raw internal IDs when avoidable. */
function resolveCaptureSpaceName(
  spaces: readonly Space[],
  spaceId: SpaceId | undefined,
  fallback: string,
): string {
  if (!spaceId) return fallback;
  const match = spaces.find((space) => space.id === spaceId);
  const name = match?.name.trim();
  if (name && name.length > 0) return name;
  return isOpaqueInternalId(spaceId) ? fallback : spaceId;
}

function resolveHumanReadableTitle(rawTitle: string, fallback: string): string {
  const trimmed = rawTitle.trim();
  if (!trimmed || isOpaqueInternalId(trimmed)) return fallback;
  return trimmed;
}

export function buildQuickCaptureReceipt(input: QuickCaptureReceiptInput): QuickCaptureReceipt {
  const targetKind: QuickCaptureReceiptTargetKind =
    input.targetKind ?? (input.isInbox ? "clip" : "document");
  const fallbackTitle = input.t("dialogs.defaultCaptureTitle");
  const description = resolveHumanReadableTitle(input.documentTitle, fallbackTitle);
  const spaceName = resolveCaptureSpaceName(input.spaces, input.spaceId, input.t("inbox.title"));

  if (targetKind === "daily_outline") {
    const dateLabel = input.targetDate?.trim() || "";
    const actionLabel = input.t("dialogs.openTargetDaily");
    if (input.attachmentFailureCount > 0) {
      return {
        targetKind,
        title: input.t("dialogs.partialSaveDailyTitle", {
          date: dateLabel,
          failed: input.attachmentFailureCount,
        }),
        description,
        actionLabel,
        severity: "warning",
        partial: true,
      };
    }
    if (input.isOffline) {
      return {
        targetKind,
        title: input.t("dialogs.queuedOfflineDaily", { date: dateLabel }),
        description,
        actionLabel,
        severity: "success",
        partial: false,
      };
    }
    return {
      targetKind,
      title: dateLabel
        ? input.t("dialogs.appendedToDailyDate", { date: dateLabel })
        : input.t("dialogs.appendedToDaily"),
      description,
      actionLabel,
      severity: "success",
      partial: false,
    };
  }

  if (targetKind === "task") {
    const targetLabel = input.projectName?.trim()
      ? `${spaceName} · ${input.projectName.trim()}`
      : spaceName;
    const actionLabel = input.t("dialogs.openTargetTask");
    if (input.attachmentFailureCount > 0) {
      return {
        targetKind,
        title: input.t("dialogs.partialSaveTaskTitle", {
          target: targetLabel,
          failed: input.attachmentFailureCount,
        }),
        description,
        actionLabel,
        severity: "warning",
        partial: true,
      };
    }
    if (input.isOffline) {
      return {
        targetKind,
        title: input.t("dialogs.queuedOfflineTask", { target: targetLabel }),
        description,
        actionLabel,
        severity: "success",
        partial: false,
      };
    }
    return {
      targetKind,
      title: input.t("dialogs.savedTaskToTarget", { target: targetLabel }),
      description,
      actionLabel,
      severity: "success",
      partial: false,
    };
  }

  const actionLabel =
    targetKind === "clip"
      ? input.t("dialogs.openTargetClip")
      : input.t("dialogs.openTargetDocument");
  if (input.attachmentFailureCount > 0) {
    return {
      targetKind,
      title: input.t("dialogs.partialSaveTitle", {
        space: spaceName,
        failed: input.attachmentFailureCount,
      }),
      description,
      actionLabel,
      severity: "warning",
      partial: true,
    };
  }
  if (input.isOffline) {
    return {
      targetKind,
      title: input.t("dialogs.queuedOfflineForSpace", { space: spaceName }),
      description,
      actionLabel,
      severity: "success",
      partial: false,
    };
  }
  return {
    targetKind,
    title:
      targetKind === "clip"
        ? input.t("dialogs.savedToInbox")
        : input.t("dialogs.savedToSpace", { space: spaceName }),
    description,
    actionLabel,
    severity: "success",
    partial: false,
  };
}
