import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { TypographySettingsPanel, type ReaderTypographyPrefs } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Popover, PopoverPopup, SpaceIcon } from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DisketteIcon } from "@solar-icons/react/linear/diskette";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { ListIcon } from "@solar-icons/react/linear/list";
import { PanelLeftCloseIcon } from "@solar-icons/react/linear/panel-left-close";
import { PanelLeftOpenIcon } from "@solar-icons/react/linear/panel-left-open";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { PinIcon } from "@solar-icons/react/linear/pin";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import type React from "react";
import { useRef } from "react";
import {
  InlineDocumentTitle,
  type InlineDocumentTitleCommitOptions,
  type InlineDocumentTitleHandle,
} from "../shell/InlineDocumentTitle.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { DocumentHeaderMenu, type DocumentHeaderMenuProps } from "./DocumentHeaderMenu.tsx";
import { InlineDocumentMetaStrip } from "./InlineDocumentMetaStrip.tsx";
import { getMissingRequiredSchemaFields } from "./inspector/helpers.ts";
import type { SplitMode } from "./types.ts";

export interface DocumentHeaderBarProps {
  readonly part?: "all" | "bar" | "hero" | undefined;
  readonly doc: DocumentRecord | null;
  readonly spaceObj: Space | null;
  readonly spaceName: string;
  readonly activeSpaces: readonly Space[];
  readonly spaceSchemaFields: readonly PropertyFieldDefinition[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly editorSessionKey?: string | undefined;
  readonly isDraftUnmaterialized?: boolean | undefined;
  readonly isReadOnly: boolean;
  readonly embeddedInList: boolean;
  readonly listPaneHidden: boolean;
  readonly hideHeaderActions: boolean;
  readonly editing: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly showAgentDiff: boolean;
  readonly isDirty: boolean;
  readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
  readonly hasConflict: boolean;
  readonly savePending: boolean;
  readonly isLgUp: boolean;
  readonly splitMode: SplitMode;
  readonly syncBacklinks: boolean;
  readonly shareViewerContext: boolean;
  readonly tocCount: number;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly typographyOpen: boolean;
  readonly titleRef: React.RefObject<InlineDocumentTitleHandle | null>;
  readonly onNavigateLibrary: () => void;
  readonly onBackToList?: (() => void) | undefined;
  readonly onNavigateSpace: (spaceId: SpaceId) => void;
  readonly onToggleListPane?: (() => void) | undefined;
  readonly onToggleAgentDiff: () => void;
  readonly onOpenMobileToc: () => void;
  readonly onSetEditorMode: (next: "rich" | "source") => void;
  readonly onToggleFormatBar: () => void;
  readonly onImmediateSave: () => void;
  readonly onLockReadMode: () => void;
  readonly onEnterEditMode: () => void;
  readonly onTogglePin: () => void;
  readonly onOpenDispatch: () => void;
  readonly onTypographyOpenChange: (open: boolean) => void;
  readonly onChangeTypography: (next: ReaderTypographyPrefs) => void;
  readonly onToggleFind: () => void;
  readonly onOpenPresentation: () => void;
  readonly onToggleShareViewerContext: () => void;
  readonly onToggleSyncBacklinks: () => void;
  readonly onToggleSplitPane: () => void;
  readonly onOpenShare: () => void;
  readonly onMoveSpace: (spaceId: SpaceId) => void;
  readonly onUpdateTags: (nextTags: readonly string[]) => void;
  readonly onUpdateProps: (next: Record<string, unknown> | null) => void;
  readonly onNavigateDocument: (docId: DocumentId) => void;
  readonly onExportMd: () => void;
  readonly onExportHtml: () => void;
  readonly onExportDocx: () => void;
  readonly onPrintPdf: () => void;
  readonly onTrash: () => void;
  readonly onDraftTitleChange?: ((nextTitle: string) => void) | undefined;
  readonly onCommitTitle: (
    nextTitle: string,
    targetDocumentId?: string,
    options?: InlineDocumentTitleCommitOptions,
  ) => void;
  readonly onFocusEditorStart?: (() => void) | undefined;
  readonly onOpenInspectorProperties: () => void;
}

function DocumentHeaderTitle({
  doc,
  spaceObj,
  spaceName,
  embeddedInList,
  listPaneHidden,
  editing,
  autosaveStatus,
  onToggleListPane,
  onBackToList,
  onNavigateLibrary,
  onNavigateSpace,
}: Pick<
  DocumentHeaderBarProps,
  | "spaceObj"
  | "spaceName"
  | "embeddedInList"
  | "listPaneHidden"
  | "editing"
  | "autosaveStatus"
  | "onToggleListPane"
  | "onBackToList"
  | "onNavigateLibrary"
  | "onNavigateSpace"
> & { readonly doc: DocumentRecord }): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
      {embeddedInList && onBackToList && (
        <Button
          aria-label={t("library.backToList")}
          className="shrink-0 md:hidden"
          onClick={onBackToList}
          size="icon-xs"
          title={t("library.backToList")}
          variant="ghost"
        >
          <ArrowLeftIcon />
        </Button>
      )}
      {embeddedInList && onToggleListPane && (
        <Button
          aria-label={listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          className="hidden shrink-0 text-muted-foreground hover:text-foreground md:inline-flex"
          data-testid="toggle-list-pane-btn"
          onClick={onToggleListPane}
          size="icon-sm"
          title={listPaneHidden ? t("library.expandListPane") : t("library.collapseListPane")}
          variant="ghost"
        >
          {listPaneHidden ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
        </Button>
      )}
      {!embeddedInList && (
        <Button
          aria-label={t("nav.library")}
          className="shrink-0 md:hidden"
          onClick={onNavigateLibrary}
          size="icon-xs"
          title={t("nav.library")}
          variant="ghost"
        >
          <ArrowLeftIcon />
        </Button>
      )}
      <button
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          embeddedInList && !onToggleListPane && "-ml-1.5",
        )}
        onClick={() => onNavigateSpace(doc.spaceId)}
        type="button"
      >
        {spaceObj ? <SpaceIcon color={spaceObj.color} icon={spaceObj.icon} size="xs" /> : null}
        <span className="max-w-28 truncate">{spaceName}</span>
      </button>
      <span aria-hidden="true" className="hidden text-muted-foreground/50 md:inline">/</span>
      <span className="hidden min-w-0 truncate font-medium text-foreground md:inline">
        {resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
      </span>
      {editing && autosaveStatus !== "idle" && (
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" data-testid="document-autosave-status">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              autosaveStatus === "saving" ? "animate-pulse bg-info" : autosaveStatus === "saved" ? "bg-success" : "bg-warning",
            )}
          />
          <span className="hidden sm:inline">
            {autosaveStatus === "saving" ? t("editor.autosaveSaving") : autosaveStatus === "saved" ? t("editor.autosaveSaved") : t("editor.autosaveUnsaved")}
          </span>
        </span>
      )}
    </div>
  );
}

