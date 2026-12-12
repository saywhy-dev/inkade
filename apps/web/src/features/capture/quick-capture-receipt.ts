import type { Space, SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";

/**
 * Receipt shown after a quick-capture document commit. It is derived from the document that was
 * actually written (space + mode), the offline queue state and the attachment binding outcome, so
 * the toast can never claim a different destination than the persisted record.
 */
export interface QuickCaptureReceipt {
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly severity: "success" | "warning";
  readonly partial: boolean;
}

export interface QuickCaptureReceiptInput {
  readonly spaceId: SpaceId;
  readonly spaces: readonly Space[];
  readonly isInbox: boolean;
  readonly isOffline: boolean;
  readonly attachmentFailureCount: number;
  readonly documentTitle: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

/** Resolves the persisted space name, falling back to the raw id instead of inventing a label. */
export function resolveCaptureSpaceName(spaces: readonly Space[], spaceId: SpaceId): string {
  const match = spaces.find((space) => space.id === spaceId);
  const name = match?.name.trim();
  return name && name.length > 0 ? name : spaceId;
}

export function buildQuickCaptureReceipt(input: QuickCaptureReceiptInput): QuickCaptureReceipt {
  const spaceName = resolveCaptureSpaceName(input.spaces, input.spaceId);
  const actionLabel = input.t("dialogs.openTargetDocument");
  const description = input.documentTitle;
  if (input.attachmentFailureCount > 0) {
    return {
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
      title: input.t("dialogs.queuedOfflineForSpace", { space: spaceName }),
      description,
      actionLabel,
      severity: "success",
      partial: false,
    };
  }
  return {
    title: input.isInbox
      ? input.t("dialogs.savedToInbox")
      : input.t("dialogs.savedToSpace", { space: spaceName }),
    description,
    actionLabel,
    severity: "success",
    partial: false,
  };
}
