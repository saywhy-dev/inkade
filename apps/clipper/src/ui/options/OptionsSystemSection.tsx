import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, HoldConfirmButton, Separator } from "@inkade/ui/primitives";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { countClipperQueueBuckets } from "../../core/offline-queue.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { ShortcutsPanel } from "../ShortcutsPanel.tsx";

export interface OptionsSystemSectionProps {
  readonly offlineQueue: readonly ClipperOfflineQueueItem[];
  readonly flushingQueue: boolean;
  readonly busyQueueId: string | null;
  readonly copiedQueueId: string | null;
  readonly hasValidCredentials: boolean;
  readonly onFlushQueue: () => void;
  readonly onClearQueue: () => void;
  readonly onRetryItem: (id: string) => void;
  readonly onCopyItemMarkdown: (item: ClipperOfflineQueueItem) => void;
  readonly onRemoveItem: (id: string) => void;
}

export function OptionsSystemSection({
  offlineQueue,
  flushingQueue,
  busyQueueId,
  copiedQueueId,
  hasValidCredentials,
  onFlushQueue,
  onClearQueue,
  onRetryItem,
  onCopyItemMarkdown,
  onRemoveItem,
}: OptionsSystemSectionProps) {
  const { t } = useInkadeTranslation();
  const { deadLetterCount } = countClipperQueueBuckets(offlineQueue);

  return (
    <>
      <Card className="gap-3 rounded-lg px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-[13px] font-semibold text-foreground tabular-nums">
              {t("clipper.offlineQueueTitle", { count: offlineQueue.length })}
            </h2>
            {deadLetterCount > 0 ? (
              <Badge className="ink-badge warn tabular-nums" size="sm" variant="outline">
                {t("clipper.offlineDeadLetterBadge", { count: deadLetterCount })}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              disabled={flushingQueue || offlineQueue.length === 0 || !hasValidCredentials}
              onClick={onFlushQueue}
              size="xs"
              variant="outline"
            >
              <RefreshIcon className="size-3" />
              <span>{t("clipper.offlineQueueFlushBtn")}</span>
            </Button>
            <HoldConfirmButton disabled={offlineQueue.length === 0} onConfirm={onClearQueue} size="sm">
              <TrashBinMinimalisticIcon className="size-3" />
              <span>{t("clipper.offlineQueueClearBtn")}</span>
            </HoldConfirmButton>
          </div>
        </div>
        {deadLetterCount > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">{t("clipper.offlineDeadLetterDesc")}</p>
        ) : null}
        {offlineQueue.length > 0 ? (
          offlineQueue.map((item, index) => {
            const isDead = item.status === "dead_letter" || item.status === "evicted";
            const isRetryWait = item.status === "retry_wait";
            const statusLabel = isDead
              ? t("clipper.offlineStatusDeadLetter")
              : isRetryWait
                ? t("clipper.offlineStatusRetryWait", { attempts: item.attempts })
                : t("clipper.offlineStatusPending");

            return (
              <div className="flex flex-col gap-1.5" key={item.id}>
                {index > 0 ? <Separator /> : null}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <strong className="truncate text-xs font-medium text-foreground">
                        {item.label}
                      </strong>
                      <Badge
                        className={isDead ? "ink-badge warn" : isRetryWait ? "ink-badge amber" : ""}
                        size="sm"
                        variant="outline"
                      >
                        {statusLabel}
                      </Badge>
                    </div>
                    {item.lastError ? (
                      <span className="text-[11px] text-muted-foreground">
                        {item.lastErrorDetail?.status !== undefined
                          ? `${item.lastErrorDetail.status} · ${item.lastError}`
                          : item.lastError}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge size="sm" variant="secondary">
                      {item.kind}
                    </Badge>
                    <Button
                      aria-label={t("clipper.offlineDeadLetterCopyMd")}
                      onClick={() => onCopyItemMarkdown(item)}
                      size="icon-xs"
                      title={
                        copiedQueueId === item.id
                          ? t("common.copied")
                          : t("clipper.offlineDeadLetterCopyMd")
                      }
                      variant="outline"
                    >
                      <CopyIcon className="size-3" />
                    </Button>
                    <Button
                      aria-label={t("common.retry")}
                      disabled={busyQueueId === item.id || !hasValidCredentials}
                      onClick={() => onRetryItem(item.id)}
                      size="icon-xs"
                      title={t("common.retry")}
                      variant="outline"
                    >
                      <RefreshIcon className="size-3" />
                    </Button>
                    {isDead ? (
                      <HoldConfirmButton
                        disabled={busyQueueId === item.id}
                        holdingLabel={t("clipper.offlineDeadLetterHolding")}
                        onConfirm={() => onRemoveItem(item.id)}
                        size="sm"
                      >
                        <TrashBinMinimalisticIcon className="size-3" />
                        <span>{t("clipper.offlineDeadLetterDiscard")}</span>
                      </HoldConfirmButton>
                    ) : (
                      <Button
                        aria-label={t("common.remove")}
                        disabled={busyQueueId === item.id}
                        onClick={() => onRemoveItem(item.id)}
                        size="icon-xs"
                        title={t("common.remove")}
                        variant="outline"
                      >
                        <TrashBinMinimalisticIcon className="size-3" />
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <span className="text-xs text-muted-foreground">{t("clipper.offlineQueueEmpty")}</span>
        )}
      </Card>

      <ShortcutsPanel />
    </>
  );
}
