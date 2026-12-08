import type { SavedView, SavedViewId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import { BookmarkIcon, CloseIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";

function TasksSaveViewPopover({
  createSavedViewPending,
  onCreateSavedView,
}: {
  readonly createSavedViewPending: boolean;
  readonly onCreateSavedView: (name: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [savePopoverOpen, setSavePopoverOpen] = useState(false);
  const [saveNameDraft, setSaveNameDraft] = useState("");
  const [saveViewFailed, setSaveViewFailed] = useState(false);

  return (
    <Popover onOpenChange={setSavePopoverOpen} open={savePopoverOpen}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("tasks.saveViewBtn")}
            data-testid="tasks-save-view-trigger"
            size="xs"
            type="button"
            variant="outline"
          />
        }
      >
        <BookmarkIcon className="size-3.5" />
        <span className="hidden lg:inline">{t("tasks.saveViewBtn")}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-64" viewportClassName="p-3">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const clean = saveNameDraft.trim();
            if (!clean || createSavedViewPending) return;
            setSaveViewFailed(false);
            void onCreateSavedView(clean)
              .then(() => {
                setSaveNameDraft("");
                setSavePopoverOpen(false);
              })
              .catch(() => setSaveViewFailed(true));
          }}
        >
          <Input
            autoFocus
            onChange={(e) => {
              setSaveNameDraft(e.target.value);
              if (saveViewFailed) setSaveViewFailed(false);
            }}
            placeholder={t("tasks.saveViewNamePlaceholder")}
            size="sm"
            value={saveNameDraft}
          />
          {saveViewFailed && (
            <p className="text-[11px] text-destructive-text" role="alert">
              {t("tasks.savedViewActionFailed")}
            </p>
          )}
          <Button
            disabled={!saveNameDraft.trim() || createSavedViewPending}
            loading={createSavedViewPending}
            size="xs"
            type="submit"
            variant="default"
          >
            {t("tasks.saveViewConfirm")}
          </Button>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

export function TasksSavedViewsBar({
  savedViews,
  activeSavedViewId,
  isReadOnly,
  createSavedViewPending,
  onSelectSavedView,
  onCreateSavedView,
  onDeleteSavedView,
}: {
  readonly savedViews: readonly SavedView[];
  readonly activeSavedViewId: SavedViewId | null;
  readonly isReadOnly: boolean;
  readonly createSavedViewPending: boolean;
  readonly onSelectSavedView?: ((view: SavedView | null) => void) | undefined;
  readonly onCreateSavedView?: ((name: string) => Promise<void>) | undefined;
  readonly onDeleteSavedView?: ((id: SavedViewId) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if ((!onSelectSavedView && isReadOnly) || (savedViews.length === 0 && !onCreateSavedView)) {
    return null;
  }

  return (
    <div className="flex shrink-0 items-center gap-1" data-testid="tasks-saved-views-bar">
      {savedViews.length > 0 && onSelectSavedView && (
        <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none]">
          <Button
            aria-pressed={activeSavedViewId === null}
            onClick={() => onSelectSavedView(null)}
            size="xs"
            type="button"
            variant={activeSavedViewId === null ? "secondary" : "ghost"}
          >
            {t("tasks.savedViewsAll")}
          </Button>
          {savedViews.map((sv) => {
            const selected = activeSavedViewId === sv.id;
            return (
              <div
                className={cn(
                  "inline-flex items-center rounded-md border text-xs transition-colors",
                  selected
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border/70 bg-card text-muted-foreground hover:text-foreground",
                )}
                key={sv.id}
              >
                <button
                  aria-pressed={selected}
                  className="inline-flex cursor-pointer items-center gap-1 px-2 py-1 text-xs font-medium"
                  onClick={() => onSelectSavedView(sv)}
                  type="button"
                >
                  <BookmarkIcon className="size-3" />
                  <span className="max-w-28 truncate">{sv.name}</span>
                </button>
                {!isReadOnly && onDeleteSavedView && (
                  <button
                    aria-label={t("tasks.deleteSavedViewAria", { name: sv.name })}
                    className="inline-flex cursor-pointer items-center pr-1.5 text-current/70 hover:text-destructive-text"
                    onClick={() => onDeleteSavedView(sv.id)}
                    type="button"
                  >
                    <CloseIcon className="size-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!isReadOnly && onCreateSavedView && (
        <TasksSaveViewPopover
          createSavedViewPending={createSavedViewPending}
          onCreateSavedView={onCreateSavedView}
        />
      )}
    </div>
  );
}
