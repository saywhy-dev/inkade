import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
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
import { useCallback } from "react";
import {
  type GlobalStatusBannerModel,
  type GlobalStatusBannerTone,
  sessionConnectivityStore,
  useSessionConnectivity,
  useTopGlobalBanner,
} from "../../lib/session-connectivity-store.ts";
import { inkadeNotifier } from "./notifier.ts";

export interface GlobalStatusBannerHostProps {
  readonly busy?: boolean | undefined;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onApplyPwaUpdate?: (() => void | Promise<void>) | undefined;
  readonly onDismissPwa?: (() => void) | undefined;
  readonly onDismissSafariItp?: (() => void) | undefined;
  readonly onMigrateDomain?: (() => void | Promise<void>) | undefined;
  readonly onIgnoreDomainMigration?: (() => void) | undefined;
  readonly renderReauthContent?:
    | ((controls: { readonly close: () => void }) => React.ReactNode)
    | undefined;
  readonly className?: string | undefined;
}

const TONE_SURFACE_CLASSES: Readonly<Record<GlobalStatusBannerTone, string>> = {
  danger:
    "border-destructive/35 bg-destructive/10 text-[color-mix(in_oklab,var(--destructive-text)_78%,var(--foreground))]",
  warning:
    "border-warning/35 bg-warning/10 text-[color-mix(in_oklab,var(--warning-text)_78%,var(--foreground))]",
  info:
    "border-info/35 bg-info/10 text-[color-mix(in_oklab,var(--info-text)_78%,var(--foreground))]",
};

function runBannerCallback(
  callback: (() => void | Promise<void>) | undefined,
  fallbackErrorTitle: string,
): void {
  if (!callback) return;
  void Promise.resolve(callback()).catch((err: unknown) => {
    inkadeNotifier.error(fallbackErrorTitle, err);
  });
}

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

interface BannerViewContent {
  readonly icon: React.ReactNode;
  readonly message: string;
  readonly actions: React.ReactNode;
}

