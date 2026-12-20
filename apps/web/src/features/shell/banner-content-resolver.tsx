import type { useInkadeTranslation } from "@inkade/i18n";
import { Button, resolveUserFacingError } from "@inkade/ui";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CloseIcon,
  DownloadIcon,
  InfoCircleIcon,
  LoginIcon,
  RefreshIcon,
  ServerUpdateIcon,
  ShieldWarningIcon,
  WifiOffIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { GlobalStatusBannerModel } from "../../lib/session-connectivity-store.ts";
import { inkadeNotifier } from "./notifier.ts";

export type BannerTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface BannerViewContent {
  readonly icon: React.ReactNode;
  readonly message: string;
  readonly actions: React.ReactNode;
}

export interface BannerActionParams {
  readonly busy: boolean;
  readonly t: BannerTranslateFn;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
  readonly onReloginClick: () => void;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onApplyPwaUpdate?: (() => void | Promise<void>) | undefined;
  readonly onDismissPwa: () => void;
  readonly onDismissSafariItp: () => void;
  readonly onMigrateDomain?: (() => void | Promise<void>) | undefined;
  readonly onIgnoreDomainMigration: () => void;
  readonly onDismissQuota: () => void;
}

function runBannerCallback(
  callback: (() => void | Promise<void>) | undefined,
  fallbackErrorTitle: string,
): void {
  if (!callback) return;
  void Promise.resolve(callback()).catch((err: unknown) => {
    inkadeNotifier.error(fallbackErrorTitle, err);
  });
}

function BannerAction(props: {
  readonly label: string;
  readonly icon?: React.ReactNode;
  readonly variant?: "outline" | "destructive-outline" | "ghost";
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
}): React.ReactElement {
  return (
    <Button
      disabled={props.disabled}
      loading={props.loading}
      onClick={props.onClick}
      size="xs"
      variant={props.variant ?? "outline"}
    >
      {props.icon}
      <span>{props.label}</span>
    </Button>
  );
}

function DismissBannerButton(props: { readonly ariaLabel: string; readonly onClick: () => void }): React.ReactElement {
  return (
    <Button aria-label={props.ariaLabel} onClick={props.onClick} size="icon-xs" variant="ghost">
      <CloseIcon />
    </Button>
  );
}

function renderExportEscapeAction(
  params: BannerActionParams,
  variant: "outline" | "destructive-outline" | "ghost" = "outline",
): React.ReactNode {
  if (!params.onExportEscapeZip) return null;
  const fallbackErr = params.t("common.unknownError");
  return (
    <BannerAction
      disabled={params.busy}
      icon={<DownloadIcon className="size-3.5" />}
      label={params.t("connectivity.exportEscapeBtn")}
      loading={variant === "destructive-outline" && params.busy}
      onClick={() => runBannerCallback(params.onExportEscapeZip, fallbackErr)}
      variant={variant}
    />
  );
}

function renderRetryAction(params: BannerActionParams, variant: "outline" | "ghost" = "outline"): React.ReactNode {
  if (!params.onRetryConnection) return null;
  const fallbackErr = params.t("common.unknownError");
  return (
    <BannerAction
      disabled={params.busy}
      icon={variant === "outline" ? <RefreshIcon className="size-3.5" /> : undefined}
      label={params.t("connectivity.retryNowBtn")}
      loading={params.busy}
      onClick={() => runBannerCallback(params.onRetryConnection, fallbackErr)}
      variant={variant}
    />
  );
}

type PrimaryPhaseBanner = Extract<
  GlobalStatusBannerModel,
  {
    readonly kind:
      | "auth_revoked"
      | "auth_expired"
      | "protocol_mismatch"
      | "offline_local"
      | "server_unreachable"
      | "reconnecting"
      | "sync_degraded";
  }
>;
type AdvisoryBanner = Extract<
  GlobalStatusBannerModel,
  {
    readonly kind:
      | "quota_degraded"
      | "domain_migration"
      | "pwa_update"
      | "safari_itp";
  }
>;

function resolveProtocolMismatchBannerReason(
  reason: string | null | undefined,
  t: BannerTranslateFn,
): string {
  switch (reason) {
    case "legacy_outbox_mutations":
      return t("sync.protocolReasonLegacyOutbox");
    case "legacy_pending_blobs":
      return t("sync.protocolReasonLegacyBlobs");
    case "legacy_uncommitted_drafts":
      return t("sync.protocolReasonLegacyDrafts");
    case "protocol_version_mismatch":
      return t("sync.protocolReasonVersionMismatch");
    case "workspace_schema_regression":
      return t("sync.protocolMismatchWorkspaceSchemaDesc");
    default:
      return reason
        ? t("sync.protocolReasonUnknown")
        : t("sync.quotaOutboxProtectedHint");
  }
}

