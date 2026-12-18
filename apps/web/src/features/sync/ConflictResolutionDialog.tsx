import { useInkadeTranslation } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import {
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
import { CopyIcon, GitDiffIcon, InfoCircleIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  ConflictComparisonGrid,
  ConflictDiffSummaryLine,
  ConflictResolutionHeader,
  ConflictTechnicalDetails,
  type ConflictMutationRecord,
} from "./ConflictComparisonPanel.tsx";
import { isOutlineConflict } from "./conflict-outline.ts";
import {
  buildManualMergeTemplate,
  formatConflictReason,
  formatDocumentMetadataConflictSides,
  runSyncCallback,
} from "./sync-presenters.ts";
import type { ConflictDocumentIdentity, ConflictResolutionDialogProps } from "./types.ts";

interface ConflictResolutionFooterProps {
  readonly mutationId: string;
  readonly manualMode: boolean;
  readonly mergedDraft: string;
  readonly busy: boolean;
  readonly allowDuplicate: boolean;
  readonly allowManualMerge: boolean;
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
  allowDuplicate,
  allowManualMerge,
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
      {allowDuplicate ? (
        <Button
          disabled={busy}
          onClick={() => runSyncCallback(() => onDuplicateAsNew(mutationId), t("common.unknownError"))}
          size="sm"
          variant="secondary"
        >
          <CopyIcon className="size-3.5" />
          <span>{t("sync.conflictActionDuplicate")}</span>
        </Button>
      ) : null}
      {allowManualMerge ? (
        <Button disabled={busy} onClick={onToggleManual} size="sm" variant="outline">
          <GitDiffIcon className="size-3.5" />
          <span>{t("sync.conflictActionManualMerge")}</span>
        </Button>
      ) : null}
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
  readonly identity?: ConflictDocumentIdentity | undefined;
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
  identity,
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
  const outlineConflict = isOutlineConflict(
    conflict.op.op,
    Boolean(detail.outline),
    identity?.kind,
  );
  const metadataPatchConflict =
    conflict.op.op === "object.patch" && conflict.op.entityType === "document";
  const metadataSides = useMemo(
    () => (metadataPatchConflict ? formatDocumentMetadataConflictSides(conflict, t) : null),
    [conflict, metadataPatchConflict, t],
  );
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
        identity={identity}
        localizedReason={formatConflictReason(detail.reason, t)}
        onNext={onNext}
        onPrev={onPrev}
        totalCount={totalCount}
      />

      <DialogPanel className="flex min-w-0 flex-col gap-3 overflow-x-hidden">
        {manualMode && !metadataPatchConflict ? (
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
          <ConflictComparisonGrid
            detail={detail}
            localContentOverride={metadataSides?.localText}
            serverContentOverride={metadataSides?.serverText}
          />
        )}

        {metadataPatchConflict ? null : <ConflictDiffSummaryLine summary={identity?.diff} />}

        {outlineConflict || metadataPatchConflict ? null : (
          <InlineCallout
            icon={<InfoCircleIcon className="size-3.5" />}
            testId="conflict-duplicate-hint"
            tone="info"
          >
            {t("sync.conflictDuplicateHint")}
          </InlineCallout>
        )}

        <ConflictTechnicalDetails conflict={conflict} />
      </DialogPanel>

      <ConflictResolutionFooter
        allowDuplicate={!outlineConflict && !metadataPatchConflict}
        allowManualMerge={!metadataPatchConflict}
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
 * Responsive conflict resolution dialog:
 * renders a 2-column side-by-side comparison on desktop (`md:grid-cols-2`) and a zero-overflow
 * vertical stack (`grid-cols-1 min-w-0 break-words overflow-x-hidden`) on 390px mobile viewports,
 * exposing Keep Local, Accept Server, Manual Merge, and Save as duplicate.
 */
export function ConflictResolutionDialog({
  open,
  onOpenChange,
  conflicts,
  focusedMutationId,
  documentIdentities,
  resolveReturnFocus,
  busyMutationId = null,
  onKeepLocal,
  onAcceptServer,
  onManualMerge,
  onDuplicateAsNew,
}: ConflictResolutionDialogProps): React.ReactElement {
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
        data-testid="conflict-resolution-dialog"
        finalFocus={resolveReturnFocus ? () => resolveReturnFocus() : true}
      >
        {activeConflict ? (
          <ConflictResolutionBody
            activeIndex={safeIndex}
            busy={busyMutationId === activeConflict.mutationId}
            conflict={activeConflict}
            identity={documentIdentities?.[activeConflict.mutationId]}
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
