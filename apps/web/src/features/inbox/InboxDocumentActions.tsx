import type { AuditBatchId, BatchRollbackConflict, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd, Menu, MenuItem, MenuPopup, MenuTrigger, SpaceIcon } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import type React from "react";

export function InboxMoveToSpaceMenu({
  doc,
  targetSpaces,
  moveMenuOpen,
  onMoveMenuOpenChange,
  onMoveToSpace,
}: {
  readonly doc: DocumentSummary;
  readonly targetSpaces: readonly Space[];
  readonly moveMenuOpen: boolean;
  readonly onMoveMenuOpenChange: (open: boolean) => void;
  readonly onMoveToSpace: (doc: DocumentSummary, spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Menu onOpenChange={onMoveMenuOpenChange} open={moveMenuOpen}>
      <MenuTrigger
        render={
          <Button
            aria-label={t("inbox.moveToSpace")}
            size="xs"
            title={t("inbox.moveToSpace")}
            variant="ghost"
          />
        }
      >
        <MoveToFolderIcon />
        <span className="hidden 2xl:inline">{t("inbox.moveToSpace")}</span>
        <Kbd className="hidden 2xl:inline-flex">M</Kbd>
      </MenuTrigger>
      <MenuPopup align="start">
        {targetSpaces.map((s, idx) => (
          <MenuItem key={s.id} onClick={() => onMoveToSpace(doc, s.id)}>
            <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
            <span>{s.name}</span>
            {idx < 6 && <Kbd className="ml-auto font-mono text-[10px]">{idx + 1}</Kbd>}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function InboxUndoBatchConflictBanner({
  conflictPrompt,
  undoBatchPending,
  onDismiss,
  onUndoBatch,
}: {
  readonly conflictPrompt: {
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  };
  readonly undoBatchPending: boolean;
  readonly onDismiss?: (() => void) | undefined;
  readonly onUndoBatch: (batchId: AuditBatchId, force?: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3.5 text-xs"
      data-slot="inbox-undo-batch-conflict"
    >
      <div className="flex items-start gap-2 text-warning-text">
        <DangerTriangleIcon className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold">{t("inbox.undoBatchConflictTitle")}</p>
          <p className="text-muted-foreground">{t("inbox.undoBatchConflictDesc")}</p>
          <ul className="list-disc pl-4 text-muted-foreground">
            {conflictPrompt.conflicts.map((conflict) => (
              <li key={conflict.documentId}>{conflict.documentTitle || conflict.documentId}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button onClick={() => onDismiss?.()} size="xs" variant="outline">
          {t("common.cancel")}
        </Button>
        <Button
          loading={undoBatchPending}
          onClick={() => onUndoBatch(conflictPrompt.batchId, true)}
          size="xs"
          variant="default"
        >
          {t("inbox.undoBatchForceConfirm")}
        </Button>
      </div>
    </div>
  );
}
