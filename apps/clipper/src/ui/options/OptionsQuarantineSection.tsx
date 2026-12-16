import { useInkadeTranslation } from "@inkade/i18n";
import {
  ArchiveIcon,
  DownloadIcon,
  RefreshIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import { Badge, Button, Card, HoldConfirmButton } from "@inkade/ui/primitives";
import type { ClipperQuarantineSlotSummary } from "../../core/scope-quarantine.ts";

export interface OptionsQuarantineSectionProps {
  readonly slots: readonly ClipperQuarantineSlotSummary[];
  readonly maxSlots: number;
  readonly busyScopeKey: string | null;
  readonly canRecover: boolean;
  readonly onExport: (scopeKey: string) => void;
  readonly onRecover: (scopeKey: string) => void;
  readonly onDelete: (scopeKey: string) => void;
}

/** Background-gated management view for the sealed connection scopes quota. */
export function OptionsQuarantineSection({
  slots,
  maxSlots,
  busyScopeKey,
  canRecover,
  onExport,
  onRecover,
  onDelete,
}: OptionsQuarantineSectionProps) {
  const { t } = useInkadeTranslation();

  return (
    <Card className="gap-3 rounded-lg px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ArchiveIcon className="size-3.5 text-muted-foreground" />
          <h2 className="m-0 text-[13px] font-semibold text-foreground">
            {t("clipper.quarantineTitle")}
          </h2>
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {t("clipper.quarantineSlotUsage", { used: slots.length, max: maxSlots })}
          </Badge>
        </div>
      </div>

      {slots.length === 0 ? (
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          {t("clipper.quarantineEmpty")}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {slots.map((slot) => {
            const busy = busyScopeKey === slot.scopeKey;
            const anyBusy = busyScopeKey !== null;
            return (
              <div
                className="flex flex-col gap-2 rounded-md border border-[var(--inkade-divider)] px-3 py-2.5"
                key={slot.scopeKey}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <code className="min-w-0 max-w-full truncate text-[11px] text-foreground">
                    {slot.serverUrl || slot.scopeKey}
                  </code>
                  {slot.matchesActiveScope ? (
                    <Badge className="ink-badge ok" size="sm" variant="outline">
                      {t("clipper.quarantineActiveBadge")}
                    </Badge>
                  ) : null}
                  <Badge
                    className={slot.hasVerifiedOwnerIdentity ? "ink-badge ok" : "ink-badge warn"}
                    size="sm"
                    variant="outline"
                  >
                    {slot.hasVerifiedOwnerIdentity
                      ? t("clipper.quarantineVerifiedOwnerBadge")
                      : t("clipper.quarantineUnknownOwnerBadge")}
                  </Badge>
                  <span className="text-[11px] text-muted-foreground">
                    {t("clipper.quarantineArchivedAt", { time: slot.archivedAt })}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {slot.counts.pending > 0 ? (
                    <Badge size="sm" variant="secondary">
                      {t("clipper.quarantinePendingBadge", { count: slot.counts.pending })}
                    </Badge>
                  ) : null}
                  {slot.counts.deadLetter > 0 ? (
                    <Badge className="ink-badge warn" size="sm" variant="outline">
                      {t("clipper.quarantineDeadLetterBadge", { count: slot.counts.deadLetter })}
                    </Badge>
                  ) : null}
                  {slot.counts.drafts > 0 ? (
                    <Badge size="sm" variant="secondary">
                      {t("clipper.quarantineDraftBadge", { count: slot.counts.drafts })}
                    </Badge>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    aria-label={t("clipper.quarantineExportBtn")}
                    disabled={anyBusy}
                    onClick={() => onExport(slot.scopeKey)}
                    size="xs"
                    variant="outline"
                  >
                    <DownloadIcon className="size-3" />
                    <span>{t("clipper.quarantineExportBtn")}</span>
                  </Button>
                  <Button
                    aria-label={t("clipper.quarantineRecoverBtn")}
                    disabled={anyBusy || !canRecover}
                    onClick={() => onRecover(slot.scopeKey)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshIcon className="size-3" />
                    <span>{t("clipper.quarantineRecoverBtn")}</span>
                  </Button>
                  <HoldConfirmButton
                    disabled={anyBusy}
                    holdingLabel={t("clipper.quarantineDeleteHolding")}
                    onConfirm={() => onDelete(slot.scopeKey)}
                    size="sm"
                  >
                    <TrashIcon className="size-3" />
                    <span>{t("clipper.quarantineDeleteBtn")}</span>
                  </HoldConfirmButton>
                  {busy ? (
                    <span className="text-[11px] text-muted-foreground">
                      {t("clipper.quarantineBusy")}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
