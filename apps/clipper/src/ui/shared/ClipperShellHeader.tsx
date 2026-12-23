import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui/primitives";
import { InkadeLogo, PlugIcon, RefreshIcon, SettingsIcon } from "@inkade/ui/icons";
import type React from "react";

export interface ClipperConnectionDetail {
  readonly error?: string | undefined;
  readonly authExpired?: boolean | undefined;
  readonly onRetryConnect?: (() => void) | undefined;
  readonly onOpenOptions?: (() => void) | undefined;
  readonly onOneClickPair?: (() => void) | undefined;
}

export interface ClipperShellHeaderProps {
  readonly offlineCount: number;
  readonly deadLetterCount?: number | undefined;
  readonly flushingOffline: boolean;
  readonly isConfigured: boolean;
  readonly onFlushOffline: () => void;
  readonly onOpenDeadLetter?: (() => void) | undefined;
  readonly connectionBadge?:
    | {
        readonly connected: boolean;
        readonly connecting: boolean;
      }
    | undefined;
  readonly connectionDetail?: ClipperConnectionDetail | undefined;
  readonly actions?: React.ReactNode | undefined;
}

export function ClipperShellHeader({
  offlineCount,
  deadLetterCount = 0,
  flushingOffline,
  isConfigured,
  onFlushOffline,
  onOpenDeadLetter,
  connectionBadge,
  connectionDetail,
  actions,
}: ClipperShellHeaderProps) {
  const { t } = useInkadeTranslation();

  const renderConnectionBadge = (): React.ReactNode => {
    if (!connectionBadge) return null;
    let badgeVariant: "success" | "destructive" | "warning" = "warning";
    let dotClass = "bg-warning";
    let badgeLabel = t("clipper.disconnectedBadge");
    if (connectionBadge.connected) {
      badgeVariant = "success";
      dotClass = "bg-success";
      badgeLabel = t("clipper.connectedBadge");
    } else if (isConfigured) {
      badgeVariant = "destructive";
      dotClass = "bg-destructive";
      badgeLabel = t("clipper.connectionErrorBadge");
    }
    if (connectionBadge.connecting) {
      dotClass = "bg-primary";
      badgeLabel = t("clipper.connectingBadge");
    }
    const badgeContent = (
      <Badge size="sm" variant={badgeVariant}>
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
          data-motion-essential={connectionBadge.connecting ? "pulse" : undefined}
        />
        <span>{badgeLabel}</span>
      </Badge>
    );
    if (!connectionDetail || !isConfigured || connectionBadge.connected) {
      return badgeContent;
    }
    let detailDescription = t("clipper.sidePanelDisconnectedDesc");
    if (connectionDetail.authExpired) {
      detailDescription = t("clipper.setupAuthExpiredDesc");
    } else if (connectionDetail.error) {
      detailDescription = t("clipper.connectionFailed", { error: connectionDetail.error });
    }
    return (
      <Popover>
        <PopoverTrigger
          render={
            <button
              aria-label={badgeLabel}
              className="inline-flex cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
              data-testid="clipper-connection-status-trigger"
              type="button"
            />
          }
        >
          {badgeContent}
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-72" density="default">
          <div className="flex flex-col gap-2.5" data-testid="clipper-connection-status-popover">
            <strong className="text-xs font-semibold text-destructive-text">
              {connectionDetail.authExpired
                ? t("clipper.setupAuthExpiredTitle")
                : t("clipper.sidePanelDisconnectedTitle")}
            </strong>
            <span className="break-words text-xs leading-relaxed text-muted-foreground">
              {detailDescription}
            </span>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {connectionDetail.authExpired && connectionDetail.onOneClickPair ? (
                <Button onClick={connectionDetail.onOneClickPair} size="xs" variant="outline">
                  <PlugIcon className="size-3" />
                  <span>{t("clipper.oneClickPairBtn")}</span>
                </Button>
              ) : null}
              {connectionDetail.onOpenOptions ? (
                <Button onClick={connectionDetail.onOpenOptions} size="xs" variant="outline">
                  <SettingsIcon className="size-3" />
                  <span>{t("clipper.openSettingsBtn")}</span>
                </Button>
              ) : null}
              {connectionDetail.onRetryConnect ? (
                <Button onClick={connectionDetail.onRetryConnect} size="xs" variant="outline">
                  <RefreshIcon className="size-3" />
                  <span>{t("clipper.sidePanelRetryConnectBtn")}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    );
  };

  return (
    <header className="flex w-full shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-background px-[14px] pt-2.5 pb-2">
      <div className="flex min-w-0 items-center gap-2 font-semibold text-[13.5px] tracking-tight text-foreground">
        <InkadeLogo
          alt="Inkade"
          className="size-6 shrink-0 rounded-md shadow-xs"
          data-testid="clipper-brand-logo"
        />
        <span className="truncate">{t("clipper.extensionTitle")}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {deadLetterCount > 0 ? (
          <Badge
            className="cursor-pointer tabular-nums"
            onClick={onOpenDeadLetter}
            size="sm"
            title={t("clipper.offlineDeadLetterTitle", { count: deadLetterCount })}
            variant="destructive"
          >
            {t("clipper.offlineDeadLetterBadge", { count: deadLetterCount })}
          </Badge>
        ) : null}
        {offlineCount > 0 ? (
          <Button
            className="border-warning-border bg-warning-subtle px-2 text-[length:var(--inkade-pill-text)] text-warning-text tabular-nums hover:bg-warning/15"
            disabled={flushingOffline || !isConfigured}
            onClick={onFlushOffline}
            size="xs"
            title={t("clipper.offlineQueueFlushBtn")}
            variant="outline"
          >
            {t("clipper.offlineQueuedBadge", { count: offlineCount })}
          </Button>
        ) : null}
        {renderConnectionBadge()}
        {actions}
      </div>
    </header>
  );
}
