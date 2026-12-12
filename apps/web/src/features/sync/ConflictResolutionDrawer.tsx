import { useInkadeTranslation } from "@inkade/i18n";
import type { OutboxMutationRecord, SyncConflictDetail } from "@inkade/sync-engine";
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  Textarea,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  GitDiffIcon,
  InfoCircleIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  buildManualMergeTemplate,
  formatConflictReason,
  runSyncCallback,
} from "./sync-presenters.ts";
import type { ConflictResolutionDrawerProps } from "./types.ts";

type ConflictMutationRecord = OutboxMutationRecord & {
  readonly conflictDetail: SyncConflictDetail;
};

interface ConflictResolutionHeaderProps {
  readonly detail: SyncConflictDetail;
  readonly docLabel: string;
  readonly localizedReason: string;
  readonly activeIndex: number;
  readonly totalCount: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}

function ConflictResolutionHeader({
  detail,
  docLabel,
  localizedReason,
  activeIndex,
  totalCount,
  onPrev,
  onNext,
}: ConflictResolutionHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <DialogHeader className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangleIcon className="size-4 shrink-0 text-warning-text" />
          <DialogTitle className="truncate">{t("sync.conflictDrawerTitle")}</DialogTitle>
          <Badge data-testid="conflict-counter-badge" size="sm" variant="warning">
            {t("sync.conflictCounter", { current: activeIndex + 1, total: totalCount })}
          </Badge>
        </div>
        {totalCount > 1 ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              aria-label={t("sync.conflictPrevAria")}
              disabled={activeIndex <= 0}
              onClick={onPrev}
              size="icon-xs"
              variant="outline"
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("sync.conflictNextAria")}
              disabled={activeIndex >= totalCount - 1}
              onClick={onNext}
              size="icon-xs"
              variant="outline"
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>
      <DialogDescription className="flex flex-col gap-1 break-words text-xs">
        <span>{t("sync.conflictDocumentLabel", { doc: docLabel })}</span>
        <span>
          {t("sync.conflictVersionsMeta", {
            baseVersion: detail.baseVersion,
            serverVersion: detail.serverVersion,
          })}
        </span>
        <span className="text-warning-text">
          {t("sync.conflictReasonPrefix", { reason: localizedReason })}
        </span>
      </DialogDescription>
    </DialogHeader>
  );
}

function ConflictComparisonGrid({ detail }: { readonly detail: SyncConflictDetail }): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"
      data-testid="conflict-comparison-grid"
    >
      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {t("sync.conflictYourDraft")}
          </span>
          <Badge size="sm" variant="info">
            {t("sync.conflictVersionBadge", { version: detail.baseVersion })}
          </Badge>
        </header>
        <pre className="max-h-72 min-w-0 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-foreground">
          {detail.localContentMarkdown}
        </pre>
      </section>

      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
        <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3 py-2">
          <span className="truncate text-xs font-semibold text-foreground">
            {t("sync.conflictServerVersion")}
          </span>
          <Badge size="sm" variant="secondary">
            {t("sync.conflictVersionBadge", { version: detail.serverVersion })}
          </Badge>
        </header>
        <pre className="max-h-72 min-w-0 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-foreground">
          {detail.serverContentMarkdown}
        </pre>
      </section>
    </div>
  );
}

interface ConflictResolutionFooterProps {
  readonly mutationId: string;
  readonly manualMode: boolean;
  readonly mergedDraft: string;
  readonly busy: boolean;
  readonly onToggleManual: () => void;
  readonly onKeepLocal: (mutationId: string) => void | Promise<void>;
  readonly onAcceptServer: (mutationId: string) => void | Promise<void>;
  readonly onManualMerge: (mutationId: string, mergedMarkdown: string) => void | Promise<void>;
  readonly onDuplicateAsNew: (mutationId: string) => void | Promise<void>;
}

