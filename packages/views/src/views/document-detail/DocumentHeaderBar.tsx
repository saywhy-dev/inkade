import {
  Button,
  cn,
  Collapsible,
  CollapsibleTrigger,
  Dialog,
  DialogPopup,
  DocumentKindIcon,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  SpaceIcon,
  TagPill,
  TypographySettingsPanel,
} from "@inkade/ui";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  Columns2Icon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderInputIcon,
  GitCompareIcon,
  ListIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PresentationIcon,
  PrinterIcon,
  SaveIcon,
  SearchIcon,
  SendIcon,
  Share2Icon,
  TagIcon,
  Trash2Icon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import type React from "react";
import { useLayoutEffect, useRef } from "react";
import { InlineDocumentTitle } from "../../components/InlineDocumentTitle.tsx";
import { PageHeaderSlot } from "../../components/PageHeaderSlot.tsx";
import { DocumentPropertiesPanel } from "./DocumentPropertiesPanel.tsx";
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
    splitMode,
    setSplitMode,
    splitDocId,
    onExternalSplitClear,
    toc,
    setMobileTocOpen,
    setShareOpen,
    setPresentationOpen,
    tagInputOpen,
    setTagInputOpen,
    tagInput,
    setTagInput,
    propsOpen,
    setPropsOpen,
    addPropForm,
    editingPropKey,
    editingPropVal,
    setEditingPropKey,
    setEditingPropVal,
    spaceObj,
    spaceName,
    kindLabel,
    activeSpaces,
    customProps,
    availablePresets,
    updatedDisplay,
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
    updateTagsMutation,
    updatePropsMutation,
    pinMutation,
    moveSpaceMutation,
    trashMutation,
  } = state;

  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagCommittedRef = useRef(false);
  const tagComposingRef = useRef(false);

  useLayoutEffect(() => {
    if (!tagInputOpen) return;
    tagCommittedRef.current = false;
    tagInputRef.current?.focus();
  }, [tagInputOpen]);

  if (!doc) return null;

  const commitInlineTag = (): void => {
    const clean = tagInput.trim().replace(/^#+/, "");
    if (clean && !doc.tags.includes(clean)) {
      updateTagsMutation.mutate([...doc.tags, clean]);
    }
    setTagInput("");
    setTagInputOpen(false);
  };

  const headerTitle = (
    <div className="flex min-w-0 items-center gap-1.5 text-xs">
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
          embeddedInList && "-ml-1.5",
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
      className="flex shrink-0 items-center gap-1"
      data-testid="document-header-actions"
    >
      {doc.version > 1 && (doc.unreadAgentUpdate || showAgentDiff) && (
        <Button
          aria-pressed={showAgentDiff}
          onClick={() => setShowAgentDiff((prev) => !prev)}
          size="xs"
          type="button"
          variant={showAgentDiff ? "secondary" : "ghost"}
        >
          <GitCompareIcon />
          <span className="hidden sm:inline">{t("reader.viewDiff")}</span>
        </Button>
      )}

      {doc.kind !== "outline" && toc.length > 0 && (
        <Button
          aria-label={t("document.tocAria")}
          className="lg:hidden"
          onClick={() => setMobileTocOpen(true)}
          size="xs"
          title={t("document.tocAria")}
          type="button"
          variant="ghost"
        >
          <ListIcon />
          <span className="hidden sm:inline">{t("document.tocLabel")}</span>
        </Button>
      )}

      <div className="flex shrink-0 items-center gap-1">
        {doc.kind !== "outline" &&
          !isReadOnly &&
          editing &&
          (editorMode === "source" ? (
            <Button
              aria-label={t("editor.richModeToggle")}
              onClick={() => editorRef.current?.setMode("rich")}
              size="xs"
              title={t("editor.richModeToggle")}
              type="button"
              variant="secondary"
            >
              <Code2Icon />
              <span className="hidden sm:inline">{t("editor.richModeToggle")}</span>
            </Button>
          ) : (
            <Button
              aria-label={t("editor.toggleFormatToolbar")}
              aria-pressed={showFormatBar}
              onClick={() => setShowFormatBar((prev) => !prev)}
              onMouseDown={(e) => e.preventDefault()}
              size="xs"
              title={t("editor.toggleFormatToolbar")}
              type="button"
              variant={showFormatBar ? "secondary" : "ghost"}
            >
              <span className="font-serif text-xs font-semibold">
                {t("editor.formatToolbarBadge")}
              </span>
            </Button>
          ))}

        {doc.kind !== "outline" && !isReadOnly && editing && isDirty && (
          <Button
            disabled={hasConflict}
            loading={saveMutation.isPending}
            onClick={() =>
              handleImmediateSave(
                editorRef.current?.flushMarkdown() ?? draftMarkdown,
                doc.version,
              )
            }
            size="xs"
            type="button"
            variant="default"
          >
            <SaveIcon />
            {t("common.save")}
          </Button>
        )}
      </div>

      {doc.kind !== "outline" && !isReadOnly && editing && (
        <Button
          className="sm:min-w-[5.25rem] sm:justify-center"
          onClick={() => {
            if (isDirty) {
              handleImmediateSave(
                editorRef.current?.flushMarkdown() ?? draftMarkdown,
                doc.version,
              );
            }
            setViewModeOverride("read");
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          <BookOpenIcon />
          <span className="hidden sm:inline">{t("editor.readingLockMode")}</span>
        </Button>
      )}

      {doc.kind !== "outline" && !isReadOnly && !editing && (
        <Button
          aria-label={
            doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")
          }
          className="sm:min-w-[5.25rem] sm:justify-center"
          onClick={() => setViewModeOverride("edit")}
          size="xs"
          title={
            doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")
          }
          type="button"
          variant="outline"
        >
          <PencilIcon />
          <span className="hidden sm:inline">
            {doc.kind === "clip" ? t("editor.clipUnlockEdit") : t("editor.resumeDirectEdit")}
          </span>
        </Button>
      )}

      {!isReadOnly && (
        <Button
          aria-label={t("document.dispatchAde")}
          onClick={() =>
            openDispatch({
              documentId: doc.id,
              documentTitle: doc.title,
              excerpt: doc.excerpt || doc.contentText.slice(0, 240),
            })
          }
          size="xs"
          title={t("document.dispatchAde")}
          type="button"
          variant="ghost"
        >
          <SendIcon />
          <span className="hidden lg:inline">{t("document.dispatchAde")}</span>
        </Button>
      )}

      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={t("document.moreActionsAria")}
              size="icon-xs"
              title={t("document.moreActionsAria")}
              variant="ghost"
            />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => setTypographyOpen(true)}>
            <TypeIcon />
            <span>{t("document.readingTypographyMenu")}</span>
          </MenuItem>

          <MenuItem onClick={() => setFindOpen((prev) => !prev)}>
            <SearchIcon />
            <span>{t("editor.findActionAria")}</span>
          </MenuItem>

          {doc.version > 1 && (
            <MenuItem onClick={() => setShowAgentDiff((prev) => !prev)}>
              <GitCompareIcon />
              <span>{t("reader.viewDiff")}</span>
            </MenuItem>
          )}

          {doc.kind !== "outline" && (
            <MenuItem
              data-testid="document-presentation-btn"
              onClick={() => setPresentationOpen(true)}
            >
              <PresentationIcon />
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
            <Share2Icon />
            <span>{t("document.shareAction")}</span>
          </MenuItem>

          <MenuItem onClick={() => pinMutation.mutate(!doc.pinned)}>
            {doc.pinned ? <PinOffIcon /> : <PinIcon />}
            <span>{doc.pinned ? t("document.unpin") : t("document.pin")}</span>
          </MenuItem>

          <MenuSub>
            <MenuSubTrigger>
              <FolderInputIcon />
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
            <FileCode2Icon />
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
            <Trash2Icon />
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
          className="flex h-10 shrink-0 items-center border-b border-border/50 px-4 lg:px-8"
          data-testid="document-header"
        >
          <div
            className={cn(
              "mx-auto flex w-full min-w-0 items-center justify-between gap-2",
              typographyPrefs.measure === "full"
                ? "max-w-none"
                : typographyPrefs.measure === "88ch"
                  ? "max-w-[920px]"
                  : typographyPrefs.measure === "65ch"
                    ? "max-w-[680px]"
                    : "max-w-[760px]",
            )}
          >
            {headerTitle}
            {headerActions}
          </div>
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
      <header className="group/doc-hero flex flex-col gap-2 pb-1">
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

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <button
            className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => navigation.openSpace(doc.spaceId)}
            type="button"
          >
            {spaceObj ? <SpaceIcon color={spaceObj.color} icon={spaceObj.icon} size="xs" /> : null}
            <span>{spaceName}</span>
          </button>
          <span className="inline-flex items-center gap-1">
            <DocumentKindIcon kind={doc.kind} size="xs" />
            <span>{kindLabel}</span>
          </span>
          <span className="tabular-nums">
            {t("document.updatedAtLabel", { time: updatedDisplay })}
          </span>
          {doc.pinned && (
            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <PinIcon className="size-3" />
              <span>{t("common.pinned")}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {doc.tags.map((tag) => (
            <span
              className="group/tag inline-flex items-center rounded-sm bg-muted/65 pr-0.5"
              key={tag}
            >
              <TagPill className="bg-transparent" size="sm" tag={tag} />
              {!isReadOnly && (
                <button
                  aria-label={t("document.removeTagAria", { tag })}
                  className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-65 transition-opacity hover:text-foreground hover:opacity-100"
                  onClick={() =>
                    updateTagsMutation.mutate(doc.tags.filter((item) => item !== tag))
                  }
                  type="button"
                >
                  <XIcon className="size-2.5" />
                </button>
              )}
            </span>
          ))}

          {!isReadOnly &&
            (tagInputOpen ? (
              <Input
                autoFocus
                className="w-28"
                onBlur={() => {
                  if (tagCommittedRef.current || tagComposingRef.current) return;
                  tagCommittedRef.current = true;
                  commitInlineTag();
                }}
                onChange={(e) => setTagInput(e.target.value)}
                onCompositionEnd={() => {
                  tagComposingRef.current = false;
                }}
                onCompositionStart={() => {
                  tagComposingRef.current = true;
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (tagComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    tagCommittedRef.current = true;
                    commitInlineTag();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    tagCommittedRef.current = true;
                    setTagInput("");
                    setTagInputOpen(false);
                  }
                }}
                placeholder={t("document.addTagPlaceholder")}
                ref={tagInputRef}
                size="xs"
                value={tagInput}
              />
            ) : (
              <Button
                className={cn(
                  doc.tags.length === 0 &&
                    "transition-opacity duration-[var(--duration-quick)] sm:opacity-0 sm:group-hover/doc-hero:opacity-100 sm:focus-within:opacity-100",
                )}
                onClick={() => setTagInputOpen(true)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <TagIcon className="size-3" />
                {t("document.addTagBtn")}
              </Button>
            ))}

          <Collapsible
            className={cn(
              "sm:ml-auto transition-opacity duration-[var(--duration-quick)]",
              customProps.length === 0 &&
                !propsOpen &&
                "sm:opacity-0 sm:group-hover/doc-hero:opacity-100 sm:focus-within:opacity-100",
            )}
            onOpenChange={setPropsOpen}
            open={propsOpen}
          >
            <CollapsibleTrigger
              render={
                <Button size="xs" type="button" variant="ghost">
                  <span>{t("document.propertiesTitle")}</span>
                  {customProps.length > 0 && (
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {customProps.length}
                    </span>
                  )}
                  <ChevronDownIcon
                    className={`size-3 transition-transform ${propsOpen ? "rotate-180" : ""}`}
                  />
                </Button>
              }
            />
          </Collapsible>
        </div>

        <DocumentPropertiesPanel
          addPropForm={addPropForm}
          availablePresets={availablePresets}
          customProps={customProps}
          doc={doc}
          editingPropKey={editingPropKey}
          editingPropVal={editingPropVal}
          onOpenDocument={(targetId) => navigation.openDocument(targetId)}
          onSetEditingProp={(key, val) => {
            setEditingPropKey(key);
            if (val !== undefined) setEditingPropVal(val);
          }}
          onSetEditingPropVal={setEditingPropVal}
          onUpdateProps={(next) => updatePropsMutation.mutate(next)}
          open={propsOpen}
          schemaFields={state.spaceSchemaFields}
          workspaceDocs={state.workspaceDocs}
        />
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
