import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, HoldConfirmButton, Separator } from "@inkade/ui/primitives";
import { CopyIcon, DatabaseIcon, EraserIcon, RefreshIcon, TrashIcon } from "@inkade/ui/icons";
import { countClipperQueueBuckets } from "../../core/offline-queue-policy.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import type { ClipperQuarantineSlotSummary } from "../../core/scope-quarantine.ts";
import { presentQueueItem } from "../shared/clipper-ui-helpers.ts";
import { OptionsQuarantineSection } from "./OptionsQuarantineSection.tsx";
import { ShortcutsPanel } from "../ShortcutsPanel.tsx";

export interface OptionsSystemSectionProps {
  readonly quarantineBusyScopeKey: string | null;
  readonly quarantineCanRecover: boolean;
  readonly quarantineMaxSlots: number;
  readonly quarantineSlots: readonly ClipperQuarantineSlotSummary[];
  readonly onQuarantineDelete: (scopeKey: string) => void;
  readonly onQuarantineExport: (scopeKey: string) => void;
  readonly onQuarantineRecover: (scopeKey: string) => void;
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
  readonly onClearTagCache: () => void;
  readonly onClearDrafts: () => void;
}

export function OptionsSystemSection({
  quarantineBusyScopeKey,
  quarantineCanRecover,
  quarantineMaxSlots,
  quarantineSlots,
  onQuarantineDelete,
  onQuarantineExport,
  onQuarantineRecover,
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
  onClearTagCache,
  onClearDrafts,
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
              <TrashIcon className="size-3" />
              <span>{t("clipper.offlineQueueClearBtn")}</span>
            </HoldConfirmButton>
          </div>
        </div>
        {deadLetterCount > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">{t("clipper.offlineDeadLetterDesc")}</p>
        ) : null}
        {offlineQueue.length > 0 ? (
          offlineQueue.map((item, index) => {
            const { isDead, badgeClassName, statusLabel, errorText } = presentQueueItem(item, t);
            return (
              <div className="flex flex-col gap-1.5" key={item.id}>
                {index > 0 ? <Separator /> : null}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <strong className="truncate text-xs font-medium text-foreground">
                        {item.label}
                      </strong>
                      <Badge className={badgeClassName} size="sm" variant="outline">
                        {statusLabel}
                      </Badge>
                    </div>
                    {errorText ? (
                      <span className="text-[11px] text-muted-foreground">{errorText}</span>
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
                        <TrashIcon className="size-3" />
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
                        <TrashIcon className="size-3" />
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

      <OptionsQuarantineSection
        busyScopeKey={quarantineBusyScopeKey}
        canRecover={quarantineCanRecover}
        maxSlots={quarantineMaxSlots}
        onDelete={onQuarantineDelete}
        onExport={onQuarantineExport}
        onRecover={onQuarantineRecover}
        slots={quarantineSlots}
      />

      <Card className="gap-3 rounded-lg px-4 py-4">
        <div className="flex items-center gap-1.5">
          <DatabaseIcon className="size-3.5 text-muted-foreground" />
          <h2 className="m-0 text-[13px] font-semibold text-foreground">
            {t("clipper.optionsDiagnosticsTitle")}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={onClearTagCache} size="xs" type="button" variant="outline">
            <EraserIcon className="size-3" />
            <span>{t("clipper.optionsClearTagCacheBtn")}</span>
          </Button>
          <Button onClick={onClearDrafts} size="xs" type="button" variant="outline">
            <EraserIcon className="size-3" />
            <span>{t("clipper.optionsClearDraftsBtn")}</span>
          </Button>
        </div>
      </Card>

      <ShortcutsPanel />
    </>
  );
}
