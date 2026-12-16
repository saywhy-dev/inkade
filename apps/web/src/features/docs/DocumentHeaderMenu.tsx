import type { DocumentRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import {
  BookOpenIcon,
  Code2Icon,
  CodeFileIcon,
  Columns2Icon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  FolderMoveIcon,
  GitDiffIcon,
  Link2Icon,
  PinIcon,
  PinOffIcon,
  PresentationIcon,
  PrinterIcon,
  SearchIcon,
  SendIcon,
  SparklesIcon,
  TextFormatIcon,
  TrashIcon,
  TuningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { buildDocumentContextPackExportRequest } from "../context-pack/context-pack-export-requests.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { SplitMode } from "./types.ts";

export interface DocumentHeaderMenuProps {
  readonly doc: Pick<DocumentRecord, "id" | "kind" | "spaceId" | "version" | "pinned" | "contentMarkdown">;
  readonly isReadOnly: boolean;
  readonly editing: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly isLgUp: boolean;
  readonly splitMode: SplitMode;
  readonly syncBacklinks: boolean;
  readonly shareViewerContext: boolean;
  readonly activeSpaces: readonly Space[];
  readonly onOpenTypography: () => void;
  readonly onToggleFind: () => void;
  readonly onToggleAgentDiff: () => void;
  readonly onOpenHistoryReview?: (() => void) | undefined;
  readonly onOpenPresentation: () => void;
  readonly onToggleShareViewerContext: () => void;
  readonly onToggleFormatBar: () => void;
  readonly onToggleEditorMode: () => void;
  readonly onToggleReadLock?: (() => void) | undefined;
  readonly onOpenDispatch?: (() => void) | undefined;
  readonly docTitle?: string | undefined;
  readonly onToggleSyncBacklinks: () => void;
  readonly onToggleSplitPane: () => void;
  readonly onTogglePin: () => void;
  readonly onMoveSpace: (spaceId: SpaceId) => void;
  readonly onExportMd: () => void;
  readonly onExportHtml: () => void;
  readonly onExportDocx: () => void;
  readonly onPrintPdf: () => void;
  readonly onTrash: () => void;
}

type DocumentMenuTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

function buildViewGroupItems(
  props: DocumentHeaderMenuProps,
  supportsDirectMarkdown: boolean,
  t: DocumentMenuTranslateFn,
): EntityActionSpec[] {
  const { doc, isReadOnly, editing, isLgUp, splitMode, shareViewerContext } = props;
  const items: EntityActionSpec[] = [
    {
      kind: "item",
      id: "typography",
      label: t("document.readingTypographyMenu"),
      icon: <TextFormatIcon className="size-3.5" />,
      onSelect: props.onOpenTypography,
    },
  ];
  if (supportsDirectMarkdown && !editing) {
    items.push({
      kind: "item",
      id: "find",
      label: t("editor.findActionAria"),
      icon: <SearchIcon className="size-3.5" />,
      onSelect: props.onToggleFind,
    });
  }
  if (doc.version > 1) {
    items.push({
      kind: "item",
      id: "history-review",
      label: t("reader.viewDiff"),
      icon: <GitDiffIcon className="size-3.5" />,
      onSelect: props.onOpenHistoryReview ?? props.onToggleAgentDiff,
    });
  }
  if (supportsDirectMarkdown) {
    items.push({
      kind: "item",
      id: "presentation",
      testId: "document-presentation-btn",
      label: t("document.presentAction"),
      icon: <PresentationIcon className="size-3.5" />,
      onSelect: props.onOpenPresentation,
    });
  }
  if (!isReadOnly) {
    items.push({
      kind: "item",
      id: "share-viewer-context",
      testId: "toggle-share-viewer-context",
      label: shareViewerContext ? t("document.shareViewerContextActive") : t("document.shareViewerContext"),
      icon: shareViewerContext ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />,
      onSelect: props.onToggleShareViewerContext,
    });
  }
  if (isLgUp) {
    items.push({
      kind: "item",
      id: "split-pane",
      label: splitMode !== "closed" ? t("document.splitPaneClose") : t("document.splitPaneOpen"),
      icon: <Columns2Icon className="size-3.5" />,
      onSelect: props.onToggleSplitPane,
    });
  }
  return items;
}

function buildEditGroupItems(
  props: DocumentHeaderMenuProps,
  supportsDirectMarkdown: boolean,
  t: DocumentMenuTranslateFn,
): EntityActionSpec[] {
  const showDirectEditActions = supportsDirectMarkdown && props.editing;
  if (!showDirectEditActions && !props.onOpenDispatch) return [];
  const items: EntityActionSpec[] = [];
  if (showDirectEditActions && props.onToggleReadLock) {
    items.push({
      kind: "item",
      id: "reading-lock",
      label: t("editor.readingLockMode"),
      icon: <BookOpenIcon className="size-3.5" />,
      onSelect: props.onToggleReadLock,
    });
  }
  if (showDirectEditActions && props.editorMode === "rich") {
    items.push({
      kind: "item",
      id: "toggle-format-bar",
      label: t("editor.toggleFormatToolbar"),
      icon: <TuningIcon className="size-3.5" />,
      checked: props.showFormatBar,
      onSelect: props.onToggleFormatBar,
    });
  }
  if (showDirectEditActions) {
    items.push(
      {
        kind: "item",
        id: "toggle-editor-mode",
        label: props.editorMode === "rich" ? t("editor.sourceModeToggle") : t("editor.richModeToggle"),
        icon: <Code2Icon className="size-3.5" />,
        onSelect: props.onToggleEditorMode,
      },
      {
        kind: "item",
        id: "toggle-sync-backlinks",
        label: t("document.syncBacklinksAuto"),
        icon: <Link2Icon className="size-3.5" />,
        checked: props.syncBacklinks,
        onSelect: props.onToggleSyncBacklinks,
      },
    );
  }
  if (props.onOpenDispatch) {
    items.push({
      kind: "item",
      id: "dispatch-ade",
      label: t("document.dispatchAde"),
      icon: <SendIcon className="size-3.5" />,
      onSelect: props.onOpenDispatch,
    });
  }
  return items;
}

function buildFileGroupItems(
  props: DocumentHeaderMenuProps,
  handleExportContextPack: () => void,
  t: DocumentMenuTranslateFn,
): EntityActionSpec[] {
  const { doc, isReadOnly, activeSpaces } = props;
  const items: EntityActionSpec[] = [];
  if (!isReadOnly) {
    items.push({
      kind: "item",
      id: "toggle-pin",
      label: doc.pinned ? t("document.unpin") : t("document.pin"),
      icon: doc.pinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />,
      onSelect: props.onTogglePin,
    });
    if (activeSpaces.length > 0) {
      items.push({
        kind: "sub",
        id: "move-space",
        label: t("document.move"),
        icon: <FolderMoveIcon className="size-3.5" />,
        items: activeSpaces.map((space) => ({
          kind: "item",
          id: `move-${space.id}`,
          label: space.name,
          icon: <SpaceIcon color={space.color} icon={space.icon} size="xs" tone="mono" />,
          disabled: space.id === doc.spaceId,
          onSelect: () => props.onMoveSpace(space.id),
        })),
      });
    }
  }
  items.push(
    {
      kind: "item",
      id: "export-context-pack",
      testId: "document-export-context-pack-item",
      label: t("connect.packExportDocumentLabel"),
      icon: <SparklesIcon className="size-3.5" />,
      onSelect: handleExportContextPack,
    },
    {
      kind: "sub",
      id: "export-sub",
      label: t("common.contextExport"),
      icon: <DownloadIcon className="size-3.5" />,
      items: [
        { kind: "item", id: "md", label: t("document.exportMarkdownLabel"), icon: <DownloadIcon className="size-3.5" />, onSelect: props.onExportMd },
        { kind: "item", id: "html", label: t("editor.exportHtmlAction"), icon: <CodeFileIcon className="size-3.5" />, onSelect: props.onExportHtml },
        { kind: "item", id: "docx", testId: "document-export-docx-item", label: t("document.exportDocxLabel"), icon: <FileTextIcon className="size-3.5" />, onSelect: props.onExportDocx },
        { kind: "item", id: "pdf", label: t("editor.exportPdfAction"), icon: <PrinterIcon className="size-3.5" />, onSelect: props.onPrintPdf },
      ],
    },
  );
  return items;
}

export function DocumentHeaderMenu(props: DocumentHeaderMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, isReadOnly, editing } = props;
  const handleExportContextPack = (): void => {
    useWorkspaceShellStore.getState().openContextPackExport(
      buildDocumentContextPackExportRequest({
        documentId: doc.id,
        documentTitle: props.docTitle ?? "",
        t,
      }),
    );
  };
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const hasEditSection = !isReadOnly && ((supportsDirectMarkdown && editing) || Boolean(props.onOpenDispatch));
  const editItems = hasEditSection ? buildEditGroupItems(props, supportsDirectMarkdown, t) : [];

  const menuEntries: EntityActionSpec[] = [
    { kind: "group", id: "view", label: t("document.headerMenuViewGroup"), items: buildViewGroupItems(props, supportsDirectMarkdown, t) },
    ...(editItems.length > 0
      ? [
          { kind: "separator" as const, id: "sep-edit" },
          { kind: "group" as const, id: "edit", label: t("document.headerMenuEditGroup"), items: editItems },
        ]
      : []),
    { kind: "separator", id: "sep-file" },
    { kind: "group", id: "file", label: t("document.headerMenuFileGroup"), items: buildFileGroupItems(props, handleExportContextPack, t) },
    ...(!isReadOnly
      ? [
          { kind: "separator" as const, id: "sep-danger" },
          {
            kind: "item" as const,
            id: "trash",
            label: t("document.trashAria"),
            icon: <TrashIcon className="size-3.5" />,
            variant: "destructive" as const,
            onSelect: props.onTrash,
          },
        ]
      : []),
  ];

  return (
    <EntityMoreActionsMenu
      items={menuEntries}
      label={t("document.moreActionsAria")}
      size="icon-sm"
      testId="document-header-more-menu"
      touchExpand
      triggerClassName="text-muted-foreground hover:text-foreground"
    />
  );
}
