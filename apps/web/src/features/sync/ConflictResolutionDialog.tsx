import { useInkadeTranslation } from "@inkade/i18n";
import {
  extractObjectPatchConflictEntries,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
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
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core";

interface ConflictResolutionFooterProps {
  readonly mutationId: string;
  readonly manualMode: boolean;
  readonly hasUnsavedDraft: boolean;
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
  hasUnsavedDraft,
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
        {hasUnsavedDraft ? (
          <span className="mr-auto text-[11px] font-medium text-warning-text" data-testid="conflict-unsaved-draft-hint">
            {t("common.unsavedChangesTitle")}
          </span>
        ) : null}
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
  readonly manualMode: boolean;
  readonly storedDraft: string | undefined;
  readonly onToggleManualMode: (nextManual: boolean, initialDraft: string) => void;
  readonly onDraftChange: (nextDraft: string) => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onKeepLocal: (mutationId: string) => void | Promise<void>;
  readonly onAcceptServer: (mutationId: string) => void | Promise<void>;
  readonly onManualMerge: (mutationId: string, mergedMarkdown: string) => void | Promise<void>;
  readonly onDuplicateAsNew: (mutationId: string) => void | Promise<void>;
}

type ConflictTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

function formatGenericPatchFieldLabel(field: string, t: ConflictTranslateFn): string {
  switch (field) {
    case "title":
      return t("sync.conflictMetaFieldTitle");
    case "spaceId":
      return t("sync.conflictMetaFieldSpace");
    case "pinned":
      return t("sync.conflictMetaFieldPinned");
    default:
      return field;
  }
}

function formatGenericPatchValue(
  value: string | boolean | number | null,
  t: ConflictTranslateFn,
): string {
  if (value === true) return t("sync.conflictMetaBoolTrue");
  if (value === false) return t("sync.conflictMetaBoolFalse");
  if (value === null || value === "") return t("sync.conflictMetaUnset");
  return String(value);
}

function formatGenericObjectPatchSides(
  conflict: OutboxMutationRecord,
  t: ConflictTranslateFn,
): { readonly localText: string; readonly serverText: string } | null {
  const entries = extractObjectPatchConflictEntries(conflict);
  if (entries.length === 0) return null;
  const localText = entries
    .map((entry) =>
      t("sync.conflictMetaLine", {
        field: formatGenericPatchFieldLabel(entry.field, t),
        value: formatGenericPatchValue(entry.localValue, t),
      }),
    )
    .join("\n");
  const serverText = entries
    .map((entry) =>
      t("sync.conflictMetaLine", {
        field: formatGenericPatchFieldLabel(entry.field, t),
        value: formatGenericPatchValue(entry.serverValue, t),
      }),
    )
    .join("\n");
  return { localText, serverText };
}

function ConflictResolutionBody({
  conflict,
  totalCount,
  activeIndex,
  identity,
  busy,
  manualMode,
  storedDraft,
  onToggleManualMode,
  onDraftChange,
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
  const documentPatchConflict =
    conflict.op.op === SYNC_OP_NAMES.byKey.ObjectPatch && conflict.op.entityType === CORE_ENTITY_TYPES.byKey.Document;
  const genericObjectPatchConflict =
    conflict.op.op === SYNC_OP_NAMES.byKey.ObjectPatch && conflict.op.entityType !== CORE_ENTITY_TYPES.byKey.Document;
  const nonDocumentLifecycleConflict =
    conflict.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle && conflict.op.entityType !== CORE_ENTITY_TYPES.byKey.Document;
  const nonProseConflict =
    documentPatchConflict || genericObjectPatchConflict || nonDocumentLifecycleConflict;
  const comparisonSides = useMemo(() => {
    if (documentPatchConflict) return formatDocumentMetadataConflictSides(conflict, t);
    if (genericObjectPatchConflict) return formatGenericObjectPatchSides(conflict, t);
    return null;
  }, [conflict, documentPatchConflict, genericObjectPatchConflict, t]);
  const templateDraft = useMemo(
    () => buildManualMergeTemplate(detail.localContentMarkdown, detail.serverContentMarkdown, t),
    [detail.localContentMarkdown, detail.serverContentMarkdown, t],
  );
  const mergedDraft = storedDraft ?? templateDraft;
  const hasUnsavedDraft = storedDraft !== undefined && storedDraft !== templateDraft;

  const handleToggleManual = (): void => {
    onToggleManualMode(!manualMode, storedDraft ?? templateDraft);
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
        {manualMode && !nonProseConflict ? (
          <div className="flex min-w-0 flex-col gap-2" data-testid="conflict-manual-merge-panel">
            <span className="text-xs font-medium text-foreground">
              {t("sync.conflictManualEditorLabel")}
            </span>
            <Textarea
              aria-label={t("sync.conflictManualEditorAria")}
              className="min-h-64 w-full min-w-0 font-mono text-xs"
              data-testid="conflict-manual-textarea"
              onChange={(event) => onDraftChange(event.target.value)}
              value={mergedDraft}
            />
          </div>
        ) : (
          <ConflictComparisonGrid
            detail={detail}
            localContentOverride={comparisonSides?.localText}
            serverContentOverride={comparisonSides?.serverText}
          />
        )}

        {nonProseConflict ? null : <ConflictDiffSummaryLine summary={identity?.diff} />}

        {outlineConflict || nonProseConflict ? null : (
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
        allowDuplicate={!outlineConflict && !nonProseConflict}
        allowManualMerge={!nonProseConflict}
        busy={busy}
        hasUnsavedDraft={hasUnsavedDraft}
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
  const [manualModeByMutationId, setManualModeByMutationId] = useState<Readonly<Record<string, boolean>>>({});
  const [draftsByMutationId, setDraftsByMutationId] = useState<Readonly<Record<string, string>>>({});

  const conflictItems = useMemo(() => selectConflictItems(conflicts), [conflicts]);
  useEffect(() => {
    if (!open) {
      setManualModeByMutationId({});
      setDraftsByMutationId({});
    }
  }, [open]);
  useEffect(() => {
    const index = focusedMutationId ? conflictItems.findIndex((item) => item.mutationId === focusedMutationId) : -1;
    if (index >= 0) setSelectedIndex(index);
  }, [conflictItems, focusedMutationId]);
  const safeIndex = Math.min(selectedIndex, Math.max(0, conflictItems.length - 1));
  const activeConflict = conflictItems[safeIndex] ?? null;

  const clearConflictDraft = (mutationId: string): void => {
    setManualModeByMutationId((prev) => {
      if (!(mutationId in prev)) return prev;
      const next = { ...prev };
      delete next[mutationId];
      return next;
    });
    setDraftsByMutationId((prev) => {
      if (!(mutationId in prev)) return prev;
      const next = { ...prev };
      delete next[mutationId];
      return next;
    });
  };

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
            manualMode={Boolean(manualModeByMutationId[activeConflict.mutationId])}
            onAcceptServer={async (id) => {
              await onAcceptServer(id);
              clearConflictDraft(id);
            }}
            onDraftChange={(nextDraft) => {
              const id = activeConflict.mutationId;
              setDraftsByMutationId((prev) => ({ ...prev, [id]: nextDraft }));
            }}
            onDuplicateAsNew={async (id) => {
              await onDuplicateAsNew(id);
              clearConflictDraft(id);
            }}
            onKeepLocal={async (id) => {
              await onKeepLocal(id);
              clearConflictDraft(id);
            }}
            onManualMerge={async (id, mergedMarkdown) => {
              await onManualMerge(id, mergedMarkdown);
              clearConflictDraft(id);
            }}
            onNext={() =>
              setSelectedIndex((prev) => Math.min(conflictItems.length - 1, prev + 1))
            }
            onPrev={() => setSelectedIndex((prev) => Math.max(0, prev - 1))}
            onToggleManualMode={(nextManual, initialDraft) => {
              const id = activeConflict.mutationId;
              setManualModeByMutationId((prev) => ({ ...prev, [id]: nextManual }));
              if (nextManual) {
                setDraftsByMutationId((prev) =>
                  prev[id] !== undefined ? prev : { ...prev, [id]: initialDraft },
                );
              }
            }}
            storedDraft={draftsByMutationId[activeConflict.mutationId]}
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
