import type { DocumentRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  SpaceIcon,
} from "@inkade/ui";
import {
  BookOpenIcon,
  CheckIcon,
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
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  PresentationIcon,
  PrinterIcon,
  SearchIcon,
  SendIcon,
  TextFormatIcon,
  TrashIcon,
  TuningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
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
  readonly onOpenPresentation: () => void;
  readonly onToggleShareViewerContext: () => void;
  readonly onToggleFormatBar: () => void;
  readonly onToggleEditorMode: () => void;
  readonly onToggleReadLock?: (() => void) | undefined;
  readonly onOpenDispatch?: (() => void) | undefined;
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

interface ExportActionDescriptor {
  readonly id: string;
  readonly labelKey:
    | "document.exportMarkdownLabel"
    | "editor.exportHtmlAction"
    | "document.exportDocxLabel"
    | "editor.exportPdfAction";
  readonly icon: React.ReactElement;
  readonly testId?: string | undefined;
  readonly onSelect: () => void;
}

function DocumentHeaderViewMenuGroup({
  supportsDirectMarkdown,
  isReadOnly,
  editing,
  docVersion,
  isLgUp,
  splitMode,
  shareViewerContext,
  onOpenTypography,
  onToggleFind,
  onToggleAgentDiff,
  onOpenPresentation,
  onToggleShareViewerContext,
  onToggleSplitPane,
}: {
  readonly supportsDirectMarkdown: boolean;
  readonly isReadOnly: boolean;
  readonly editing: boolean;
  readonly docVersion: number;
  readonly isLgUp: boolean;
  readonly splitMode: SplitMode;
  readonly shareViewerContext: boolean;
  readonly onOpenTypography: () => void;
  readonly onToggleFind: () => void;
  readonly onToggleAgentDiff: () => void;
  readonly onOpenPresentation: () => void;
  readonly onToggleShareViewerContext: () => void;
  readonly onToggleSplitPane: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <MenuGroup>
      <MenuGroupLabel>{t("document.headerMenuViewGroup")}</MenuGroupLabel>
      <MenuItem onClick={onOpenTypography}>
        <TextFormatIcon />
        <span>{t("document.readingTypographyMenu")}</span>
      </MenuItem>
      {supportsDirectMarkdown && !editing ? (
        <MenuItem onClick={onToggleFind}>
          <SearchIcon />
          <span>{t("editor.findActionAria")}</span>
        </MenuItem>
      ) : null}
      {docVersion > 1 ? (
        <MenuItem onClick={onToggleAgentDiff}>
          <GitDiffIcon />
          <span>{t("reader.viewDiff")}</span>
        </MenuItem>
      ) : null}
      {supportsDirectMarkdown ? (
        <MenuItem data-testid="document-presentation-btn" onClick={onOpenPresentation}>
          <PresentationIcon />
          <span>{t("document.presentAction")}</span>
        </MenuItem>
      ) : null}
      {!isReadOnly ? (
        <MenuItem data-testid="toggle-share-viewer-context" onClick={onToggleShareViewerContext}>
          {shareViewerContext ? <EyeIcon /> : <EyeOffIcon />}
          <span>{shareViewerContext ? t("document.shareViewerContextActive") : t("document.shareViewerContext")}</span>
        </MenuItem>
      ) : null}
      {isLgUp ? (
        <MenuItem onClick={onToggleSplitPane}>
          <Columns2Icon />
          <span>{splitMode !== "closed" ? t("document.splitPaneClose") : t("document.splitPaneOpen")}</span>
        </MenuItem>
      ) : null}
    </MenuGroup>
  );
}

function DocumentHeaderEditMenuGroup({
  supportsDirectMarkdown,
  editing,
  editorMode,
  showFormatBar,
  syncBacklinks,
  onToggleReadLock,
  onToggleFormatBar,
  onToggleEditorMode,
  onToggleSyncBacklinks,
  onOpenDispatch,
}: {
  readonly supportsDirectMarkdown: boolean;
  readonly editing: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly syncBacklinks: boolean;
  readonly onToggleReadLock?: (() => void) | undefined;
  readonly onToggleFormatBar: () => void;
  readonly onToggleEditorMode: () => void;
  readonly onToggleSyncBacklinks: () => void;
  readonly onOpenDispatch?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const showDirectEditActions = supportsDirectMarkdown && editing;
  if (!showDirectEditActions && !onOpenDispatch) return null;

  return (
    <MenuGroup>
      <MenuGroupLabel>{t("document.headerMenuEditGroup")}</MenuGroupLabel>
      {showDirectEditActions && onToggleReadLock ? (
        <MenuItem onClick={onToggleReadLock}>
          <BookOpenIcon />
          <span>{t("editor.readingLockMode")}</span>
        </MenuItem>
      ) : null}
      {showDirectEditActions && editorMode === "rich" ? (
        <MenuItem onClick={onToggleFormatBar}>
          <TuningIcon />
          <span className="flex-1">{t("editor.toggleFormatToolbar")}</span>
          {showFormatBar ? <CheckIcon className="ml-auto size-3.5 text-primary" /> : null}
        </MenuItem>
      ) : null}
      {showDirectEditActions ? (
        <MenuItem onClick={onToggleEditorMode}>
          <Code2Icon />
          <span>{editorMode === "rich" ? t("editor.sourceModeToggle") : t("editor.richModeToggle")}</span>
        </MenuItem>
      ) : null}
      {showDirectEditActions ? (
        <MenuItem onClick={onToggleSyncBacklinks}>
          <Link2Icon />
          <span className="flex-1">{t("document.syncBacklinksAuto")}</span>
          {syncBacklinks ? <CheckIcon className="ml-auto size-3.5 text-primary" /> : null}
        </MenuItem>
      ) : null}
      {onOpenDispatch ? (
        <MenuItem onClick={onOpenDispatch}>
          <SendIcon />
          <span>{t("document.dispatchAde")}</span>
        </MenuItem>
      ) : null}
    </MenuGroup>
  );
}

function DocumentHeaderFileMenuGroup({
  isReadOnly,
  pinned,
  spaceId,
  activeSpaces,
  exportActions,
  onTogglePin,
  onMoveSpace,
}: {
  readonly isReadOnly: boolean;
  readonly pinned: boolean;
  readonly spaceId: SpaceId;
  readonly activeSpaces: readonly Space[];
  readonly exportActions: readonly ExportActionDescriptor[];
  readonly onTogglePin: () => void;
  readonly onMoveSpace: (spaceId: SpaceId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <MenuGroup>
      <MenuGroupLabel>{t("document.headerMenuFileGroup")}</MenuGroupLabel>
      {!isReadOnly ? (
        <MenuItem onClick={onTogglePin}>
          {pinned ? <PinOffIcon /> : <PinIcon />}
          <span>{pinned ? t("document.unpin") : t("document.pin")}</span>
        </MenuItem>
      ) : null}
      {!isReadOnly && activeSpaces.length > 0 ? (
        <MenuSub>
          <MenuSubTrigger>
            <FolderMoveIcon />
            <span>{t("document.move")}</span>
          </MenuSubTrigger>
          <MenuSubPopup>
            {activeSpaces.map((s) => (
              <MenuItem disabled={s.id === spaceId} key={s.id} onClick={() => onMoveSpace(s.id)}>
                <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
                <span>{s.name}</span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
      ) : null}
      <MenuSub>
        <MenuSubTrigger>
          <DownloadIcon />
          <span>{t("common.contextExport")}</span>
        </MenuSubTrigger>
        <MenuSubPopup>
          {exportActions.map((item) => (
            <MenuItem data-testid={item.testId} key={item.id} onClick={item.onSelect}>
              {item.icon}
              <span>{t(item.labelKey)}</span>
            </MenuItem>
          ))}
        </MenuSubPopup>
      </MenuSub>
    </MenuGroup>
  );
}

export function DocumentHeaderMenu(props: DocumentHeaderMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, isReadOnly, editing, editorMode, showFormatBar, isLgUp, splitMode, syncBacklinks, shareViewerContext, activeSpaces } = props;
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const hasEditSection = !isReadOnly && ((supportsDirectMarkdown && editing) || Boolean(props.onOpenDispatch));

  const exportActions: readonly ExportActionDescriptor[] = [
    { id: "md", labelKey: "document.exportMarkdownLabel", icon: <DownloadIcon />, onSelect: props.onExportMd },
    { id: "html", labelKey: "editor.exportHtmlAction", icon: <CodeFileIcon />, onSelect: props.onExportHtml },
    { id: "docx", labelKey: "document.exportDocxLabel", icon: <FileTextIcon />, testId: "document-export-docx-item", onSelect: props.onExportDocx },
    { id: "pdf", labelKey: "editor.exportPdfAction", icon: <PrinterIcon />, onSelect: props.onPrintPdf },
  ];

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            aria-label={t("document.moreActionsAria")}
            className="text-muted-foreground hover:text-foreground"
            data-touch-expand="true"
            size="icon-sm"
            title={t("document.moreActionsAria")}
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <DocumentHeaderViewMenuGroup
          docVersion={doc.version}
          editing={editing}
          isLgUp={isLgUp}
          isReadOnly={isReadOnly}
          onOpenPresentation={props.onOpenPresentation}
          onOpenTypography={props.onOpenTypography}
          onToggleAgentDiff={props.onToggleAgentDiff}
          onToggleFind={props.onToggleFind}
          onToggleShareViewerContext={props.onToggleShareViewerContext}
          onToggleSplitPane={props.onToggleSplitPane}
          shareViewerContext={shareViewerContext}
          splitMode={splitMode}
          supportsDirectMarkdown={supportsDirectMarkdown}
        />
        {hasEditSection ? (
          <>
            <MenuSeparator />
            <DocumentHeaderEditMenuGroup
              editing={editing}
              editorMode={editorMode}
              onOpenDispatch={props.onOpenDispatch}
              onToggleEditorMode={props.onToggleEditorMode}
              onToggleFormatBar={props.onToggleFormatBar}
              onToggleReadLock={props.onToggleReadLock}
              onToggleSyncBacklinks={props.onToggleSyncBacklinks}
              showFormatBar={showFormatBar}
              supportsDirectMarkdown={supportsDirectMarkdown}
              syncBacklinks={syncBacklinks}
            />
          </>
        ) : null}
        <MenuSeparator />
        <DocumentHeaderFileMenuGroup
          activeSpaces={activeSpaces}
          exportActions={exportActions}
          isReadOnly={isReadOnly}
          onMoveSpace={props.onMoveSpace}
          onTogglePin={props.onTogglePin}
          pinned={doc.pinned}
          spaceId={doc.spaceId}
        />
        {!isReadOnly ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={props.onTrash} variant="destructive">
              <TrashIcon />
              <span>{t("document.trashAria")}</span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
