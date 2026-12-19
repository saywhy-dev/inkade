import type { AuditBatchId, BatchRollbackConflict, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Kbd, InlineCallout, Menu, MenuItem, MenuPopup, MenuTrigger, SpaceIcon } from "@inkade/ui";
import { AlertTriangleIcon, FolderMoveIcon } from "@inkade/ui/icons";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";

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
  const appHotkeys = useAppHotkeys();
  const formatShortcut = useShortcutDisplayFormatter();
  const moveShortcut = formatShortcut(appHotkeys["inbox-move"]?.hotkey);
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
        <FolderMoveIcon />
        <span className="hidden 2xl:inline">{t("inbox.moveToSpace")}</span>
        {moveShortcut ? <Kbd className="hidden 2xl:inline-flex">{moveShortcut}</Kbd> : null}
      </MenuTrigger>
      <MenuPopup align="start">
        {targetSpaces.map((s, idx) => (
          <MenuItem key={s.id} onClick={() => onMoveToSpace(doc, s.id)}>
            <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
            <span>{s.name}</span>
            {idx < 6 && <Kbd className="ml-auto font-mono text-[11px]">{idx + 1}</Kbd>}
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
    <InlineCallout
      actions={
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
      }
      className="flex-wrap items-start p-3.5"
      dataSlot="inbox-undo-batch-conflict"
      icon={<AlertTriangleIcon className="mt-0.5" />}
      role="alert"
      title={t("inbox.undoBatchConflictTitle")}
      tone="warning"
    >
      <div className="space-y-1 text-muted-foreground">
        <p>{t("inbox.undoBatchConflictDesc")}</p>
        <ul className="list-disc pl-4">
          {conflictPrompt.conflicts.map((conflict) => (
            <li key={`${conflict.target.entityType}:${conflict.target.entityId}`}>
              {conflict.targetTitle || conflict.target.entityId}
            </li>
          ))}
        </ul>
      </div>
    </InlineCallout>
  );
}