function ConflictResolutionFooter({
  mutationId,
  manualMode,
  mergedDraft,
  busy,
  onToggleManual,
  onKeepLocal,
  onAcceptServer,
  onManualMerge,
  onDuplicateAsNew,
}: ConflictResolutionFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (manualMode) {
    return (
      <DialogFooter className="flex flex-wrap items-center justify-end gap-2 overflow-x-hidden">
        <Button disabled={busy} onClick={onToggleManual} size="sm" variant="ghost">
          <span>{t("sync.conflictActionCancelManual")}</span>
        </Button>
        <Button
          disabled={busy}
          loading={busy}
          onClick={() =>
            runSyncCallback(() => onManualMerge(mutationId, mergedDraft), t("common.unknownError"))
          }
          size="sm"
          variant="default"
        >
          <span>{t("sync.conflictActionSaveManual")}</span>
        </Button>
      </DialogFooter>
    );
  }

  return (
    <DialogFooter className="flex flex-wrap items-center justify-end gap-2 overflow-x-hidden">
      <Button
        disabled={busy}
        onClick={() => runSyncCallback(() => onDuplicateAsNew(mutationId), t("common.unknownError"))}
        size="sm"
        variant="secondary"
      >
        <CopyIcon className="size-3.5" />
        <span>{t("sync.conflictActionDuplicate")}</span>
      </Button>
      <Button disabled={busy} onClick={onToggleManual} size="sm" variant="outline">
        <GitDiffIcon className="size-3.5" />
        <span>{t("sync.conflictActionManualMerge")}</span>
      </Button>
      <Button
        disabled={busy}
        onClick={() => runSyncCallback(() => onAcceptServer(mutationId), t("common.unknownError"))}
        size="sm"
        variant="outline"
      >
        <span>{t("sync.conflictActionAcceptServer")}</span>
      </Button>
      <Button
        disabled={busy}
        loading={busy}
        onClick={() => runSyncCallback(() => onKeepLocal(mutationId), t("common.unknownError"))}
        size="sm"
        variant="default"
      >
        <span>{t("sync.conflictActionKeepLocal")}</span>
      </Button>
    </DialogFooter>
  );
}

interface ConflictResolutionBodyProps {
  readonly conflict: ConflictMutationRecord;
  readonly totalCount: number;
  readonly activeIndex: number;
  readonly documentTitle?: string | undefined;
  readonly busy: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onKeepLocal: (mutationId: string) => void | Promise<void>;
  readonly onAcceptServer: (mutationId: string) => void | Promise<void>;
  readonly onManualMerge: (mutationId: string, mergedMarkdown: string) => void | Promise<void>;
  readonly onDuplicateAsNew: (mutationId: string) => void | Promise<void>;
}

