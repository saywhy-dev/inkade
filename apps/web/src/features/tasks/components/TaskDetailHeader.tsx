import type { Space, WorkspaceTaskItem } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  DrawerHeader,
  DrawerTitle,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SpaceIcon,
} from "@inkade/ui";
import {
  ArrowRightIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  SendIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { getTaskSourceEngineBadgeKey } from "../../shared/task-presenters.ts";

export interface TaskDetailHeaderProps {
  readonly item: WorkspaceTaskItem;
  readonly space?: Space | undefined;
  readonly readonly: boolean;
  readonly isMarkdownEngine: boolean;
  readonly pending: boolean;
  readonly saveIndicator: "idle" | "saving" | "saved" | "error";
  readonly onRetrySave?: (() => void) | undefined;
  readonly canConvertNote: boolean;
  readonly convertingNoteToDoc: boolean;
  readonly confirmingDelete: boolean;
  readonly deleting: boolean;
  readonly onToggleComplete?: ((item: WorkspaceTaskItem, nextChecked: boolean) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onBeforeNavigate: () => void;
  readonly onConvertNoteToDoc?: (() => void) | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onRequestDelete?: (() => void) | undefined;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: () => void;
}

function TaskDetailSaveStatus({
  pending,
  saveIndicator,
  onRetrySave,
}: {
  readonly pending: boolean;
  readonly saveIndicator: "idle" | "saving" | "saved" | "error";
  readonly onRetrySave?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (pending || saveIndicator === "saving") {
    return (
      <span className="text-[11px] text-muted-foreground" data-testid="task-detail-save-indicator">
        {t("tasks.detailAutoSaving")}
      </span>
    );
  }
  if (saveIndicator === "saved") {
    return (
      <span className="text-[11px] text-success-text" data-testid="task-detail-save-indicator">
        {t("tasks.detailAutoSaved")}
      </span>
    );
  }
  if (saveIndicator === "error") {
    return (
      <button
        className="cursor-pointer rounded px-1 py-0.5 text-[11px] font-medium text-destructive-text underline-offset-2 hover:underline"
        data-testid="task-detail-save-indicator"
        onClick={onRetrySave}
        type="button"
      >
        {t("tasks.detailAutoSaveFailed")}
      </button>
    );
  }
  return null;
}

function TaskDetailMoreActionsMenu({
  item,
  isMarkdownEngine,
  canConvertNote,
  convertingNoteToDoc,
  onConvertNoteToDoc,
  onDispatchAde,
  onRequestDelete,
}: Pick<
  TaskDetailHeaderProps,
  | "item"
  | "isMarkdownEngine"
  | "canConvertNote"
  | "convertingNoteToDoc"
  | "onConvertNoteToDoc"
  | "onDispatchAde"
  | "onRequestDelete"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("tasks.detailMoreActionsAria")}
            size="icon-xs"
            type="button"
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        {!isMarkdownEngine && canConvertNote && onConvertNoteToDoc ? (
          <MenuItem
            data-testid="task-convert-note-to-doc-btn"
            disabled={convertingNoteToDoc}
            onClick={onConvertNoteToDoc}
          >
            <FileTextIcon />
            <span>{t("tasks.convertNoteToDoc")}</span>
          </MenuItem>
        ) : null}
        {onDispatchAde ? (
          <MenuItem onClick={() => onDispatchAde(item)}>
            <SendIcon />
            <span>{t("document.dispatchAde")}</span>
          </MenuItem>
        ) : null}
        {!isMarkdownEngine && onRequestDelete ? (
          <>
            {onDispatchAde || canConvertNote ? <MenuSeparator /> : null}
            <MenuItem
              data-testid="task-detail-delete-btn"
              onClick={onRequestDelete}
              variant="destructive"
            >
              <TrashIcon />
              <span>{t("tasks.deleteTask")}</span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function TaskDetailHeader({
  item,
  space,
  readonly,
  isMarkdownEngine,
  pending,
  saveIndicator,
  onRetrySave,
  canConvertNote,
  convertingNoteToDoc,
  confirmingDelete,
  deleting,
  onToggleComplete,
  onJumpToContext,
  onBeforeNavigate,
  onConvertNoteToDoc,
  onDispatchAde,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: TaskDetailHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sourceBadgeKey = getTaskSourceEngineBadgeKey(item.sourceEngine, item.document.kind);
  const showMoreMenu = !readonly && (canConvertNote || onDispatchAde || (!isMarkdownEngine && onRequestDelete));

  return (
    <DrawerHeader className="border-b border-[var(--inkade-divider)] pb-3">
      <div className="flex min-w-0 items-center justify-between gap-2 pr-7">
        <div className="flex min-w-0 items-center gap-2">
          {onToggleComplete ? (
            <Checkbox
              aria-label={t("tasks.detailTitle")}
              checked={item.node.checked === true}
              disabled={readonly}
              onCheckedChange={(checked) => onToggleComplete(item, Boolean(checked))}
            />
          ) : null}
          <DrawerTitle className="sr-only">{t("tasks.detailTitle")}</DrawerTitle>
          <Badge size="sm" variant="secondary">
            {t(sourceBadgeKey)}
          </Badge>
          {space ? (
            <span className="hidden min-w-0 items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span className="max-w-20 truncate">{space.name}</span>
            </span>
          ) : null}
          {onJumpToContext ? (
            <button
              className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => {
                onBeforeNavigate();
                onJumpToContext(item);
              }}
              title={t("tasks.jumpToContext")}
              type="button"
            >
              <FileTextIcon className="size-3 shrink-0" />
              <span className="max-w-36 truncate">{item.document.title}</span>
              <ArrowRightIcon className="size-3 shrink-0 opacity-70" />
            </button>
          ) : (
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <FileTextIcon className="size-3 shrink-0" />
              <span className="max-w-36 truncate">{item.document.title}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <TaskDetailSaveStatus onRetrySave={onRetrySave} pending={pending} saveIndicator={saveIndicator} />
          {showMoreMenu ? (
            <TaskDetailMoreActionsMenu
              canConvertNote={canConvertNote}
              convertingNoteToDoc={convertingNoteToDoc}
              isMarkdownEngine={isMarkdownEngine}
              item={item}
              onConvertNoteToDoc={onConvertNoteToDoc}
              onDispatchAde={onDispatchAde}
              onRequestDelete={onRequestDelete}
            />
          ) : null}
        </div>
      </div>

      {confirmingDelete && !readonly && !isMarkdownEngine ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs">
          <span className="font-medium text-destructive-text">{t("tasks.deleteTask")}</span>
          <div className="flex items-center gap-1.5">
            <Button disabled={deleting} onClick={onCancelDelete} size="xs" type="button" variant="ghost">
              {t("common.cancel")}
            </Button>
            <Button
              data-testid="task-detail-delete-confirm-btn"
              disabled={deleting}
              loading={deleting}
              onClick={onConfirmDelete}
              size="xs"
              type="button"
              variant="destructive"
            >
              {t("tasks.deleteTaskConfirm")}
            </Button>
          </div>
        </div>
      ) : null}
    </DrawerHeader>
  );
}
