import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { DisketteIcon } from "@solar-icons/react/linear/diskette";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { ListIcon } from "@solar-icons/react/linear/list";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import type React from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { DocumentHeaderMenu, type DocumentHeaderMenuProps } from "./DocumentHeaderMenu.tsx";
import type { DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";

export interface DocumentHeaderActionRowProps {
  readonly doc: DocumentRecord;
  readonly space: DocumentHeaderBarProps["space"];
  readonly draftIsUnmaterialized?: boolean | undefined;
  readonly view: DocumentHeaderBarProps["view"];
  readonly save: DocumentHeaderBarProps["save"];
  readonly onOpenTypography: () => void;
  readonly navActions: DocumentHeaderBarProps["navActions"];
  readonly docActions: DocumentHeaderBarProps["docActions"];
  readonly anchorRef: React.RefObject<HTMLDivElement | null>;
}

export function DocumentHeaderActionRow({
  doc,
  space,
  draftIsUnmaterialized,
  view,
  save,
  onOpenTypography,
  navActions,
  docActions,
  anchorRef,
}: DocumentHeaderActionRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const isClip = !DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsYjs && supportsDirectMarkdown;

  const menuProps: DocumentHeaderMenuProps = {
    doc,
    isReadOnly: view.isReadOnly,
    editing: view.editing,
    editorMode: view.editorMode,
    showFormatBar: view.showFormatBar,
    isLgUp: view.isLgUp,
    splitMode: view.splitMode,
    syncBacklinks: save.syncBacklinks,
    shareViewerContext: view.shareViewerContext,
    activeSpaces: space.activeSpaces,
    onOpenTypography,
    onToggleFind: docActions.onToggleFind,
    onToggleAgentDiff: docActions.onToggleAgentDiff,
    onOpenPresentation: docActions.onOpenPresentation,
    onToggleShareViewerContext: docActions.onToggleShareViewerContext,
    onToggleFormatBar: docActions.onToggleFormatBar,
    onToggleEditorMode: () => docActions.onSetEditorMode(view.editorMode === "rich" ? "source" : "rich"),
    onToggleSyncBacklinks: docActions.onToggleSyncBacklinks,
    onToggleSplitPane: docActions.onToggleSplitPane,
    onOpenShare: docActions.onOpenShare,
    onTogglePin: docActions.onTogglePin,
    onMoveSpace: docActions.onMoveSpace,
    onExportMd: docActions.onExportMd,
    onExportHtml: docActions.onExportHtml,
    onExportDocx: docActions.onExportDocx,
    onPrintPdf: docActions.onPrintPdf,
    onTrash: docActions.onTrash,
  };

  return (
    <div
      className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
      data-testid="document-header-actions"
      ref={anchorRef}
    >
      {doc.version > 1 && (doc.unreadAgentUpdate || view.showAgentDiff) && (
        <Button aria-label={t("reader.viewDiff")} aria-pressed={view.showAgentDiff} className="text-muted-foreground hover:text-foreground" onClick={docActions.onToggleAgentDiff} size="icon-sm" title={t("reader.viewDiff")} type="button" variant={view.showAgentDiff ? "secondary" : "ghost"}>
          <GitDiffIcon />
        </Button>
      )}
      {supportsDirectMarkdown && view.tocCount > 0 && (
        <Button aria-label={t("document.tocAria")} className="text-muted-foreground hover:text-foreground lg:hidden" onClick={navActions.onOpenMobileToc} size="icon-sm" title={t("document.tocAria")} type="button" variant="ghost">
          <ListIcon />
        </Button>
      )}
      {supportsDirectMarkdown && !view.isReadOnly && view.editing && view.editorMode === "source" && (
        <Button aria-label={t("editor.richModeToggle")} className="text-foreground" onClick={() => docActions.onSetEditorMode("rich")} size="icon-sm" title={t("editor.richModeToggle")} type="button" variant="secondary">
          <Code2Icon />
        </Button>
      )}
      {supportsDirectMarkdown && !view.isReadOnly && view.editing && save.isDirty && !draftIsUnmaterialized && (
        <Button aria-label={t("common.save")} className="text-foreground" disabled={save.hasConflict} loading={save.pending} onClick={docActions.onImmediateSave} size="icon-sm" title={t("common.save")} type="button" variant="secondary">
          <DisketteIcon />
        </Button>
      )}
      {supportsDirectMarkdown && !view.isReadOnly && view.editing && !draftIsUnmaterialized && (
        <Button aria-label={t("editor.readingLockMode")} className="text-muted-foreground hover:text-foreground" onClick={docActions.onLockReadMode} size="icon-sm" title={t("editor.readingLockMode")} type="button" variant="ghost">
          <Book2Icon />
        </Button>
      )}
      {supportsDirectMarkdown && !view.isReadOnly && !view.editing && (
        <Button
          aria-label={isClip ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")}
          className="gap-1.5 text-foreground"
          onClick={docActions.onEnterEditMode}
          size="sm"
          title={isClip ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")}
          type="button"
          variant="secondary"
        >
          <Pen2Icon className="size-3.5" />
          <span className="hidden @[36rem]/header:inline">
            {isClip ? t("editor.clipReadModePill") : t("editor.readingModePill")}
          </span>
        </Button>
      )}
      {!view.isReadOnly && !draftIsUnmaterialized && (
        <Button aria-label={t("document.dispatchAde")} className="text-muted-foreground hover:text-foreground" onClick={docActions.onOpenDispatch} size="sm" title={t("document.dispatchAde")} type="button" variant="ghost">
          <PlaneIcon className="size-3.5" />
          <span className="hidden @[44rem]/header:inline">{t("document.dispatchAde")}</span>
        </Button>
      )}
      {!draftIsUnmaterialized && <DocumentHeaderMenu {...menuProps} />}
    </div>
  );
}
