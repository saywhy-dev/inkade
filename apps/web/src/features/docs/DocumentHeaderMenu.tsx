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
import { CheckIcon } from "@solar-icons/react/linear/check";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { CodeFileIcon } from "@solar-icons/react/linear/code-file";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { EyeIcon } from "@solar-icons/react/linear/eye";
import { EyeOffIcon } from "@solar-icons/react/linear/eye-off";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import { PinIcon } from "@solar-icons/react/linear/pin";
import { PinOffIcon } from "@solar-icons/react/linear/pin-off";
import { PresentationGraphIcon } from "@solar-icons/react/linear/presentation-graph";
import { PrinterIcon } from "@solar-icons/react/linear/printer";
import { ShareIcon } from "@solar-icons/react/linear/share";
import { TextFormatIcon } from "@solar-icons/react/linear/text-format";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { Tuning2Icon } from "@solar-icons/react/linear/tuning-2";
import type React from "react";
import type { SplitMode } from "./types.ts";

export interface DocumentHeaderMenuProps {
  readonly doc: Pick<DocumentRecord, "id" | "kind" | "spaceId" | "version" | "pinned">;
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

function DocumentSpaceAndExportMenuItems({
  doc,
  activeSpaces,
  onOpenShare,
  onTogglePin,
  onMoveSpace,
  onExportMd,
  onExportHtml,
  onExportDocx,
  onPrintPdf,
  onTrash,
}: Pick<
  DocumentHeaderMenuProps,
  | "doc"
  | "activeSpaces"
  | "onOpenShare"
  | "onTogglePin"
  | "onMoveSpace"
  | "onExportMd"
  | "onExportHtml"
  | "onExportDocx"
  | "onPrintPdf"
  | "onTrash"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <MenuItem onClick={onOpenShare}><ShareIcon /><span>{t("document.shareAction")}</span></MenuItem>
      <MenuItem onClick={onTogglePin}>{doc.pinned ? <PinOffIcon /> : <PinIcon />}<span>{doc.pinned ? t("document.unpin") : t("document.pin")}</span></MenuItem>
      <MenuSub>
        <MenuSubTrigger><MoveToFolderIcon /><span>{t("document.move")}</span></MenuSubTrigger>
        <MenuSubPopup>
          {activeSpaces.map((s) => (
            <MenuItem disabled={s.id === doc.spaceId} key={s.id} onClick={() => onMoveSpace(s.id)}>
              <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" /><span>{s.name}</span>
            </MenuItem>
          ))}
        </MenuSubPopup>
      </MenuSub>
      <MenuItem onClick={onExportMd}><DownloadIcon /><span>{t("document.exportMarkdownLabel")}</span></MenuItem>
      <MenuItem onClick={onExportHtml}><CodeFileIcon /><span>{t("editor.exportHtmlAction")}</span></MenuItem>
      <MenuItem data-testid="document-export-docx-item" onClick={onExportDocx}><FileTextIcon /><span>{t("document.exportDocxLabel")}</span></MenuItem>
      <MenuItem onClick={onPrintPdf}><PrinterIcon /><span>{t("editor.exportPdfAction")}</span></MenuItem>
      <MenuSeparator />
      <MenuItem onClick={onTrash} variant="destructive"><TrashBinMinimalisticIcon /><span>{t("document.trashAria")}</span></MenuItem>
    </>
  );
}

export function DocumentHeaderMenu(props: DocumentHeaderMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, isReadOnly, editing, editorMode, showFormatBar, isLgUp, splitMode, syncBacklinks, shareViewerContext } = props;

  return (
    <Menu>
      <MenuTrigger render={<Button aria-label={t("document.moreActionsAria")} className="text-muted-foreground hover:text-foreground" size="icon-sm" title={t("document.moreActionsAria")} variant="ghost" />}>
        <MenuDotsIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={props.onOpenTypography}><TextFormatIcon /><span>{t("document.readingTypographyMenu")}</span></MenuItem>
        <MenuItem onClick={props.onToggleFind}><MagnifierIcon /><span>{t("editor.findActionAria")}</span></MenuItem>
        {doc.version > 1 && <MenuItem onClick={props.onToggleAgentDiff}><GitDiffIcon /><span>{t("reader.viewDiff")}</span></MenuItem>}
        {doc.kind !== "outline" && (
          <MenuItem data-testid="document-presentation-btn" onClick={props.onOpenPresentation}><PresentationGraphIcon /><span>{t("document.presentAction")}</span></MenuItem>
        )}
        {!isReadOnly && (
          <MenuItem data-testid="toggle-share-viewer-context" onClick={props.onToggleShareViewerContext}>
            {shareViewerContext ? <EyeIcon /> : <EyeOffIcon />}
            <span>{shareViewerContext ? t("document.shareViewerContextActive") : t("document.shareViewerContext")}</span>
          </MenuItem>
        )}
        {doc.kind !== "outline" && !isReadOnly && editing && (
          <>
            <MenuSeparator />
            {editorMode === "rich" && (
              <MenuItem onClick={props.onToggleFormatBar}>
                <Tuning2Icon />
                <span className="flex-1">{t("editor.toggleFormatToolbar")}</span>
                {showFormatBar ? <CheckIcon className="ml-auto size-3.5 text-primary" /> : null}
              </MenuItem>
            )}
            <MenuItem onClick={props.onToggleEditorMode}><Code2Icon /><span>{editorMode === "rich" ? t("editor.sourceModeToggle") : t("editor.richModeToggle")}</span></MenuItem>
            <MenuItem onClick={props.onToggleSyncBacklinks}>
              <LinkMinimalistic2Icon />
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
        <DocumentSpaceAndExportMenuItems {...props} />
      </MenuPopup>
    </Menu>
  );
}
