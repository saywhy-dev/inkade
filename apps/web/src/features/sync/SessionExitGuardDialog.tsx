import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Checkbox,
} from "@inkade/ui";
import { AlertTriangleIcon, DownloadIcon, RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import { runSyncCallback } from "./sync-presenters.ts";
import type { SessionExitGuardDialogProps } from "./types.ts";

function GuardStatusLines({
  namespaces,
  error,
  backupVerified,
  pending,
  deadLetters,
}: {
  readonly namespaces: number;
  readonly error: string | undefined;
  readonly backupVerified: boolean;
  readonly pending: number;
  readonly deadLetters: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-2 text-xs text-muted-foreground"
      data-testid="session-exit-guard-summary"
    >
      <span>
        {t("sync.sessionExitNamespaceSummary", { namespaces })}
      </span>
      {error ? (
        <span className="text-destructive-text" data-testid="session-exit-guard-error">
          {error}
        </span>
      ) : null}
      {backupVerified ? (
        <span className="text-success" data-testid="session-exit-guard-backup-verified">
          {t("sync.sessionExitBackupVerified", { mutations: pending, deadLetters })}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The single guard modal for every active sign-out / account-switch / server-switch entry point.
 *
 * A purge is only reachable through "sync + re-check" (which must produce a fresh zero-risk report)
 * or the destructive button (which stays disabled until the user explicitly ticks the checkbox).
 * "Cancel" and a failed export leave every local byte untouched.
 */
export function SessionExitGuardDialog({
  open,
  onOpenChange,
  report,
  phase,
  errorMessage,
  backupVerified,
  discardConfirmed,
  onDiscardConfirmedChange,
  onSyncAndExit,
  onExportBackup,
  onConfirmDiscard,
  onCancel,
}: SessionExitGuardDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const totals = report?.totals;
  const unresolved = totals?.all ?? 0;
  const busy = phase === "syncing" || phase === "exporting" || phase === "exiting";
  const isBusy = busy || phase === "checking";

  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogPopup
        className="w-full max-w-2xl overflow-x-hidden"
        data-testid="session-exit-guard-dialog"
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 shrink-0 text-warning-text" />
            <span>{t("sync.sessionExitTitle")}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("sync.sessionExitDesc", {
              pending: totals?.pending ?? 0,
              conflicts: totals?.conflicts ?? 0,
              deadLetters: totals?.deadLetters ?? 0,
              attachments: totals?.attachments ?? 0,
              localDrafts: (totals?.localDrafts ?? 0) + (totals?.createQueueItems ?? 0),
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <GuardStatusLines
          backupVerified={backupVerified}
          deadLetters={totals?.deadLetters ?? 0}
          error={errorMessage}
          namespaces={report?.namespaces.length ?? 0}
          pending={totals?.pending ?? 0}
        />

        {report ? (
          <label className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs">
            <Checkbox
              aria-label={t("sync.sessionExitDiscardToggle", { total: unresolved })}
              checked={discardConfirmed}
              data-testid="session-exit-guard-discard-toggle"
              disabled={isBusy}
              onCheckedChange={(checked) => onDiscardConfirmedChange(Boolean(checked))}
            />
            <span>{t("sync.sessionExitDiscardToggle", { total: unresolved })}</span>
          </label>
        ) : null}

        <AlertDialogFooter className="flex flex-wrap items-center justify-end gap-2">
          <Button
            data-testid="session-exit-guard-cancel"
            disabled={isBusy}
            onClick={onCancel}
            size="sm"
            variant="ghost"
          >
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="session-exit-guard-export"
            disabled={isBusy}
            loading={phase === "exporting"}
            onClick={() => runSyncCallback(onExportBackup, t("common.unknownError"))}
            size="sm"
            variant="outline"
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("sync.sessionExitExportBackup")}</span>
          </Button>
          <Button
            data-testid="session-exit-guard-discard"
            disabled={isBusy || !report || !discardConfirmed}
            loading={phase === "exiting"}
            onClick={() => runSyncCallback(onConfirmDiscard, t("common.unknownError"))}
            size="sm"
            variant="destructive"
          >
            <span>{t("sync.sessionExitDiscardConfirm")}</span>
          </Button>
          <Button
            data-testid="session-exit-guard-sync"
            disabled={isBusy}
            loading={phase === "syncing"}
            onClick={() => runSyncCallback(onSyncAndExit, t("common.unknownError"))}
            size="sm"
            variant="default"
          >
            <RefreshIcon className="size-3.5" />
            <span>{t("sync.sessionExitSyncAndExit")}</span>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