function DocumentHeaderActionRow(
  props: Omit<DocumentHeaderBarProps, "part" | "doc"> & {
    readonly doc: DocumentRecord;
    readonly anchorRef: React.RefObject<HTMLDivElement | null>;
  },
): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { doc, isReadOnly, editing, editorMode, showFormatBar, showAgentDiff, isDirty, hasConflict, savePending, tocCount } = props;

  const menuProps: DocumentHeaderMenuProps = {
    doc,
    isReadOnly,
    editing,
    editorMode,
    isLgUp: props.isLgUp,
    splitMode: props.splitMode,
    syncBacklinks: props.syncBacklinks,
    shareViewerContext: props.shareViewerContext,
    activeSpaces: props.activeSpaces,
    onOpenTypography: () => props.onTypographyOpenChange(true),
    onToggleFind: props.onToggleFind,
    onToggleAgentDiff: props.onToggleAgentDiff,
    onOpenPresentation: props.onOpenPresentation,
    onToggleShareViewerContext: props.onToggleShareViewerContext,
    onToggleEditorMode: () => props.onSetEditorMode(editorMode === "rich" ? "source" : "rich"),
    onToggleSyncBacklinks: props.onToggleSyncBacklinks,
    onToggleSplitPane: props.onToggleSplitPane,
    onOpenShare: props.onOpenShare,
    onTogglePin: props.onTogglePin,
    onMoveSpace: props.onMoveSpace,
    onExportMd: props.onExportMd,
    onExportHtml: props.onExportHtml,
    onExportDocx: props.onExportDocx,
    onPrintPdf: props.onPrintPdf,
    onTrash: props.onTrash,
  };

  return (
    <div
      className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
      data-testid="document-header-actions"
      ref={props.anchorRef}
    >
      {doc.version > 1 && (doc.unreadAgentUpdate || showAgentDiff) && (
        <Button aria-label={t("reader.viewDiff")} aria-pressed={showAgentDiff} className="text-muted-foreground hover:text-foreground" onClick={props.onToggleAgentDiff} size="icon-sm" title={t("reader.viewDiff")} type="button" variant={showAgentDiff ? "secondary" : "ghost"}>
          <GitDiffIcon />
        </Button>
      )}
      {doc.kind !== "outline" && tocCount > 0 && (
        <Button aria-label={t("document.tocAria")} className="text-muted-foreground hover:text-foreground lg:hidden" onClick={props.onOpenMobileToc} size="icon-sm" title={t("document.tocAria")} type="button" variant="ghost">
          <ListIcon />
        </Button>
      )}
      {doc.kind !== "outline" && !isReadOnly && editing && (editorMode === "source" ? (
        <Button aria-label={t("editor.richModeToggle")} className="text-foreground" onClick={() => props.onSetEditorMode("rich")} size="icon-sm" title={t("editor.richModeToggle")} type="button" variant="secondary">
          <Code2Icon />
        </Button>
      ) : (
        <Button aria-label={t("editor.toggleFormatToolbar")} aria-pressed={showFormatBar} className="text-muted-foreground hover:text-foreground" onClick={props.onToggleFormatBar} onMouseDown={(e) => e.preventDefault()} size="icon-sm" title={t("editor.toggleFormatToolbar")} type="button" variant={showFormatBar ? "secondary" : "ghost"}>
          <span className="font-serif text-xs font-semibold leading-none">{t("editor.formatToolbarBadge")}</span>
        </Button>
      ))}
      {doc.kind !== "outline" && !isReadOnly && editing && isDirty && !props.isDraftUnmaterialized && (
        <Button aria-label={t("common.save")} className="text-foreground" disabled={hasConflict} loading={savePending} onClick={props.onImmediateSave} size="icon-sm" title={t("common.save")} type="button" variant="secondary">
          <DisketteIcon />
        </Button>
      )}
      {doc.kind !== "outline" && !isReadOnly && editing && !props.isDraftUnmaterialized && (
        <Button aria-label={t("editor.readingLockMode")} className="text-muted-foreground hover:text-foreground" onClick={props.onLockReadMode} size="icon-sm" title={t("editor.readingLockMode")} type="button" variant="ghost">
          <Book2Icon />
        </Button>
      )}
      {doc.kind !== "outline" && !isReadOnly && !editing && (
        <Button aria-label={doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")} className="text-foreground" onClick={props.onEnterEditMode} size="icon-sm" title={doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")} type="button" variant="secondary">
          <Pen2Icon />
        </Button>
      )}
      {!isReadOnly && !props.isDraftUnmaterialized && (
        <>
          <Button aria-label={doc.pinned ? t("document.unpin") : t("document.pin")} aria-pressed={doc.pinned} className={cn("text-muted-foreground hover:text-foreground", doc.pinned && "text-foreground")} onClick={props.onTogglePin} size="icon-sm" title={doc.pinned ? t("document.unpin") : t("document.pin")} type="button" variant={doc.pinned ? "secondary" : "ghost"}>
            <PinIcon />
          </Button>
          <Button aria-label={t("document.dispatchAde")} className="text-muted-foreground hover:text-foreground" onClick={props.onOpenDispatch} size="icon-sm" title={t("document.dispatchAde")} type="button" variant="ghost">
            <PlaneIcon />
          </Button>
        </>
      )}
      {!props.isDraftUnmaterialized && <DocumentHeaderMenu {...menuProps} />}
    </div>
  );
}

