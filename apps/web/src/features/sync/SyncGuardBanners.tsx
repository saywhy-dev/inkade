import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  cn,
  InlineCallout,
} from "@inkade/ui";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  DownloadIcon,
  InfoCircleIcon,
  LoginIcon,
  RefreshIcon,
  ServerUpdateIcon,
  ShieldWarningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { runSyncCallback } from "./sync-presenters.ts";
import type {
  AccountSwitchGuardDialogProps,
  AuthSyncBannerProps,
  DomainMigrationBannerProps,
  PwaUpdatePromptBannerProps,
  QuotaDegradedBannerProps,
  SafariItpNoticeBannerProps,
} from "./types.ts";

/**
 * Auth lifecycle guard banner separating 401 SESSION_EXPIRED (amber, preserves all local stores)
 * from 401 TOKEN_REVOKED (destructive, wipes read-only replica and isolates outbox for escape).
 */
export function AuthSyncBanner({
  action,
  busy = false,
  onSignInToResume,
  onExportEscapeZip,
  className,
}: AuthSyncBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!action) return null;

  const isExpired = action.kind === "session_expired";

  return (
    <InlineCallout
      actions={
        isExpired ? (
          onSignInToResume ? (
            <Button
              disabled={busy}
              loading={busy}
              onClick={() => runSyncCallback(onSignInToResume, t("common.unknownError"))}
              size="xs"
              variant="default"
            >
              <LoginIcon className="size-3.5" />
              <span>{t("sync.authSignInToResume")}</span>
            </Button>
          ) : null
        ) : onExportEscapeZip ? (
          <Button
            disabled={busy}
            loading={busy}
            onClick={() => runSyncCallback(onExportEscapeZip, t("common.unknownError"))}
            size="xs"
            variant="destructive"
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("sync.actionExportEscapeZip")}</span>
          </Button>
        ) : null
      }
      className={className}
      icon={
        isExpired ? (
          <AlertTriangleIcon className="size-4" />
        ) : (
          <ShieldWarningIcon className="size-4" />
        )
      }
      testId={isExpired ? "auth-sync-expired-banner" : "auth-sync-revoked-banner"}
      title={isExpired ? t("sync.authExpiredTitle") : t("sync.authRevokedTitle")}
      tone={isExpired ? "warning" : "danger"}
    >
      {isExpired ? t("sync.authExpiredDesc") : t("sync.authRevokedDesc")}
    </InlineCallout>
  );
}

/**
 * Non-blocking PWA safe-update prompt ensuring dirty drafts / outbox are flushed before reload.
 */
export function PwaUpdatePromptBanner({
  updateAvailable,
  hasPendingOrDirty = false,
  updating = false,
  onUpdateSafely,
  onDismissLater,
  className,
}: PwaUpdatePromptBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!updateAvailable) return null;

  return (
    <InlineCallout
      actions={
        <>
          <Button
            disabled={updating}
            onClick={onDismissLater}
            size="xs"
            variant="ghost"
          >
            <span>{t("sync.pwaUpdateLater")}</span>
          </Button>
          <Button
            disabled={updating}
            loading={updating}
            onClick={() => runSyncCallback(onUpdateSafely, t("common.unknownError"))}
            size="xs"
            variant="default"
          >
            <RefreshIcon className="size-3.5" />
            <span>{t("sync.pwaUpdateNow")}</span>
          </Button>
        </>
      }
      className={className}
      icon={<ServerUpdateIcon className="size-4" />}
      testId="pwa-update-prompt-banner"
      title={t("sync.pwaUpdateTitle")}
      tone={hasPendingOrDirty ? "warning" : "info"}
    >
      {hasPendingOrDirty ? t("sync.pwaUpdateDirtyDesc") : t("sync.pwaUpdateCleanDesc")}
    </InlineCallout>
  );
}

/**
 * Calm dismissible Safari ITP 7-day storage eviction notice with optional escape export action.
 */
export function SafariItpNoticeBanner({
  showSafariItpNotice,
  hasPendingOutbox = false,
  exportingEscape = false,
  onDismiss,
  onExportEscapeZip,
  className,
}: SafariItpNoticeBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!showSafariItpNotice) return null;

  return (
    <InlineCallout
      actions={
        hasPendingOutbox && onExportEscapeZip ? (
          <Button
            disabled={exportingEscape}
            loading={exportingEscape}
            onClick={() => runSyncCallback(onExportEscapeZip, t("common.unknownError"))}
            size="xs"
            variant="outline"
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("sync.actionExportEscapeZip")}</span>
          </Button>
        ) : undefined
      }
      className={className}
      dismissLabel={t("sync.safariItpDismissAria")}
      icon={<InfoCircleIcon className="size-4" />}
      onDismiss={onDismiss}
      testId="safari-itp-notice-banner"
      title={t("sync.safariItpTitle")}
      tone="warning"
    >
      {t("sync.safariItpDesc")}
    </InlineCallout>
  );
}

/**
 * Reports L1/L2/L3 cache degradation under storage quota pressure while reassuring Outbox safety.
 */
