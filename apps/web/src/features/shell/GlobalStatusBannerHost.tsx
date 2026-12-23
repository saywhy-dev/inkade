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
import { LoginIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback } from "react";
import {
  type GlobalStatusBannerKind,
  type GlobalStatusBannerTone,
  sessionConnectivityStore,
  useSessionConnectivity,
  useTopGlobalBanner,
} from "../../lib/session-connectivity-store.ts";
import { type BannerTranslateFn, resolveBannerContent } from "./banner-content-resolver.tsx";

/**
 * Routine offline, server-unreachable, reconnecting, and local-storage degraded states are
 * owned exclusively by the header `SyncStatusPill` popover so the user never sees stacked
 * duplicate offline notices. Fatal/unrecoverable blockers and workspace advisories remain here.
 */
const CONVERGED_TO_SYNC_PILL_BANNER_KINDS: ReadonlySet<GlobalStatusBannerKind> = new Set([
  "offline_local",
  "server_unreachable",
  "reconnecting",
  "sync_degraded",
]);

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
    "border-destructive-border bg-destructive-subtle text-[color-mix(in_oklab,var(--destructive-text)_78%,var(--foreground))]",
  warning:
    "border-warning-border bg-warning-subtle text-[color-mix(in_oklab,var(--warning-text)_78%,var(--foreground))]",
  info:
    "border-info-border bg-info-subtle text-[color-mix(in_oklab,var(--info-text)_78%,var(--foreground))]",
};

function ReauthModalDialog(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpenRelogin?: (() => void) | undefined;
  readonly renderReauthContent?: ((controls: { readonly close: () => void }) => React.ReactNode) | undefined;
  readonly t: BannerTranslateFn;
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
  const topBanner = useTopGlobalBanner();
  const banner =
    topBanner && !CONVERGED_TO_SYNC_PILL_BANNER_KINDS.has(topBanner.kind) ? topBanner : null;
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
