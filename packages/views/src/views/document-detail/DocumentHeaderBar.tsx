import {
  Button,
  cn,
  Dialog,
  DialogPopup,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  SpaceIcon,
  TypographySettingsPanel,
} from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { CodeFileIcon } from "@solar-icons/react/linear/code-file";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { DisketteIcon } from "@solar-icons/react/linear/diskette";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { EyeIcon } from "@solar-icons/react/linear/eye";
import { EyeOffIcon } from "@solar-icons/react/linear/eye-off";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { GitDiffIcon } from "@solar-icons/react/linear/git-diff";
import { ListIcon } from "@solar-icons/react/linear/list";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { MoveToFolderIcon } from "@solar-icons/react/linear/move-to-folder";
import { PanelLeftCloseIcon } from "@solar-icons/react/linear/panel-left-close";
import { PanelLeftOpenIcon } from "@solar-icons/react/linear/panel-left-open";
import { PanelRightIcon } from "@solar-icons/react/linear/panel-right";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { PinIcon } from "@solar-icons/react/linear/pin";
import { PinOffIcon } from "@solar-icons/react/linear/pin-off";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { PresentationGraphIcon } from "@solar-icons/react/linear/presentation-graph";
import { PrinterIcon } from "@solar-icons/react/linear/printer";
import { ShareIcon } from "@solar-icons/react/linear/share";
import { TextFormatIcon } from "@solar-icons/react/linear/text-format";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { getMissingRequiredSchemaFields } from "../../components/inspector/helpers.ts";
import { InlineDocumentTitle } from "../../components/InlineDocumentTitle.tsx";
import { PageHeaderSlot } from "../../components/PageHeaderSlot.tsx";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export function DocumentHeaderBar({
  state,
  part = "all",
}: {
  readonly state: DocumentDetailState;
  readonly part?: "all" | "bar" | "hero" | undefined;
}): React.ReactElement | null {
  const {
    t,
    navigation,
    hostActions,
    isReadOnly,
    isLgUp,
    doc,
    embeddedInList,
    listPaneHidden,
    onToggleListPane,
    hideHeaderActions,
    editing,
    editorMode,
    showFormatBar,
    setShowFormatBar,
    setFindOpen,
    showAgentDiff,
    setShowAgentDiff,
    isDirty,
    autosaveStatus,
    hasConflict,
    draftMarkdown,
    editorRef,
    titleRef,
    setViewModeOverride,
    typographyPrefs,
    handleTypographyChange,
    typographyOpen,
    setTypographyOpen,
    syncBacklinks,
    setSyncBacklinks,
    hasHostInspector,
    standaloneInspectorOpen,
    openInspectorTarget,
    toggleStandaloneInspector,
    splitMode,
    setSplitMode,
    splitDocId,
    onExternalSplitClear,
    toc,
    setMobileTocOpen,
    setShareOpen,
    setPresentationOpen,
    spaceObj,
    spaceName,
    activeSpaces,
    spaceSchemaFields,
    openDispatch,
    shareViewerContext,
    setShareViewerContext,
    handleImmediateSave,
    handleExportMd,
    handleExportHtml,
    handleExportDocx,
    handlePrintPdf,
    saveMutation,
    updateTitleMutation,
    pinMutation,
    moveSpaceMutation,
    trashMutation,
  } = state;

  if (!doc) return null;

  const missingRequiredFields = getMissingRequiredSchemaFields(doc, spaceSchemaFields);

  const headerTitle = (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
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
          onClick={() => navigation.openLibrary()}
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
        onClick={() => navigation.openSpace(doc.spaceId)}
        type="button"
      >
        {spaceObj ? <SpaceIcon color={spaceObj.color} icon={spaceObj.icon} size="xs" /> : null}
        <span className="max-w-28 truncate">{spaceName}</span>
      </button>
      <span aria-hidden="true" className="hidden text-muted-foreground/50 md:inline">
        /
      </span>
      <span className="hidden min-w-0 truncate font-medium text-foreground md:inline">
        {doc.title || t("document.untitledPlaceholder")}
      </span>
      {editing && autosaveStatus !== "idle" && (
        <span
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
          data-testid="document-autosave-status"
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              autosaveStatus === "saving"
                ? "animate-pulse bg-info"
                : autosaveStatus === "saved"
                  ? "bg-success"
                  : "bg-warning",
            )}
          />
          <span className="hidden sm:inline">
            {autosaveStatus === "saving"
              ? t("editor.autosaveSaving")
              : autosaveStatus === "saved"
                ? t("editor.autosaveSaved")
                : t("editor.autosaveUnsaved")}
          </span>
        </span>
      )}
    </div>
  );

  const headerActions = !hideHeaderActions ? (
    <div
      className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
      data-testid="document-header-actions"
    >
      {doc.version > 1 && (doc.unreadAgentUpdate || showAgentDiff) && (
        <Button
          aria-label={t("reader.viewDiff")}
          aria-pressed={showAgentDiff}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => setShowAgentDiff((prev) => !prev)}
          size="icon-sm"
          title={t("reader.viewDiff")}
          type="button"
          variant={showAgentDiff ? "secondary" : "ghost"}
        >
          <GitDiffIcon />
        </Button>
      )}

      {doc.kind !== "outline" && toc.length > 0 && (
        <Button
          aria-label={t("document.tocAria")}
          className="text-muted-foreground hover:text-foreground lg:hidden"
          onClick={() => setMobileTocOpen(true)}
          size="icon-sm"
          title={t("document.tocAria")}
          type="button"
          variant="ghost"
        >
          <ListIcon />
        </Button>
      )}

      {doc.kind !== "outline" &&
        !isReadOnly &&
        editing &&
        (editorMode === "source" ? (
          <Button
            aria-label={t("editor.richModeToggle")}
            className="text-foreground"
            onClick={() => editorRef.current?.setMode("rich")}
            size="icon-sm"
            title={t("editor.richModeToggle")}
            type="button"
            variant="secondary"
          >
            <Code2Icon />
          </Button>
        ) : (
          <Button
            aria-label={t("editor.toggleFormatToolbar")}
            aria-pressed={showFormatBar}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setShowFormatBar((prev) => !prev)}
            onMouseDown={(e) => e.preventDefault()}
            size="icon-sm"
            title={t("editor.toggleFormatToolbar")}
            type="button"
            variant={showFormatBar ? "secondary" : "ghost"}
          >
            <span className="font-serif text-xs font-semibold leading-none">
              {t("editor.formatToolbarBadge")}
            </span>
          </Button>
        ))}

      {doc.kind !== "outline" && !isReadOnly && editing && isDirty && (
        <Button
          aria-label={t("common.save")}
          className="text-foreground"
          disabled={hasConflict}
          loading={saveMutation.isPending}
          onClick={() =>
            handleImmediateSave(
              editorRef.current?.flushMarkdown() ?? draftMarkdown,
              doc.version,
            )
          }
          size="icon-sm"
          title={t("common.save")}
          type="button"
          variant="secondary"
        >
          <DisketteIcon />
        </Button>
      )}

      {doc.kind !== "outline" && !isReadOnly && editing && (
        <Button
          aria-label={t("editor.readingLockMode")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => {
            if (isDirty) {
              handleImmediateSave(
                editorRef.current?.flushMarkdown() ?? draftMarkdown,
                doc.version,
              );
            }
            setViewModeOverride("read");
          }}
          size="icon-sm"
          title={t("editor.readingLockMode")}
          type="button"
          variant="ghost"
        >
          <Book2Icon />
        </Button>
      )}

      {doc.kind !== "outline" && !isReadOnly && !editing && (
        <Button
          aria-label={
            doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")
          }
          className="text-foreground"
          onClick={() => setViewModeOverride("edit")}
          size="icon-sm"
          title={
            doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")
          }
          type="button"
          variant="secondary"
        >
          <Pen2Icon />
        </Button>
      )}

      {!isReadOnly && (
        <Button
          aria-label={doc.pinned ? t("document.unpin") : t("document.pin")}
          aria-pressed={doc.pinned}
          className={cn(
            "text-muted-foreground hover:text-foreground",
            doc.pinned && "text-foreground",
          )}
          onClick={() => pinMutation.mutate(!doc.pinned)}
          size="icon-sm"
          title={doc.pinned ? t("document.unpin") : t("document.pin")}
          type="button"
          variant={doc.pinned ? "secondary" : "ghost"}
        >
          <PinIcon />
        </Button>
      )}

      {!isReadOnly && (
        <Button
          aria-label={t("document.dispatchAde")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() =>
            openDispatch({
              documentId: doc.id,
              documentTitle: doc.title,
              excerpt: doc.excerpt || doc.contentText.slice(0, 240),
            })
          }
          size="icon-sm"
          title={t("document.dispatchAde")}
          type="button"
          variant="ghost"
        >
          <PlaneIcon />
        </Button>
      )}

      {!hasHostInspector && (
        <Button
          aria-label={t("nav.toggleInspector")}
          aria-pressed={standaloneInspectorOpen}
          className="text-muted-foreground hover:text-foreground"
          onClick={toggleStandaloneInspector}
          size="icon-sm"
          title={t("nav.toggleInspector")}
          type="button"
          variant={standaloneInspectorOpen ? "secondary" : "ghost"}
        >
          <PanelRightIcon />
        </Button>
      )}

      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("document.moreActionsAria")}
              className="text-muted-foreground hover:text-foreground"
              size="icon-sm"
              title={t("document.moreActionsAria")}
              variant="ghost"
            />
          }
        >
          <MenuDotsIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => setTypographyOpen(true)}>
            <TextFormatIcon />
            <span>{t("document.readingTypographyMenu")}</span>
          </MenuItem>

          <MenuItem onClick={() => setFindOpen((prev) => !prev)}>
            <MagnifierIcon />
            <span>{t("editor.findActionAria")}</span>
          </MenuItem>

          {doc.version > 1 && (
            <MenuItem onClick={() => setShowAgentDiff((prev) => !prev)}>
              <GitDiffIcon />
              <span>{t("reader.viewDiff")}</span>
            </MenuItem>
          )}

          {doc.kind !== "outline" && (
            <MenuItem
              data-testid="document-presentation-btn"
              onClick={() => setPresentationOpen(true)}
            >
              <PresentationGraphIcon />
              <span>{t("document.presentAction")}</span>
            </MenuItem>
          )}

          {!isReadOnly && (
            <MenuItem
              data-testid="toggle-share-viewer-context"
              onClick={() => setShareViewerContext((prev) => !prev)}
            >
              {shareViewerContext ? <EyeIcon /> : <EyeOffIcon />}
              <span>
                {shareViewerContext
                  ? t("document.shareViewerContextActive")
                  : t("document.shareViewerContext")}
              </span>
            </MenuItem>
          )}

          {doc.kind !== "outline" && !isReadOnly && editing && (
            <>
              <MenuSeparator />
              <MenuItem
                onClick={() =>
                  editorRef.current?.setMode(editorMode === "rich" ? "source" : "rich")
                }
              >
                <Code2Icon />
                <span>
                  {editorMode === "rich"
                    ? t("editor.sourceModeToggle")
                    : t("editor.richModeToggle")}
                </span>
              </MenuItem>
              <MenuItem onClick={() => setSyncBacklinks((prev) => !prev)}>
                <CheckIcon
                  className={cn(
                    "size-3.5 transition-opacity",
                    syncBacklinks ? "opacity-100" : "opacity-0",
                  )}
                />
                <span>{t("document.syncBacklinksAuto")}</span>
              </MenuItem>
            </>
          )}

          <MenuSeparator />

          {isLgUp && (
            <MenuItem
              onClick={() => {
                if (splitMode === "closed") {
                  setSplitMode(splitDocId ? "doc" : "daily");
                  hostActions.setInspectorOpen?.(false);
                } else {
                  setSplitMode("closed");
                  onExternalSplitClear?.();
                }
              }}
            >
              <Columns2Icon />
              <span>
                {splitMode !== "closed"
                  ? t("document.splitPaneClose")
                  : t("document.splitPaneOpen")}
              </span>
            </MenuItem>
          )}

          <MenuItem onClick={() => setShareOpen(true)}>
            <ShareIcon />
            <span>{t("document.shareAction")}</span>
          </MenuItem>

          <MenuItem onClick={() => pinMutation.mutate(!doc.pinned)}>
            {doc.pinned ? <PinOffIcon /> : <PinIcon />}
            <span>{doc.pinned ? t("document.unpin") : t("document.pin")}</span>
          </MenuItem>

          <MenuSub>
            <MenuSubTrigger>
              <MoveToFolderIcon />
              <span>{t("document.move")}</span>
            </MenuSubTrigger>
            <MenuSubPopup>
              {activeSpaces.map((s) => (
                <MenuItem
                  disabled={s.id === doc.spaceId}
                  key={s.id}
                  onClick={() => moveSpaceMutation.mutate(s.id)}
                >
                  <SpaceIcon color={s.color} icon={s.icon} size="xs" tone="mono" />
                  <span>{s.name}</span>
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>

          <MenuItem onClick={() => void handleExportMd()}>
            <DownloadIcon />
            <span>{t("document.exportMarkdownLabel")}</span>
          </MenuItem>

          <MenuItem onClick={() => void handleExportHtml()}>
            <CodeFileIcon />
            <span>{t("editor.exportHtmlAction")}</span>
          </MenuItem>

          <MenuItem
            data-testid="document-export-docx-item"
            onClick={() => void handleExportDocx()}
          >
            <FileTextIcon />
            <span>{t("document.exportDocxLabel")}</span>
          </MenuItem>

          <MenuItem onClick={handlePrintPdf}>
            <PrinterIcon />
            <span>{t("editor.exportPdfAction")}</span>
          </MenuItem>

          <MenuSeparator />

          <MenuItem onClick={() => trashMutation.mutate()} variant="destructive">
            <TrashBinMinimalisticIcon />
            <span>{t("document.trashAria")}</span>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  ) : null;

  const barAndDialogSection = (
    <>
      {embeddedInList ? (
        <div
          className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 lg:px-4"
          data-testid="document-header"
        >
          {headerTitle}
          {headerActions}
        </div>
      ) : (
        <PageHeaderSlot actions={headerActions} testId="document-header" title={headerTitle} />
      )}

      <Dialog onOpenChange={setTypographyOpen} open={typographyOpen}>
        <DialogPopup
          backdropClassName="bg-transparent dark:bg-transparent backdrop-blur-none"
          className="row-start-1 max-w-sm p-4"
          showCloseButton
          viewportClassName="grid-rows-1 items-start justify-items-end p-4 pt-12"
        >
          <TypographySettingsPanel onChange={handleTypographyChange} value={typographyPrefs} />
        </DialogPopup>
      </Dialog>
    </>
  );

  if (part === "bar") {
    return barAndDialogSection;
  }

  const heroSection = (
      <header
        className="flex flex-col gap-2.5 border-b border-border/50 pb-3"
        data-testid="document-hero"
      >
        <InlineDocumentTitle
          documentId={doc.id}
          onCommitTitle={(nextTitle) =>
            updateTitleMutation.mutate({ title: nextTitle, syncBacklinks })
          }
          onEnterToBody={
            doc.kind !== "outline" && editing
              ? () => editorRef.current?.focusStart()
              : undefined
          }
          ref={titleRef}
          title={doc.title}
        />

        {missingRequiredFields.length > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
            data-testid="hero-required-props-banner"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <DangerTriangleIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {t("inspector.requiredMissingBanner", { count: missingRequiredFields.length })}
              </span>
              <span className="hidden truncate opacity-80 sm:inline">
                {missingRequiredFields.map((field) => field.label).join(", ")}
              </span>
            </span>
            <button
              className="shrink-0 cursor-pointer font-medium underline underline-offset-2 transition-colors hover:text-foreground"
              onClick={() => openInspectorTarget("properties")}
              type="button"
            >
              {t("inspector.fillInProperties")}
            </button>
          </div>
        )}
      </header>
  );

  if (part === "hero") {
    return heroSection;
  }

  return (
    <>
      {barAndDialogSection}
      {heroSection}
    </>
  );
}
