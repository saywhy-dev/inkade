import type { SavedView, SavedViewId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  ConfirmActionDialog,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  StatusDot,
} from "@inkade/ui";
import { BookmarkIcon, CloseIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";

export interface TasksSavedViewsControlProps {
  readonly savedViews: readonly SavedView[];
  readonly activeSavedViewId: SavedViewId | null;
  readonly isDirty?: boolean | undefined;
  readonly updatePending?: boolean | undefined;
  readonly deletePending: boolean;
  readonly onApply: (view: SavedView) => void;
  readonly onUpdate?: ((view: SavedView) => Promise<unknown> | void) | undefined;
  readonly onReset?: ((view: SavedView) => void) | undefined;
  readonly onDelete: (viewId: SavedViewId) => Promise<unknown> | void;
  readonly onCreate: () => void;
  readonly size?: "xs" | "sm" | undefined;
}

/**
 * Compact Saved Views switcher for Tasks. Renders nothing at all when no view exists, so the header
 * keeps a zero footprint until the user saves their first view.
 */
export function TasksSavedViewsControl({
  savedViews,
  activeSavedViewId,
  isDirty = false,
  updatePending = false,
  deletePending,
  onApply,
  onUpdate,
  onReset,
  onDelete,
  onCreate,
  size = "xs",
}: TasksSavedViewsControlProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const deleteConfirm = usePendingConfirm<SavedViewId>(onDelete, { externalPending: deletePending });
  const pendingDeleteView = savedViews.find((view) => view.id === deleteConfirm.target);
  const activeView = activeSavedViewId
    ? savedViews.find((view) => view.id === activeSavedViewId) ?? null
    : null;

  if (savedViews.length === 0) return null;

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.savedViewsAria")}
            className="gap-1"
            data-dirty={isDirty && activeView ? "true" : undefined}
            data-testid="tasks-saved-views-trigger"
            data-touch-expand="true"
            size={size}
            title={isDirty && activeView ? t("entities.unsavedViewChanges") : t("tasks.savedViewsAria")}
            variant={activeSavedViewId ? "secondary" : "ghost"}
          />
        }
      >
        <BookmarkIcon className="size-3.5" />
        <span className="hidden md:inline">{t("tasks.savedViewsLabel")}</span>
        {isDirty && activeView ? (
          <StatusDot data-testid="tasks-saved-view-dirty" size="xs" tone="warning" />
        ) : (
          <span className="font-mono text-[11px] tabular-nums">{savedViews.length}</span>
        )}
      </PopoverTrigger>
      <PopoverPopup align="end" className="flex w-64 flex-col p-1.5" density="flush" sideOffset={4}>
        {activeView && isDirty ? (
          <div
            className="mb-1 flex flex-col gap-1.5 rounded-md border border-warning-border bg-warning-subtle px-2 py-1.5"
            data-testid="tasks-saved-view-dirty-panel"
          >
            <span className="text-[11px] font-medium text-warning-text">
              {t("entities.unsavedViewChanges")}
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {onUpdate ? (
                <Button
                  data-testid="tasks-saved-view-update-btn"
                  disabled={updatePending}
                  loading={updatePending}
                  onClick={() => {
                    void onUpdate(activeView);
                    setOpen(false);
                  }}
                  size="xs"
                  type="button"
                  variant="secondary"
                >
                  {t("entities.updateSavedViewAction")}
                </Button>
              ) : null}
              {onReset ? (
                <Button
                  data-testid="tasks-saved-view-reset-btn"
                  onClick={() => {
                    onReset(activeView);
                    setOpen(false);
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("entities.resetSavedViewAction")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        <ScrollArea className="max-h-72" lockAxis="x" scrollFade>
          <div className="flex flex-col gap-0.5">
            {savedViews.map((view) => {
              const active = view.id === activeSavedViewId;
              return (
                <div
                  className={cn(
                    "group flex items-center gap-1 rounded-md pr-1 transition-colors hover:bg-accent",
                    active && "bg-secondary/60",
                  )}
                  key={view.id}
                >
                  <button
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground"
                    data-testid="tasks-saved-view-item"
                    onClick={() => {
                      onApply(view);
                      setOpen(false);
                    }}
                    type="button"
                  >
                    <BookmarkIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{view.name}</span>
                  </button>
                  <Button
                    aria-label={t("tasks.savedViewDeleteAria", { name: view.name })}
                    className="text-muted-foreground/60 transition-colors hover:text-destructive-text focus-visible:text-destructive-text"
                    disabled={deleteConfirm.pending}
                    onClick={() => deleteConfirm.requestOpen(view.id)}
                    size="icon-xs"
                    title={t("common.delete")}
                    variant="ghost"
                  >
                    <CloseIcon />
                  </Button>
                </div>
              );
            })}
          </div>
        </ScrollArea>
        <div className="mt-1 border-t border-[var(--inkade-divider)] pt-1">
          <button
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => {
              onCreate();
              setOpen(false);
            }}
            type="button"
          >
            <PlusIcon className="size-3.5" />
            <span>{t("common.filterSaveAsView")}</span>
          </button>
        </div>
      </PopoverPopup>
      </Popover>
      <ConfirmActionDialog
      confirmLabel={t("common.delete")}
      destructive
      description={t("tasks.savedViewDeleteConfirmDesc", { name: pendingDeleteView?.name ?? "" })}
      onConfirm={deleteConfirm.confirm}
      onOpenChange={deleteConfirm.handleOpenChange}
      open={deleteConfirm.open}
      pending={deleteConfirm.pending}
      testId="tasks-saved-view-delete-confirm"
        title={t("tasks.savedViewDeleteConfirmTitle")}
      />
    </>
  );
}