export function DocumentHeaderBar(props: DocumentHeaderBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const actionsAnchorRef = useRef<HTMLDivElement | null>(null);
  const { doc, part = "all" } = props;
  if (!doc) return null;

  const missingRequiredFields = getMissingRequiredSchemaFields(doc, props.spaceSchemaFields);
  const headerTitle = <DocumentHeaderTitle {...props} doc={doc} />;
  const headerActions = !props.hideHeaderActions ? (
    <DocumentHeaderActionRow {...props} anchorRef={actionsAnchorRef} doc={doc} />
  ) : null;

  const barAndDialogSection = (
    <>
      {props.embeddedInList ? (
        <div
          className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-3 lg:px-4"
          data-testid="document-header"
        >
          {headerTitle}
          {headerActions}
        </div>
      ) : (
        <ViewHeaderBar actions={headerActions} testId="document-header" title={headerTitle} />
      )}
      <Popover onOpenChange={props.onTypographyOpenChange} open={props.typographyOpen}>
        <PopoverPopup
          align="end"
          anchor={actionsAnchorRef}
          className="w-[min(22rem,calc(100vw-1.5rem))] p-4"
          collisionPadding={12}
          side="bottom"
          sideOffset={8}
        >
          <TypographySettingsPanel onChange={props.onChangeTypography} value={props.typographyPrefs} />
        </PopoverPopup>
      </Popover>
    </>
  );
  if (part === "bar") return barAndDialogSection;

  const heroSection = (
    <header className="flex flex-col gap-2 border-b border-[var(--inkade-divider)] pb-3" data-testid="document-hero">
      <InlineDocumentTitle
        allowEmpty={!doc.dailyDate}
        documentId={doc.id}
        onCommitTitle={props.onCommitTitle}
        onDraftChange={props.onDraftTitleChange}
        onEnterToBody={
          !props.isReadOnly && (props.editing || doc.kind === "outline")
            ? props.onFocusEditorStart
            : undefined
        }
        readOnly={props.isReadOnly}
        ref={props.titleRef}
        sessionKey={props.editorSessionKey}
        title={doc.title}
      />
      <InlineDocumentMetaStrip
        activeSpaces={props.activeSpaces}
        doc={doc}
        isReadOnly={props.isReadOnly}
        onChangeSpace={props.onMoveSpace}
        onOpenDocument={props.onNavigateDocument}
        onUpdateProps={props.onUpdateProps}
        onUpdateTags={props.onUpdateTags}
        spaceSchemaFields={props.spaceSchemaFields}
        workspaceDocs={props.workspaceDocs}
      />
      {missingRequiredFields.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/25 bg-warning/8 px-3 py-1.5 text-xs text-warning-text" data-testid="hero-required-props-banner">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <DangerTriangleIcon className="size-3.5 shrink-0" />
            <span className="truncate">{t("inspector.requiredMissingBanner", { count: missingRequiredFields.length })}</span>
            <span className="hidden truncate opacity-80 sm:inline">{missingRequiredFields.map((f) => f.label).join(", ")}</span>
          </span>
          <button className="shrink-0 cursor-pointer font-medium underline underline-offset-2 transition-colors hover:text-foreground" onClick={props.onOpenInspectorProperties} type="button">
            {t("inspector.fillInProperties")}
          </button>
        </div>
      )}
    </header>
  );
  if (part === "hero") return heroSection;

  return (
    <>
      {barAndDialogSection}
      {heroSection}
    </>
  );
}
