import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, HoldConfirmButton, Separator } from "@inkade/ui/primitives";
import {
  CopyIcon,
  DatabaseIcon,
  EraserIcon,
  RefreshIcon,
  SendIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import { useState } from "react";
import {
  describeOutboundConfirmation,
  requiresOutboundConfirmation,
  type ClipperOfflineActionKind,
  type OutboundConfirmationMeta,
} from "../../core/offline-action-registry.ts";
import { countClipperQueueBuckets } from "../../core/offline-queue-policy.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import type { ClipperQuarantineSlotSummary } from "../../core/scope-quarantine.ts";
import {
  OutboundConfirmDialog,
  type OutboundConfirmPayload,
} from "../popup/OutboundConfirmDialog.tsx";
import { presentQueueItem, statusError, type ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { OptionsQuarantineSection } from "./OptionsQuarantineSection.tsx";
import { ShortcutsPanel } from "../ShortcutsPanel.tsx";

function queueKindLabelKey(kind: ClipperOfflineActionKind) {
  switch (kind) {
    case "clip-page":
      return "clipper.offlineKindClipPage" as const;
    case "save-highlight":
      return "clipper.offlineKindSaveHighlight" as const;
    case "append-daily":
      return "clipper.offlineKindAppendDaily" as const;
    case "dispatch-ade":
      return "clipper.offlineKindDispatchAde" as const;
    case "ingest-url":
      return "clipper.offlineKindIngestUrl" as const;
  }
}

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
  readonly onRetryItem: (
    id: string,
    confirmOutbound?: OutboundConfirmationMeta,
  ) => void | Promise<void>;
  readonly onCopyItemMarkdown: (item: ClipperOfflineQueueItem) => void;
  readonly onRemoveItem: (id: string) => void;
  readonly onClearTagCache: () => void;
  readonly onClearDrafts: () => void;
  readonly onStatus?: ((status: ClipperUiStatus | null) => void) | undefined;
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
  onStatus,
}: OptionsSystemSectionProps) {
  const { t } = useInkadeTranslation();
  const { deadLetterCount } = countClipperQueueBuckets(offlineQueue);
  const awaitingConfirmCount = offlineQueue.filter((item) =>
    requiresOutboundConfirmation(item),
  ).length;
  const [confirmItem, setConfirmItem] = useState<ClipperOfflineQueueItem | null>(null);
  const [confirming, setConfirming] = useState(false);

  const confirmPayload: OutboundConfirmPayload | null = confirmItem
    ? (() => {
        const preview = describeOutboundConfirmation(confirmItem);
        return {
          actionLabel: t(queueKindLabelKey(confirmItem.kind)),
          recipient: preview.recipient,
          targetUrl: preview.targetUrl,
          scopeSummary: preview.scopeSummary,
          warningText: t("clipper.offlineCategoryOutboundWarning"),
        };
      })()
    : null;

  const handleConfirmOutbound = async () => {
    if (!confirmItem || !confirmPayload) return;
    setConfirming(true);
    try {
      const id = confirmItem.id;
      const confirmMeta: OutboundConfirmationMeta = {
        confirmedAt: new Date().toISOString(),
        recipient: confirmPayload.recipient,
        scopeSummary: confirmPayload.scopeSummary,
      };
      setConfirmItem(null);
      await onRetryItem(id, confirmMeta);
    } catch (err) {
      console.error("[Inkade Clipper] Failed to retry confirmed outbound action:", err);
      onStatus?.(
        statusError(
          t("clipper.outboundConfirmFailed", {
            error: formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          }),
        ),
      );
    } finally {
      setConfirming(false);
    }
  };

  return (
    <>
      <Card className="gap-3 rounded-lg px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[13px] font-semibold text-foreground tabular-nums">
              {t("clipper.offlineQueueTitle", { count: offlineQueue.length })}
            </h2>
            {deadLetterCount > 0 ? (
              <Badge className="tabular-nums" size="sm" variant="destructive">
                {t("clipper.offlineDeadLetterBadge", { count: deadLetterCount })}
              </Badge>
            ) : null}
            {awaitingConfirmCount > 0 ? (
              <Badge className="tabular-nums" size="sm" variant="warning">
                {t("clipper.offlineQueueSkippedConfirmHint", { count: awaitingConfirmCount })}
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
        {offlineQueue.length > 0 ? (
          <p className="m-0 text-[11px] text-muted-foreground">
            {t("clipper.offlineQueueClearImpactHint", { count: offlineQueue.length })}
          </p>
        ) : null}
        {deadLetterCount > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">{t("clipper.offlineDeadLetterDesc")}</p>
        ) : null}
        {awaitingConfirmCount > 0 ? (
          <p className="m-0 text-xs text-muted-foreground">
            {t("clipper.offlineCategoryOutboundWarning")}
          </p>
        ) : null}
        {offlineQueue.length > 0 ? (
          offlineQueue.map((item, index) => {
            const { isDead, badgeVariant, statusLabel, errorText } = presentQueueItem(item, t);
            const needsConfirm = requiresOutboundConfirmation(item);
            return (
              <div className="flex flex-col gap-1.5" key={item.id}>
                {index > 0 ? <Separator /> : null}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <strong className="truncate text-xs font-medium text-foreground">
                        {item.label}
                      </strong>
                      <Badge size="sm" variant={needsConfirm ? "warning" : badgeVariant}>
                        {needsConfirm ? t("clipper.offlineStatusAwaitConfirm") : statusLabel}
                      </Badge>
                    </div>
                    {errorText ? (
                      <span className="text-[11px] text-muted-foreground">{errorText}</span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge size="sm" variant="secondary">
                      {t(queueKindLabelKey(item.kind))}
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
                    {needsConfirm ? (
                      <Button
                        disabled={busyQueueId === item.id || !hasValidCredentials}
                        onClick={() => setConfirmItem(item)}
                        size="xs"
                        variant="outline"
                      >
                        <SendIcon className="size-3" />
                        <span>{t("clipper.offlineConfirmSendBtn")}</span>
                      </Button>
                    ) : (
                      <Button
                        aria-label={t("common.retry")}
                        disabled={busyQueueId === item.id || !hasValidCredentials}
                        onClick={() => {
                          void onRetryItem(item.id);
                        }}
                        size="icon-xs"
                        title={t("common.retry")}
                        variant="outline"
                      >
                        <RefreshIcon className="size-3" />
                      </Button>
                    )}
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
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>{t("clipper.offlineQueueEmpty")}</span>
            <span className="text-[11px]">{t("clipper.offlineQueueEmptyAccountHint")}</span>
          </div>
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
        <p className="m-0 text-[11px] text-muted-foreground">
          {t("clipper.offlineCacheIsolationHint")}
        </p>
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

      <OutboundConfirmDialog
        busy={confirming}
        onCancel={() => {
          if (!confirming) setConfirmItem(null);
        }}
        onConfirm={() => void handleConfirmOutbound()}
        open={confirmItem !== null}
        payload={confirmPayload}
      />
    </>
  );
}
