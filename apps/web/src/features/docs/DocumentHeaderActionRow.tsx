import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeRelatedDocuments, useOptionalInkadeSdkContext, usePendingCreateEntity } from "@inkade/sdk/react";
import { Button } from "@inkade/ui";
import {
  ChatIcon,
  Code2Icon,
  GitDiffIcon,
  ListIcon,
  PencilIcon,
  ShareIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { QueryClientContext } from "@tanstack/react-query";
import type React from "react";
import { useContext } from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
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

function buildHeaderMenuProps({
  doc,
  space,
  view,
  save,
  onOpenTypography,
  docActions,
}: Pick<
  DocumentHeaderActionRowProps,
  "doc" | "space" | "view" | "save" | "onOpenTypography" | "docActions"
>): DocumentHeaderMenuProps {
  return {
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
    onToggleReadLock: view.editing ? docActions.onLockReadMode : docActions.onEnterEditMode,
    onOpenDispatch: docActions.onOpenDispatch,
    onToggleSyncBacklinks: docActions.onToggleSyncBacklinks,
    onToggleSplitPane: docActions.onToggleSplitPane,
    onTogglePin: docActions.onTogglePin,
    onMoveSpace: docActions.onMoveSpace,
    onExportMd: docActions.onExportMd,
    onExportHtml: docActions.onExportHtml,
    onExportDocx: docActions.onExportDocx,
    onPrintPdf: docActions.onPrintPdf,
    onTrash: docActions.onTrash,
  };
}

function ConnectedRelatedNotesHintButton({
  docId,
}: {
  readonly docId: DocumentRecord["id"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const pendingCreate = usePendingCreateEntity(docId);
  const relatedQuery = useInkadeRelatedDocuments(pendingCreate ? undefined : docId, 8);
  const count = relatedQuery.data?.length ?? 0;
  if (count === 0) return null;

  return (
    <Button
      aria-label={t("document.relatedNotesHint", { count })}
      className="gap-1 text-muted-foreground hover:text-foreground"
      data-testid="doc-header-related-notes-hint"
      data-touch-expand="true"
      onClick={() => useWorkspaceShellStore.getState().openInspectorTab("relations")}
      size="sm"
      title={t("document.relatedNotesHint", { count })}
      type="button"
      variant="ghost"
    >
      <SparklesIcon className="size-3.5" />
      <span className="font-mono text-[11px] tabular-nums">{count}</span>
    </Button>
  );
}

/**
 * Calm top header actions: conditional Diff/Mode + Annotations drawer shortcut +
 * Share + overflow `⋯` menu.
 */
export function DocumentHeaderActionRow(props: DocumentHeaderActionRowProps): React.ReactElement {
  const { doc, space, draftIsUnmaterialized, view, save, onOpenTypography, navActions, docActions, anchorRef } = props;
  const { t } = useInkadeTranslation();
  const queryClient = useContext(QueryClientContext);
  const sdkCtx = useOptionalInkadeSdkContext();
  const canQueryRelated = Boolean(!draftIsUnmaterialized && doc.id && queryClient && sdkCtx);
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const isClip = !DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsYjs && supportsDirectMarkdown;
  const annotationsCount = view.annotationsCount ?? 0;
  const menuProps = buildHeaderMenuProps({ doc, space, view, save, onOpenTypography, docActions });

  return (
    <div
      className="flex shrink-0 items-center gap-0.5 text-muted-foreground [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:1px]"
      data-testid="document-header-actions"
      ref={anchorRef}
    >
      {doc.version > 1 && (doc.unreadAgentUpdate || view.showAgentDiff) ? (
        <Button aria-label={t("reader.viewDiff")} aria-pressed={view.showAgentDiff} className="text-muted-foreground hover:text-foreground" data-touch-expand="true" onClick={docActions.onToggleAgentDiff} size="icon-sm" title={t("reader.viewDiff")} type="button" variant={view.showAgentDiff ? "secondary" : "ghost"}>
          <GitDiffIcon />
        </Button>
      ) : null}
      {supportsDirectMarkdown && view.tocCount > 0 ? (
        <Button aria-label={t("document.tocAria")} className="text-muted-foreground hover:text-foreground lg:hidden" data-touch-expand="true" onClick={navActions.onOpenMobileToc} size="icon-sm" title={t("document.tocAria")} type="button" variant="ghost">
          <ListIcon />
        </Button>
      ) : null}
      {supportsDirectMarkdown && !view.isReadOnly && view.editing && view.editorMode === "source" ? (
        <Button aria-label={t("editor.richModeToggle")} className="text-foreground" data-touch-expand="true" onClick={() => docActions.onSetEditorMode("rich")} size="icon-sm" title={t("editor.richModeToggle")} type="button" variant="secondary">
          <Code2Icon />
        </Button>
      ) : null}
      {supportsDirectMarkdown && !view.isReadOnly && !view.editing ? (
        <Button aria-label={isClip ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")} className="gap-1.5 text-foreground" data-touch-expand="true" onClick={docActions.onEnterEditMode} size="sm" title={isClip ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")} type="button" variant="secondary">
          <PencilIcon className="size-3.5" />
          <span className="hidden @[36rem]/header:inline">{isClip ? t("editor.clipReadModePill") : t("editor.readingModePill")}</span>
        </Button>
      ) : null}
      {canQueryRelated ? <ConnectedRelatedNotesHintButton docId={doc.id} /> : null}
      {!draftIsUnmaterialized && navActions.onOpenAnnotations ? (
        <Button aria-label={annotationsCount > 0 ? `${t("inspector.tabAnnotations")} ${annotationsCount}` : t("inspector.tabAnnotations")} className="gap-1 text-muted-foreground hover:text-foreground" data-testid="doc-header-annotations-btn" data-touch-expand="true" onClick={navActions.onOpenAnnotations} size={annotationsCount > 0 ? "sm" : "icon-sm"} title={t("inspector.tabAnnotations")} type="button" variant="ghost">
          <ChatIcon className="size-3.5" />
          {annotationsCount > 0 ? <span className="font-mono text-[11px] tabular-nums">{annotationsCount}</span> : null}
        </Button>
      ) : null}
      {!draftIsUnmaterialized ? (
        <Button aria-label={t("document.shareAction")} className="text-muted-foreground hover:text-foreground" data-touch-expand="true" onClick={docActions.onOpenShare} size="sm" title={t("document.shareAction")} type="button" variant="ghost">
          <ShareIcon className="size-3.5" />
          <span className="hidden @[40rem]/header:inline">{t("document.shareAction")}</span>
        </Button>
      ) : null}
      {!draftIsUnmaterialized ? <DocumentHeaderMenu {...menuProps} /> : null}
    </div>
  );
}
