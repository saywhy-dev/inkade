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
        {connectionBadge ? (() => {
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
          }
          if (connectionBadge.connecting) {
            dotClass = "bg-primary";
            badgeLabel = t("clipper.connectingBadge");
          }
          return (
            <Badge size="sm" variant={badgeVariant}>
              <span
                aria-hidden="true"
                className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
                data-motion-essential={connectionBadge.connecting ? "pulse" : undefined}
              />
              <span>{badgeLabel}</span>
            </Badge>
          );
        })() : null}
        {actions}
      </div>
    </header>
  );
}
