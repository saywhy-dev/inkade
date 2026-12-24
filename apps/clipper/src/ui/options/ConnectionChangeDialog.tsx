import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  HoldConfirmButton,
} from "@inkade/ui/primitives";
import { ArchiveIcon, DownloadIcon, PlugIcon, TrashIcon } from "@inkade/ui/icons";
import type {
  ClipperConnectionConflict,
  ClipperConnectionDisposition,
} from "../../core/connection-gate.ts";

export interface ConnectionChangeDialogProps {
  readonly open: boolean;
  readonly conflict: ClipperConnectionConflict | null;
  readonly busy: ClipperConnectionDisposition | null;
  readonly backupExported: boolean;
  readonly onDecide: (disposition: ClipperConnectionDisposition) => void;
  readonly onCancel: () => void;
}

type MigrationReasonTranslationKey =
  | "clipper.connectionChangeIdentitySame"
  | "clipper.connectionChangeIdentityPrincipalMismatch"
  | "clipper.connectionChangeIdentityWorkspaceMismatch"
  | "clipper.connectionChangeIdentityReadOnly"
  | "clipper.connectionChangeIdentityUnverified";

function migrationReasonKey(conflict: ClipperConnectionConflict): MigrationReasonTranslationKey {
  switch (conflict.identity.migrationBlockedReason) {
    case null:
      return "clipper.connectionChangeIdentitySame";
    case "principal-mismatch":
      return "clipper.connectionChangeIdentityPrincipalMismatch";
    case "workspace-mismatch":
      return "clipper.connectionChangeIdentityWorkspaceMismatch";
    case "read-only":
      return "clipper.connectionChangeIdentityReadOnly";
    default:
      return "clipper.connectionChangeIdentityUnverified";
  }
}

/**
 * Explicit decision surface for a connection change that would orphan unsent clips.
 *
 * Nothing is written until the user picks an action here: migration is only offered when the
 * background gate proved same principal + same workspace + write permission, and the destructive
 * "discard" action stays disabled until a verifiable backup has been exported.
 */
export function ConnectionChangeDialog({
  open,
  conflict,
  busy,
  backupExported,
  onDecide,
  onCancel,
}: ConnectionChangeDialogProps) {
  const { t } = useInkadeTranslation();
  const pendingCount = conflict
    ? conflict.counts.total - conflict.counts.drafts
    : 0;
  const canMigrate = conflict?.identity.migrationAllowed === true;
  const disabled = busy !== null;

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && !disabled) onCancel();
      }}
      open={open}
    >
      <DialogPopup className="max-w-lg" data-testid="connection-change-dialog">
        <DialogHeader>
          <DialogTitle>{t("clipper.connectionChangeTitle")}</DialogTitle>
          <DialogDescription>
            {t("clipper.connectionChangeDesc", {
              queue: pendingCount,
              drafts: conflict?.counts.drafts ?? 0,
            })}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant="secondary">
              {t("clipper.connectionChangePendingBadge", {
                count: (conflict?.counts.pending ?? 0) + (conflict?.counts.retryWait ?? 0),
              })}
            </Badge>
            {conflict && conflict.counts.deadLetter > 0 ? (
              <Badge size="sm" variant="outline">
                {t("clipper.connectionChangeDeadLetterBadge", {
                  count: conflict.counts.deadLetter,
                })}
              </Badge>
            ) : null}
            {conflict && conflict.counts.drafts > 0 ? (
              <Badge size="sm" variant="outline">
                {t("clipper.connectionChangeDraftBadge", { count: conflict.counts.drafts })}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-col gap-1 rounded-md bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
            <strong className="text-foreground">
              {t("clipper.connectionChangeIdentityHeading")}
            </strong>
            <span>{conflict ? t(migrationReasonKey(conflict)) : null}</span>
          </div>

          <p className="text-xs text-muted-foreground">
            {t("clipper.connectionChangeArchiveHint")}
          </p>
          <p className="text-xs text-muted-foreground">
            {backupExported
              ? t("clipper.connectionChangeBackupReady")
              : t("clipper.connectionChangeDiscardNeedsBackup")}
          </p>
        </DialogPanel>

        <DialogFooter className="flex flex-col gap-2 sm:flex-col sm:items-stretch sm:justify-start">
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {canMigrate ? (
              <Button
                disabled={disabled}
                onClick={() => onDecide("migrate")}
                size="sm"
                type="button"
              >
                <PlugIcon className="size-3.5" />
                <span>{t("clipper.connectionChangeMigrateBtn")}</span>
              </Button>
            ) : null}
            <Button
              disabled={disabled}
              onClick={() => onDecide("archive")}
              size="sm"
              type="button"
              variant="outline"
            >
              <ArchiveIcon className="size-3.5" />
              <span>{t("clipper.connectionChangeArchiveBtn")}</span>
            </Button>
            <Button
              disabled={disabled}
              onClick={() => onDecide("export")}
              size="sm"
              type="button"
              variant="outline"
            >
              <DownloadIcon className="size-3.5" />
              <span>{t("clipper.connectionChangeExportBtn")}</span>
            </Button>
            <HoldConfirmButton
              disabled={disabled || !backupExported}
              holdingLabel={t("clipper.connectionChangeDiscardHolding")}
              onConfirm={() => onDecide("discard")}
              size="sm"
            >
              <TrashIcon className="size-3.5" />
              <span>{t("clipper.connectionChangeDiscardBtn")}</span>
            </HoldConfirmButton>
          </div>
          <div className="flex w-full items-center justify-between gap-2">
            {busy ? (
              <span className="text-xs text-muted-foreground">
                {t("clipper.connectionChangeBusy")}
              </span>
            ) : (
              <span />
            )}
            <Button
              disabled={disabled}
              onClick={onCancel}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("common.cancel")}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
