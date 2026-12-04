import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, HoldConfirmButton, Separator } from "@inkade/ui/primitives";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";

export interface OfflineDeadLetterCardProps {
  readonly items: readonly ClipperOfflineQueueItem[];
  readonly busyId: string | null;
  readonly copiedId: string | null;
  readonly isConfigured: boolean;
  readonly onRetry: (id: string) => void;
  readonly onCopyMarkdown: (item: ClipperOfflineQueueItem) => void;
  readonly onDiscard: (id: string) => void;
}

export function OfflineDeadLetterCard({
  items,
  busyId,
  copiedId,
  isConfigured,
  onRetry,
  onCopyMarkdown,
  onDiscard,
}: OfflineDeadLetterCardProps) {
  const { t } = useInkadeTranslation();
  if (items.length === 0) return null;

  return (
    <Card className="gap-2 rounded-lg border-destructive/40 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-destructive-foreground">
        <DangerTriangleIcon className="size-3.5 shrink-0" />
        <strong className="text-xs font-semibold tabular-nums">
          {t("clipper.offlineDeadLetterTitle", { count: items.length })}
        </strong>
      </div>
      <p className="m-0 text-[11px] leading-snug text-muted-foreground">
        {t("clipper.offlineDeadLetterDesc")}
      </p>
      <div className="flex max-h-44 flex-col gap-2 overflow-y-auto pr-0.5">
        {items.map((item, index) => (
          <div className="flex flex-col gap-1.5" key={item.id}>
            {index > 0 ? <Separator /> : null}
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-xs font-medium text-foreground">{item.label}</span>
                {item.lastError ? (
                  <span className="line-clamp-2 text-[11px] text-destructive-foreground">
                    {item.lastErrorDetail?.status !== undefined
                      ? `${item.lastErrorDetail.status} · ${item.lastError}`
                      : item.lastError}
                  </span>
                ) : null}
              </div>
              <Badge className="shrink-0" size="sm" variant="secondary">
                {item.kind}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                disabled={busyId === item.id || !isConfigured}
                onClick={() => onRetry(item.id)}
                size="xs"
                variant="outline"
              >
                <RefreshIcon className="size-3" />
                <span>{t("common.retry")}</span>
              </Button>
              <Button
                onClick={() => onCopyMarkdown(item)}
                size="xs"
                variant="outline"
              >
                <CopyIcon className="size-3" />
                <span>
                  {copiedId === item.id ? t("common.copied") : t("clipper.offlineDeadLetterCopyMd")}
                </span>
              </Button>
              <HoldConfirmButton
                disabled={busyId === item.id}
                holdingLabel={t("clipper.offlineDeadLetterHolding")}
                onConfirm={() => onDiscard(item.id)}
                size="sm"
              >
                <TrashBinMinimalisticIcon className="size-3" />
                <span>{t("clipper.offlineDeadLetterDiscard")}</span>
              </HoldConfirmButton>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
