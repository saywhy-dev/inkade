import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn } from "@inkade/ui/primitives";
import { InkadeLogo } from "@inkade/ui/icons";
import type React from "react";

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
  actions,
}: ClipperShellHeaderProps) {
  const { t } = useInkadeTranslation();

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
            className="ink-badge warn cursor-pointer tabular-nums"
            onClick={onOpenDeadLetter}
            size="sm"
            title={t("clipper.offlineDeadLetterTitle", { count: deadLetterCount })}
            variant="outline"
          >
            {t("clipper.offlineDeadLetterBadge", { count: deadLetterCount })}
          </Badge>
        ) : null}
        {offlineCount > 0 ? (
          <Button
            className="ink-badge amber h-6 rounded-full px-2 text-[11px] tabular-nums"
            disabled={flushingOffline || !isConfigured}
            onClick={onFlushOffline}
            size="xs"
            title={t("clipper.offlineQueueFlushBtn")}
            variant="outline"
          >
            {t("clipper.offlineQueuedBadge", { count: offlineCount })}
          </Button>
        ) : null}
        {connectionBadge ? (
          <Badge
            className={cn(
              "ink-badge",
              connectionBadge.connected ? "ok" : isConfigured ? "warn" : "amber",
            )}
            size="sm"
            variant="outline"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                connectionBadge.connecting
                  ? "bg-primary"
                  : connectionBadge.connected
                    ? "bg-success"
                    : isConfigured
                      ? "bg-destructive"
                      : "bg-warning",
              )}
              data-motion-essential={connectionBadge.connecting ? "pulse" : undefined}
            />
            <span>
              {connectionBadge.connecting
                ? t("clipper.connectingBadge")
                : connectionBadge.connected
                  ? t("clipper.connectedBadge")
                  : t("clipper.disconnectedBadge")}
            </span>
          </Badge>
        ) : null}
        {actions}
      </div>
    </header>
  );
}