function resolvePrimaryPhaseBanner(banner: PrimaryPhaseBanner, params: BannerActionParams): BannerViewContent {
  const { t, busy } = params;
  switch (banner.kind) {
    case "auth_revoked":
      return {
        icon: <ShieldWarningIcon className="size-3.5 shrink-0" />,
        message: banner.purgeError
          ? `${t("connectivity.authRevokedBanner")} · ${resolveUserFacingError(banner.purgeError, { fallbackDescription: t("auth.revokedSessionPurgeFailed") }).description}`
          : t("connectivity.authRevokedBanner"),
        actions: renderExportEscapeAction(params, "destructive-outline"),
      };
    case "protocol_mismatch":
      return {
        icon: <ShieldWarningIcon className="size-3.5 shrink-0" />,
        message: `${t("sync.protocolMismatchTitle")} · ${resolveProtocolMismatchBannerReason(banner.reason, t)}`,
        actions: (
          <>
            {renderExportEscapeAction(params, "destructive-outline")}
            {params.onOpenSyncSettings ? (
              <BannerAction label={t("sync.actionOpenSettings")} onClick={params.onOpenSyncSettings} variant="ghost" />
            ) : null}
          </>
        ),
      };
    case "auth_expired":
      return {
        icon: <AlertTriangleIcon className="size-3.5 shrink-0" />,
        message: t("connectivity.authExpiredBanner"),
        actions: (
          <>
            {renderExportEscapeAction(params, "ghost")}
            <BannerAction
              disabled={busy}
              icon={<LoginIcon className="size-3.5" />}
              label={t("connectivity.reloginResumeBtn")}
              loading={busy}
              onClick={params.onReloginClick}
            />
          </>
        ),
      };
    case "offline_local":
    case "server_unreachable":
      return {
        icon: <WifiOffIcon className="size-3.5 shrink-0" />,
        message: banner.kind === "offline_local" ? t("connectivity.offlineLocalBanner") : t("connectivity.serverUnreachableBanner"),
        actions: renderRetryAction(params, "outline"),
      };
    case "reconnecting":
      return {
        icon: <RefreshIcon className="size-3.5 shrink-0" />,
        message: t("connectivity.reconnectingBanner", { attempt: banner.attempt }),
        actions: renderRetryAction(params, "ghost"),
      };
    case "sync_degraded":
      return {
        icon: <AlertTriangleIcon className="size-3.5 shrink-0" />,
        message:
          banner.degradedKind === "opfs_locked"
            ? t("connectivity.opfsLockedBanner")
            : t("connectivity.degradedStorageBanner"),
        actions: (
          <>
            {renderRetryAction(params, "outline")}
            {params.onOpenSyncSettings ? (
              <BannerAction label={t("sync.actionOpenSettings")} onClick={params.onOpenSyncSettings} variant="ghost" />
            ) : null}
          </>
        ),
      };
  }
}

function resolveAdvisoryBanner(banner: AdvisoryBanner, params: BannerActionParams): BannerViewContent {
  const { t, busy } = params;
  const fallbackErr = t("common.unknownError");
  switch (banner.kind) {
    case "quota_degraded":
      return {
        icon: <AlertCircleIcon className="size-3.5 shrink-0" />,
        message: t("sync.quotaBannerTitle", { level: banner.level }),
        actions: (
          <>
            {renderExportEscapeAction(params, "outline")}
            {params.onOpenSyncSettings ? (
              <BannerAction label={t("sync.actionOpenSettings")} onClick={params.onOpenSyncSettings} variant="ghost" />
            ) : null}
            <DismissBannerButton ariaLabel={t("sync.quotaDismissAria")} onClick={params.onDismissQuota} />
          </>
        ),
      };
    case "domain_migration":
      return {
        icon: <InfoCircleIcon className="size-3.5 shrink-0" />,
        message: t("sync.domainMigrationDesc", { previousOrigin: banner.previousOrigin, nextOrigin: banner.nextOrigin }),
        actions: (
          <>
            <BannerAction disabled={busy} label={t("sync.domainMigrationIgnore")} onClick={params.onIgnoreDomainMigration} variant="ghost" />
            {params.onMigrateDomain ? (
              <BannerAction disabled={busy} label={t("sync.domainMigrationAction")} loading={busy} onClick={() => runBannerCallback(params.onMigrateDomain, fallbackErr)} />
            ) : null}
          </>
        ),
      };
    case "pwa_update":
      return {
        icon: <ServerUpdateIcon className="size-3.5 shrink-0" />,
        message: banner.hasPendingOrDirty ? t("sync.pwaUpdateDirtyDesc") : t("sync.pwaUpdateTitle"),
        actions: (
          <>
            <BannerAction disabled={busy || banner.updating} label={t("sync.pwaUpdateLater")} onClick={params.onDismissPwa} variant="ghost" />
            {params.onApplyPwaUpdate ? (
              <BannerAction
                disabled={busy || banner.updating}
                icon={<RefreshIcon className="size-3.5" />}
                label={t("sync.pwaUpdateNow")}
                loading={banner.updating}
                onClick={() => runBannerCallback(params.onApplyPwaUpdate, fallbackErr)}
              />
            ) : null}
          </>
        ),
      };
    case "safari_itp":
      return {
        icon: <InfoCircleIcon className="size-3.5 shrink-0" />,
        message: t("sync.safariItpTitle"),
        actions: (
          <>
            {banner.hasPendingOutbox ? renderExportEscapeAction(params, "outline") : null}
            <DismissBannerButton ariaLabel={t("sync.safariItpDismissAria")} onClick={params.onDismissSafariItp} />
          </>
        ),
      };
  }
}

export function resolveBannerContent(banner: GlobalStatusBannerModel, params: BannerActionParams): BannerViewContent {
  if (
    banner.kind === "quota_degraded" ||
    banner.kind === "domain_migration" ||
    banner.kind === "pwa_update" ||
    banner.kind === "safari_itp"
  ) {
    return resolveAdvisoryBanner(banner, params);
  }
  return resolvePrimaryPhaseBanner(banner, params);
}
