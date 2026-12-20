import { useInkadeTranslation } from "@inkade/i18n";
import type {
  DiscardAffectedEntitySummary,
  DiscardDependentAction,
  DiscardMutationPreview,
} from "@inkade/sync-engine";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  InlineCallout,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AlertTriangleIcon } from "@inkade/ui/icons";
import type React from "react";

export interface DiscardDialogState {
  readonly mutationId: string;
  readonly preview: DiscardMutationPreview | null;
  readonly dependentAction: DiscardDependentAction;
  readonly stale: boolean;
  readonly submitting: boolean;
  readonly errorMessage: string | null;
}

export function readDiscardPreviewStaleFromError(error: unknown): {
  readonly isStale: boolean;
  readonly latestPreview: DiscardMutationPreview | null;
} {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { readonly code?: unknown }).code !== "DISCARD_PREVIEW_STALE"
  ) {
    return { isStale: false, latestPreview: null };
  }
  const details = (error as { readonly details?: { readonly latestPreview?: unknown } }).details;
  const candidate = details?.latestPreview;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "affectedMutationIds" in candidate &&
    "targetMutationId" in candidate
  ) {
    return { isStale: true, latestPreview: candidate as DiscardMutationPreview };
  }
  return { isStale: true, latestPreview: null };
}

function relationLabelKey(relation: DiscardAffectedEntitySummary["relation"]) {
  if (relation === "same_group") return "sync.settingsDeadLetterDiscardRelationGroup" as const;
  if (relation === "transitive_dependent") {
    return "sync.settingsDeadLetterDiscardRelationDependent" as const;
  }
  return "sync.settingsDeadLetterDiscardRelationTarget" as const;
}

const MAX_LISTED_AFFECTED = 12;

function resolveConfirmLabel(
  kind: "dead_letter" | "blocked_mutation",
  dialog: DiscardDialogState | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const preview = dialog?.preview;
  if (preview && preview.hasDependents) {
    return dialog?.dependentAction === "keep_detached"
      ? t("sync.settingsDeadLetterDiscardConfirmDetach")
      : t("sync.settingsDeadLetterDiscardConfirmAll", { count: preview.totalCount });
  }
  return kind === "blocked_mutation"
    ? t("sync.settingsBlockedDiscard")
    : t("sync.settingsDeadLetterDiscard");
}

export function DeadLetterDiscardDialog({
  kind = "dead_letter",
  dialog,
  pending,
  onSelectAction,
  onConfirm,
  onOpenChange,
}: {
  readonly kind?: "dead_letter" | "blocked_mutation" | undefined;
  readonly dialog: DiscardDialogState | null;
  readonly pending: boolean;
  readonly onSelectAction: (action: DiscardDependentAction) => void;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const preview = dialog?.preview ? dialog.preview : null;
  const hasDependents = Boolean(preview?.hasDependents);
  const canDetach = Boolean(preview?.hasDependents && !preview.isAtomicGroup);
  const titleKey =
    kind === "blocked_mutation"
      ? "sync.settingsBlockedDiscardConfirmTitle"
      : "sync.settingsDeadLetterDiscardConfirmTitle";
  const descKey =
    kind === "blocked_mutation"
      ? "sync.settingsBlockedDiscardConfirmDesc"
      : "sync.settingsDeadLetterDiscardConfirmDesc";
  const confirmLabel = resolveConfirmLabel(kind, dialog, t);

  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && pending) return;
        onOpenChange(nextOpen);
      }}
      open={dialog !== null}
    >
      <AlertDialogPopup data-testid="sync-dead-letter-discard-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t(titleKey)}</AlertDialogTitle>
          <AlertDialogDescription>{t(descKey)}</AlertDialogDescription>
        </AlertDialogHeader>
        {dialog?.stale ? (
          <InlineCallout
            icon={<AlertTriangleIcon />}
            title={t("sync.settingsDeadLetterDiscardStaleWarning")}
            tone="warning"
          />
        ) : null}
        {hasDependents && preview ? (
          <div className="flex flex-col gap-3 text-xs text-foreground">
            <p className="rounded-md border border-border/70 bg-muted/40 p-2.5 leading-relaxed">
              {t("sync.settingsDeadLetterDiscardAffectedSummary", {
                total: preview.totalCount,
                sameGroup: preview.sameGroupCount,
                transitive: preview.transitiveDependentCount,
              })}
            </p>
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("sync.settingsDeadLetterDiscardAffectedListLabel")}
              </span>
              <ul
                className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-border/60 bg-background/60 p-2 font-mono text-[11px]"
                data-testid="discard-affected-list"
              >
                {preview.entitySummaries.slice(0, MAX_LISTED_AFFECTED).map((summary) => (
                  <li className="flex items-center justify-between gap-2" key={summary.mutationId}>
                    <span className="truncate">{summary.mutationId}</span>
                    <span className="shrink-0 font-sans text-muted-foreground">
                      {t(relationLabelKey(summary.relation))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            {preview.isAtomicGroup ? (
              <InlineCallout
                icon={<AlertTriangleIcon />}
                title={t("sync.settingsDeadLetterDiscardAtomicNotice")}
                tone="warning"
              />
            ) : null}
            {canDetach ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("sync.settingsDeadLetterDiscardActionLabel")}
                </span>
                <SegmentedControl
                  aria-label={t("sync.settingsDeadLetterDiscardActionLabel")}
                  className="w-full"
                  size="sm"
                >
                  <SegmentedControlItem
                    className="flex-1"
                    data-testid="dead-letter-action-drop"
                    onClick={() => onSelectAction("drop")}
                    pressed={dialog?.dependentAction === "drop"}
                  >
                    {t("sync.settingsDeadLetterDiscardActionDrop")}
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    className="flex-1"
                    data-testid="dead-letter-action-keep-detached"
                    onClick={() => onSelectAction("keep_detached")}
                    pressed={dialog?.dependentAction === "keep_detached"}
                  >
                    {t("sync.settingsDeadLetterDiscardActionDetach")}
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>
            ) : null}
          </div>
        ) : null}
        {dialog?.errorMessage ? (
          <InlineCallout icon={<AlertTriangleIcon />} title={dialog.errorMessage} tone="danger" />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button disabled={pending} variant="outline" />}>
            {t("common.cancel")}
          </AlertDialogClose>
          <Button
            data-testid="discard-confirm-submit-btn"
            disabled={pending}
            loading={pending}
            onClick={onConfirm}
            variant="destructive"
          >
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