function ConflictResolutionBody({
  conflict,
  totalCount,
  activeIndex,
  documentTitle,
  busy,
  onPrev,
  onNext,
  onKeepLocal,
  onAcceptServer,
  onManualMerge,
  onDuplicateAsNew,
}: ConflictResolutionBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const detail = conflict.conflictDetail;
  const [manualMode, setManualMode] = useState(false);
  const [mergedDraft, setMergedDraft] = useState(() =>
    buildManualMergeTemplate(detail.localContentMarkdown, detail.serverContentMarkdown, t),
  );

  const handleToggleManual = (): void => {
    if (!manualMode) {
      setMergedDraft(
        buildManualMergeTemplate(detail.localContentMarkdown, detail.serverContentMarkdown, t),
      );
    }
    setManualMode((prev) => !prev);
  };

  return (
    <>
      <ConflictResolutionHeader
        activeIndex={activeIndex}
        detail={detail}
        docLabel={documentTitle ?? detail.entityId}
        localizedReason={formatConflictReason(detail.reason, t)}
        onNext={onNext}
        onPrev={onPrev}
        totalCount={totalCount}
      />

      <DialogPanel className="flex min-w-0 flex-col gap-3 overflow-x-hidden">
        {manualMode ? (
          <div className="flex min-w-0 flex-col gap-2" data-testid="conflict-manual-merge-panel">
            <span className="text-xs font-medium text-foreground">
              {t("sync.conflictManualEditorLabel")}
            </span>
            <Textarea
              aria-label={t("sync.conflictManualEditorAria")}
              className="min-h-64 w-full min-w-0 font-mono text-xs"
              data-testid="conflict-manual-textarea"
              onChange={(event) => setMergedDraft(event.target.value)}
              value={mergedDraft}
            />
          </div>
        ) : (
          <ConflictComparisonGrid detail={detail} />
        )}

        <InlineCallout
          icon={<InfoCircleIcon className="size-3.5" />}
          testId="conflict-duplicate-hint"
          tone="info"
        >
          {t("sync.conflictDuplicateHint")}
        </InlineCallout>
      </DialogPanel>

      <ConflictResolutionFooter
        busy={busy}
        manualMode={manualMode}
        mergedDraft={mergedDraft}
        mutationId={conflict.mutationId}
        onAcceptServer={onAcceptServer}
        onDuplicateAsNew={onDuplicateAsNew}
        onKeepLocal={onKeepLocal}
        onManualMerge={onManualMerge}
        onToggleManual={handleToggleManual}
      />
    </>
  );
}

function selectConflictItems(conflicts: readonly OutboxMutationRecord[]): readonly ConflictMutationRecord[] {
  return conflicts.filter(
    (item): item is ConflictMutationRecord => item.status === "conflict" && Boolean(item.conflictDetail),
  );
}

/**
 * Responsive conflict resolution drawer/dialog:
 * renders a 2-column side-by-side comparison on desktop (`md:grid-cols-2`) and a zero-overflow
 * vertical stack (`grid-cols-1 min-w-0 break-words overflow-x-hidden`) on 390px mobile viewports,
 * exposing Keep Local, Accept Server, Manual Merge, and Save as Duplicate (`duplicateOf`).
 */
export function ConflictResolutionDrawer({
  open,
  onOpenChange,
  conflicts,
  focusedMutationId,
  documentTitles,
  busyMutationId = null,
  onKeepLocal,
  onAcceptServer,
  onManualMerge,
  onDuplicateAsNew,
}: ConflictResolutionDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [selectedIndex, setSelectedIndex] = useState(0);

  const conflictItems = useMemo(() => selectConflictItems(conflicts), [conflicts]);
  useEffect(() => {
    const index = focusedMutationId ? conflictItems.findIndex((item) => item.mutationId === focusedMutationId) : -1;
    if (index >= 0) setSelectedIndex(index);
  }, [conflictItems, focusedMutationId]);
  const safeIndex = Math.min(selectedIndex, Math.max(0, conflictItems.length - 1));
  const activeConflict = conflictItems[safeIndex] ?? null;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup
        className="w-full max-w-[min(96vw,56rem)] overflow-x-hidden"
        data-testid="conflict-resolution-drawer"
      >
        {activeConflict ? (
          <ConflictResolutionBody
            activeIndex={safeIndex}
            busy={busyMutationId === activeConflict.mutationId}
            conflict={activeConflict}
            documentTitle={documentTitles?.[activeConflict.conflictDetail.entityId]}
            key={activeConflict.mutationId}
            onAcceptServer={onAcceptServer}
            onDuplicateAsNew={onDuplicateAsNew}
            onKeepLocal={onKeepLocal}
            onManualMerge={onManualMerge}
            onNext={() =>
              setSelectedIndex((prev) => Math.min(conflictItems.length - 1, prev + 1))
            }
            onPrev={() => setSelectedIndex((prev) => Math.max(0, prev - 1))}
            totalCount={conflictItems.length}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("sync.conflictDrawerTitle")}</DialogTitle>
              <DialogDescription>{t("sync.conflictEmptyTitle")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} size="sm" variant="outline">
                {t("common.close")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
