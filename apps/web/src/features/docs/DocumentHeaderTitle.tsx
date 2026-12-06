import { resolveDocumentDisplayTitle, type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, SpaceIcon } from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { PanelLeftCloseIcon } from "@solar-icons/react/linear/panel-left-close";
import { PanelLeftOpenIcon } from "@solar-icons/react/linear/panel-left-open";
import type React from "react";
import type { DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";

const AUTOSAVE_STATUS_META = {
  saving: { dotClass: "animate-pulse bg-info", labelKey: "editor.autosaveSaving" },
  saved: { dotClass: "bg-success", labelKey: "editor.autosaveSaved" },
  unsaved: { dotClass: "bg-warning", labelKey: "editor.autosaveUnsaved" },
} as const;

export function DocumentHeaderTitle({
  doc,
  space,
  view,
  save,
  navActions,
}: Pick<DocumentHeaderBarProps, "space" | "view" | "save" | "navActions"> & { readonly doc: DocumentRecord }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const statusMeta = save.autosaveStatus !== "idle" ? AUTOSAVE_STATUS_META[save.autosaveStatus] : null;

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
      {view.embeddedInList && navActions.onBackToList && (
        <Button aria-label={t("library.backToList")} className="shrink-0 md:hidden" onClick={navActions.onBackToList} size="icon-xs" title={t("library.backToList")} variant="ghost">
          <ArrowLeftIcon />
        </Button>
      )}
      {view.embeddedInList && navActions.onToggleListPane && (
        <Button
          aria-label={view.listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          className="hidden shrink-0 text-muted-foreground hover:text-foreground md:inline-flex"
          data-testid="toggle-list-pane-btn"
          onClick={navActions.onToggleListPane}
          size="icon-sm"
          title={view.listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          variant="ghost"
        >
          {view.listPaneHidden ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
        </Button>
      )}
      {!view.embeddedInList && (
        <Button aria-label={t("nav.library")} className="shrink-0 md:hidden" onClick={navActions.onNavigateLibrary} size="icon-xs" title={t("nav.library")} variant="ghost">
          <ArrowLeftIcon />
        </Button>
      )}
      <button
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          view.embeddedInList && !navActions.onToggleListPane && "-ml-1.5",
        )}
        onClick={() => navActions.onNavigateSpace(doc.spaceId)}
        type="button"
      >
        {space.current ? <SpaceIcon color={space.current.color} icon={space.current.icon} size="xs" /> : null}
        <span className="max-w-28 truncate">{space.name}</span>
      </button>
      <span aria-hidden="true" className="hidden text-muted-foreground/50 md:inline">/</span>
      <span className="hidden min-w-0 truncate font-medium text-foreground md:inline">
        {resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
      </span>
      {view.editing && statusMeta && (
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" data-testid="document-autosave-status">
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", statusMeta.dotClass)} />
          <span className="hidden sm:inline">{t(statusMeta.labelKey)}</span>
        </span>
      )}
    </div>
  );
}