export function QuotaDegradedBanner({
  quotaDegradedLevel,
  onOpenSyncSettings,
  onExportEscapeZip,
  onDismiss,
  className,
}: QuotaDegradedBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (quotaDegradedLevel === 0) return null;

  let levelDesc: string;
  if (quotaDegradedLevel === 1) {
    levelDesc = t("sync.quotaLevel1Desc");
  } else if (quotaDegradedLevel === 2) {
    levelDesc = t("sync.quotaLevel2Desc");
  } else {
    levelDesc = t("sync.quotaLevel3Desc");
  }

  return (
    <InlineCallout
      actions={
        <>
          {onExportEscapeZip ? (
            <Button
              onClick={() => runSyncCallback(onExportEscapeZip, t("common.unknownError"))}
              size="xs"
              variant="outline"
            >
              <DownloadIcon className="size-3.5" />
              <span>{t("sync.actionExportEscapeZip")}</span>
            </Button>
          ) : null}
          {onOpenSyncSettings ? (
            <Button onClick={onOpenSyncSettings} size="xs" variant="ghost">
              <span>{t("sync.actionOpenSettings")}</span>
            </Button>
          ) : null}
        </>
      }
      className={className}
      dismissLabel={t("sync.quotaDismissAria")}
      icon={<AlertCircleIcon className="size-4" />}
      onDismiss={onDismiss}
      testId="quota-degraded-banner"
      title={t("sync.quotaBannerTitle", { level: quotaDegradedLevel })}
      tone={quotaDegradedLevel === 3 ? "danger" : "warning"}
    >
      <span className="flex flex-col gap-0.5">
        <span>{levelDesc}</span>
        <span>{t("sync.quotaOutboxProtectedHint")}</span>
      </span>
    </InlineCallout>
  );
}

/**
 * Prompts to migrate a pending offline outbox when serverOrigin changes while serverInstanceId matches.
 */
export function DomainMigrationBanner({
  domainMigration,
  migrating = false,
  onMigrateQueue,
  onIgnore,
  className,
}: DomainMigrationBannerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!domainMigration || !domainMigration.migrated) return null;

  return (
    <InlineCallout
      actions={
        <>
          <Button disabled={migrating} onClick={onIgnore} size="xs" variant="ghost">
            <span>{t("sync.domainMigrationIgnore")}</span>
          </Button>
          <Button
            disabled={migrating}
            loading={migrating}
            onClick={() => runSyncCallback(onMigrateQueue, t("common.unknownError"))}
            size="xs"
            variant="default"
          >
            <span>{t("sync.domainMigrationAction")}</span>
          </Button>
        </>
      }
      className={cn(className)}
      icon={<InfoCircleIcon className="size-4" />}
      testId="domain-migration-banner"
      title={t("sync.domainMigrationTitle")}
      tone="info"
    >
      {t("sync.domainMigrationDesc", {
        previousOrigin: domainMigration.previousOrigin,
        nextOrigin: domainMigration.nextOrigin,
      })}
    </InlineCallout>
  );
}

/**
 * 3-choice guard modal triggered before switching accounts or servers with a non-empty Outbox:
 * "Sync first" | "Export escape bundle" | "Discard & switch".
 */
export function AccountSwitchGuardDialog({
  open,
  onOpenChange,
  guard,
  busyAction = null,
  onSyncFirst,
  onExportEscapeBundle,
  onDiscardAndSwitch,
}: AccountSwitchGuardDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pending = guard?.pendingCount ?? 0;
  const deadLetters = guard?.deadLetterCount ?? 0;
  const blobs = guard?.pendingBlobCount ?? 0;
  const isBusy = busyAction !== null;

  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogPopup
        className="w-full max-w-lg overflow-x-hidden"
        data-testid="account-switch-guard-dialog"
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 shrink-0 text-warning-text" />
            <span>{t("sync.accountSwitchTitle")}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("sync.accountSwitchDesc", { pending, deadLetters, blobs })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <AlertDialogFooter className="flex flex-wrap items-center justify-end gap-2">
          <AlertDialogClose render={<Button disabled={isBusy} size="sm" variant="ghost" />}>
            {t("common.cancel")}
          </AlertDialogClose>
          <Button
            disabled={isBusy}
            loading={busyAction === "export"}
            onClick={() =>
              runSyncCallback(onExportEscapeBundle, t("common.unknownError"))
            }
            size="sm"
            variant="outline"
          >
            <DownloadIcon className="size-3.5" />
            <span>{t("sync.accountSwitchExportEscape")}</span>
          </Button>
          <Button
            disabled={isBusy}
            loading={busyAction === "discard"}
            onClick={() =>
              runSyncCallback(onDiscardAndSwitch, t("common.unknownError"))
            }
            size="sm"
            variant="destructive"
          >
            <span>{t("sync.accountSwitchDiscard")}</span>
          </Button>
          <Button
            disabled={isBusy}
            loading={busyAction === "sync"}
            onClick={() => runSyncCallback(onSyncFirst, t("common.unknownError"))}
            size="sm"
            variant="default"
          >
            <RefreshIcon className="size-3.5" />
            <span>{t("sync.accountSwitchSyncFirst")}</span>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