interface BannerActionParams {
  readonly busy: boolean;
  readonly t: TranslateFn;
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

function BannerAction(props: {
  readonly label: string;
  readonly icon?: React.ReactNode;
  readonly variant?: "outline" | "destructive-outline" | "ghost";
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly onClick: () => void;
}): React.ReactElement {
  return (
    <Button disabled={props.disabled} loading={props.loading} onClick={props.onClick} size="xs" variant={props.variant ?? "outline"}>
      {props.icon}
      <span>{props.label}</span>
    </Button>
  );
}

function DismissBannerButton(props: { readonly ariaLabel: string; readonly onClick: () => void }): React.ReactElement {
  return (
    <Button aria-label={props.ariaLabel} onClick={props.onClick} size="icon-xs" variant="ghost">
      <CloseIcon className="size-3" />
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
  { readonly kind: "auth_revoked" | "auth_expired" | "offline_local" | "server_unreachable" | "reconnecting" }
>;
type AdvisoryBanner = Extract<
  GlobalStatusBannerModel,
  { readonly kind: "quota_degraded" | "domain_migration" | "pwa_update" | "safari_itp" }
>;

function resolvePrimaryPhaseBanner(banner: PrimaryPhaseBanner, params: BannerActionParams): BannerViewContent {
  const { t, busy } = params;
  switch (banner.kind) {
    case "auth_revoked":
      return {
        icon: <ShieldWarningIcon className="size-3.5 shrink-0" />,
        message: t("connectivity.authRevokedBanner"),
        actions: renderExportEscapeAction(params, "destructive-outline"),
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

function resolveBannerContent(banner: GlobalStatusBannerModel, params: BannerActionParams): BannerViewContent {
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

function ReauthModalDialog(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly renderReauthContent?: ((controls: { readonly close: () => void }) => React.ReactNode) | undefined;
  readonly t: TranslateFn;
}): React.ReactElement {
  return (
    <Dialog onOpenChange={(nextOpen) => { if (!nextOpen) props.onClose(); }} open={props.open}>
      <DialogPopup className="w-full max-w-md" data-testid="reauth-modal-dialog">
        <DialogHeader>
          <DialogTitle>{props.t("connectivity.reauthModalTitle")}</DialogTitle>
          <DialogDescription>{props.t("connectivity.reauthModalDesc")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.renderReauthContent ? (
            props.renderReauthContent({ close: props.onClose })
          ) : (
            <div className="flex justify-end">
              <Button onClick={props.onOpenRelogin ?? props.onClose} size="sm" variant="outline">
                <LoginIcon className="size-3.5" />
                <span>{props.t("connectivity.reauthSignInBtn")}</span>
              </Button>
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** Single-channel global status banner host (`Budget = 1`, `min-h-9`) + in-place re-auth modal slot. */
export function GlobalStatusBannerHost(props: GlobalStatusBannerHostProps): React.ReactElement | null {
  const { busy = false, onOpenRelogin, onDismissPwa, onDismissSafariItp, onIgnoreDomainMigration } = props;
  const { t } = useInkadeTranslation();
  const banner = useTopGlobalBanner();
  const { reauthModalOpen } = useSessionConnectivity();

  const handleReloginClick = useCallback(() => {
    if (onOpenRelogin) {
      onOpenRelogin();
      return;
    }
    sessionConnectivityStore.openReauthModal();
  }, [onOpenRelogin]);

  const handleDismissPwa = useCallback(() => {
    sessionConnectivityStore.setPwaUpdate({ dismissed: true });
    onDismissPwa?.();
  }, [onDismissPwa]);

  const handleDismissSafariItp = useCallback(() => {
    sessionConnectivityStore.setSafariItp({ dismissed: true });
    onDismissSafariItp?.();
  }, [onDismissSafariItp]);

  const handleIgnoreDomainMigration = useCallback(() => {
    const current = sessionConnectivityStore.getState().domainMigration;
    if (current) sessionConnectivityStore.setDomainMigration({ ...current, ignored: true });
    onIgnoreDomainMigration?.();
  }, [onIgnoreDomainMigration]);

  const handleDismissQuota = useCallback(() => sessionConnectivityStore.setQuotaDegradedLevel(0), []);
  const handleCloseReauth = useCallback(() => sessionConnectivityStore.closeReauthModal(), []);

  if (!banner && !reauthModalOpen) return null;

  const content = banner
    ? resolveBannerContent(banner, {
        busy,
        t,
        onRetryConnection: props.onRetryConnection,
        onReloginClick: handleReloginClick,
        onExportEscapeZip: props.onExportEscapeZip,
        onOpenSyncSettings: props.onOpenSyncSettings,
        onApplyPwaUpdate: props.onApplyPwaUpdate,
        onDismissPwa: handleDismissPwa,
        onDismissSafariItp: handleDismissSafariItp,
        onMigrateDomain: props.onMigrateDomain,
        onIgnoreDomainMigration: handleIgnoreDomainMigration,
        onDismissQuota: handleDismissQuota,
      })
    : null;

  return (
    <>
      {banner && content ? (
        <div
          className={cn(
            "flex min-h-9 w-full shrink-0 items-center justify-between gap-3 border-b px-3 py-1.5 text-xs",
            TONE_SURFACE_CLASSES[banner.tone],
            props.className,
          )}
          data-banner-kind={banner.kind}
          data-testid="global-status-banner"
          data-tone={banner.tone}
          role={banner.tone === "danger" ? "alert" : "status"}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {content.icon}
            <span className="min-w-0 truncate font-medium">{content.message}</span>
          </div>
          {content.actions ? <div className="flex shrink-0 items-center gap-1.5">{content.actions}</div> : null}
        </div>
      ) : null}
      <ReauthModalDialog
        onClose={handleCloseReauth}
        onOpenRelogin={onOpenRelogin}
        open={reauthModalOpen}
        renderReauthContent={props.renderReauthContent}
        t={t}
      />
    </>
  );
}
