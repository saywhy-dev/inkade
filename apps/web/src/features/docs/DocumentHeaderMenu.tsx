import type { DocumentRecord, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Menu,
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
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PresentationIcon,
  PrinterIcon,
  SearchIcon,
  SendIcon,
  ShareIcon,
  TextFormatIcon,
  TrashIcon,
  TuningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { computeDocumentReadingStats } from "../shell/daily-studio.ts";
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
  readonly onOpenShare: () => void;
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

function DocumentMenuReadingMeta({
  version,
  readingStats,
}: {
  readonly version: number;
  readonly readingStats: { readonly wordCount: number; readonly charCount: number; readonly minutes: number };
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <MenuSeparator />
      <div
        className="flex items-center gap-1.5 px-2 py-1 text-[11px] tabular-nums text-muted-foreground/80"
        data-testid="document-menu-reading-meta"
        role="presentation"
      >
        <span>{t("document.statusWordCharCount", { words: readingStats.wordCount, chars: readingStats.charCount })}</span>
        <span aria-hidden="true">·</span>
        <span>{t("reader.readingTime", { minutes: readingStats.minutes })}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono" title={t("document.statusRevisionsCount", { count: version })}>{t("common.version", { version })}</span>
      </div>
    </>
  );
}

export function DocumentHeaderMenu(props: DocumentHeaderMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, isReadOnly, editing, editorMode, showFormatBar, isLgUp, splitMode, syncBacklinks, shareViewerContext, activeSpaces } = props;
  const supportsDirectMarkdown = DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit;
  const readingStats = useMemo(
    () => computeDocumentReadingStats(doc.contentMarkdown ?? ""),
    [doc.contentMarkdown],
  );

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
        <MenuItem onClick={props.onOpenTypography}><TextFormatIcon /><span>{t("document.readingTypographyMenu")}</span></MenuItem>
        <MenuItem onClick={props.onToggleFind}><SearchIcon /><span>{t("editor.findActionAria")}</span></MenuItem>
        {doc.version > 1 && <MenuItem onClick={props.onToggleAgentDiff}><GitDiffIcon /><span>{t("reader.viewDiff")}</span></MenuItem>}
        {supportsDirectMarkdown && (
          <MenuItem data-testid="document-presentation-btn" onClick={props.onOpenPresentation}><PresentationIcon /><span>{t("document.presentAction")}</span></MenuItem>
        )}
        {!isReadOnly && (
          <MenuItem data-testid="toggle-share-viewer-context" onClick={props.onToggleShareViewerContext}>
            {shareViewerContext ? <EyeIcon /> : <EyeOffIcon />}
            <span>{shareViewerContext ? t("document.shareViewerContextActive") : t("document.shareViewerContext")}</span>
          </MenuItem>
        )}
        {supportsDirectMarkdown && !isReadOnly && props.onToggleReadLock ? (
          <MenuItem onClick={props.onToggleReadLock}>
            {editing ? <BookOpenIcon /> : <PencilIcon />}
            <span>{editing ? t("editor.readingLockMode") : t("editor.resumeDirectEdit")}</span>
          </MenuItem>
        ) : null}
        {!isReadOnly && props.onOpenDispatch ? (
          <MenuItem onClick={props.onOpenDispatch}>
            <SendIcon />
            <span>{t("document.dispatchAde")}</span>
          </MenuItem>
        ) : null}
        {supportsDirectMarkdown && !isReadOnly && editing && (
          <>
            <MenuSeparator />
            {editorMode === "rich" && (
              <MenuItem onClick={props.onToggleFormatBar}>
                <TuningIcon />
                <span className="flex-1">{t("editor.toggleFormatToolbar")}</span>
                {showFormatBar ? <CheckIcon className="ml-auto size-3.5 text-primary" /> : null}
              </MenuItem>
            )}
            <MenuItem onClick={props.onToggleEditorMode}>
              <Code2Icon /><span>{editorMode === "rich" ? t("editor.sourceModeToggle") : t("editor.richModeToggle")}</span>
            </MenuItem>
            <MenuItem onClick={props.onToggleSyncBacklinks}>
              <Link2Icon />
              <span className="flex-1">{t("document.syncBacklinksAuto")}</span>
              {syncBacklinks ? <CheckIcon className="ml-auto size-3.5 text-primary" /> : null}
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        {isLgUp && (
          <MenuItem onClick={props.onToggleSplitPane}>
            <Columns2Icon /><span>{splitMode !== "closed" ? t("document.splitPaneClose") : t("document.splitPaneOpen")}</span>
          </MenuItem>
        )}
        <MenuItem onClick={props.onOpenShare}><ShareIcon /><span>{t("document.shareAction")}</span></MenuItem>
        <MenuItem onClick={props.onTogglePin}>
          {doc.pinned ? <PinOffIcon /> : <PinIcon />}<span>{doc.pinned ? t("document.unpin") : t("document.pin")}</span>
        </MenuItem>
        <MenuSub>
          <MenuSubTrigger><FolderMoveIcon /><span>{t("document.move")}</span></MenuSubTrigger>
          <MenuSubPopup>
            {activeSpaces.map((s) => (
              <MenuItem disabled={s.id === doc.spaceId} key={s.id} onClick={() => props.onMoveSpace(s.id)}>
                <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" /><span>{s.name}</span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>
            <DownloadIcon />
            <span>{t("common.contextExport")}</span>
          </MenuSubTrigger>
          <MenuSubPopup>
            {exportActions.map((item) => (
              <MenuItem data-testid={item.testId} key={item.id} onClick={item.onSelect}>
                {item.icon}<span>{t(item.labelKey)}</span>
              </MenuItem>
            ))}
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        <MenuItem onClick={props.onTrash} variant="destructive"><TrashIcon /><span>{t("document.trashAria")}</span></MenuItem>
        {supportsDirectMarkdown ? <DocumentMenuReadingMeta readingStats={readingStats} version={doc.version} /> : null}
      </MenuPopup>
    </Menu>
  );
}
