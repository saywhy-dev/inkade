"use client";

import { READER_PAPER_MODES } from "@inkade/core/pure";
import { cn, Textarea } from "@inkade/ui";
import { EditorContent } from "@tiptap/react";
import type React from "react";
import { forwardRef } from "react";
import { DocumentFindBar } from "../core/DocumentFindBar.tsx";
import { EditorSurfaceContext } from "../core/editor-surface-context.tsx";
import { ArticleEditorDialogs, ArticleEditorTopChrome } from "./article-editor/ArticleEditorChrome.tsx";
import { ArticleEditorOverlays } from "./article-editor/ArticleEditorOverlays.tsx";
import { ArticleFormattingToolbar } from "./article-editor/ArticleFormattingToolbar.tsx";
import {
  useArticleEditorController,
  type ExtendedArticleEditorProps,
} from "./article-editor/useArticleEditorController.ts";
import type { ArticleEditorHandle } from "./types.ts";

export type { ExtendedArticleEditorProps };

export const ArticleEditor = forwardRef<ArticleEditorHandle, ExtendedArticleEditorProps>(
  function ArticleEditor(props, ref): React.ReactElement {
    const ctrl = useArticleEditorController(props, ref);
    const {
      document: doc,
      bindings = [],
      bridgeSessions = [],
      templates = [],
      hasVersionConflict = false,
      conflictServerVersion,
      suppressConflictBanner = false,
      saving = false,
      autosaveStatus = "idle",
      onSave,
      onResolveConflict,
      onUploadFile,
      onOpenWikilink,
      onOpenDocument,
      onAskAgent,
      onCreateComment,
      onPromoteChecklistToTask,
      onExtractBlockToDocument,
      onDispatchAde,
      onHighlightSelection,
      onAiRewrite,
      onAiRewriteStream,
      onAiLookupStream,
      onOpenAiSettings,
      personalPrompts,
      workspaceId,
      showAiShortcuts = true,
      onExitEdit,
      hideTopChrome = false,
      borderless = false,
      readerFont = "sans",
      fontSize = "base",
      readerMeasure = "72ch",
      paperMode = "default",
      suppressInnerSepiaBox = false,
      readOnly = false,
      className,
    } = props;

    return (
      <div
        className={cn(
          "flex min-w-0 max-w-full flex-col overflow-visible",
          borderless
            ? "bg-transparent text-foreground"
            : "rounded-lg border bg-card text-card-foreground",
          paperMode === READER_PAPER_MODES.byKey.Sepia &&
            !suppressInnerSepiaBox &&
            "inkade-paper-sepia rounded-lg border px-6 py-5 sm:px-8",
          className,
        )}
      >
        <ArticleEditorTopChrome
          autosaveStatus={autosaveStatus}
          borderless={borderless}
          conflictServerVersion={conflictServerVersion}
          docVersion={doc.version}
          editor={ctrl.editor}
          hasSaveHandler={Boolean(onSave)}
          hasVersionConflict={hasVersionConflict}
          hideTopChrome={hideTopChrome}
          mode={ctrl.mode}
          onExitEdit={onExitEdit}
          onOpenAiMenu={() => ctrl.editor && ctrl.openAiMenuAtSelection(ctrl.editor)}
          onResolveConflict={onResolveConflict}
          onSaveClick={() => onSave?.(ctrl.sync.flushMarkdown(), doc.version)}
          onSwitchMode={ctrl.handleSwitchMode}
          onToggleToolbar={() => {
            ctrl.setShowToolbar((prev) => !prev);
            ctrl.editor?.chain().focus().run();
          }}
          readOnly={readOnly}
          saving={saving}
          showAiShortcuts={showAiShortcuts}
          showToolbar={ctrl.showToolbar}
          suppressConflictBanner={suppressConflictBanner}
          uploading={ctrl.sync.uploading}
        />

        {ctrl.mode === "rich" && ctrl.editor && ctrl.showToolbar && !readOnly && (
          <ArticleFormattingToolbar
            bindingsCount={bindings.length}
            borderless={borderless}
            editor={ctrl.editor}
            filteredDocs={ctrl.filteredDocs}
            onInsertWikilink={ctrl.handleInsertWikilink}
            onOpenAiMenu={() => ctrl.editor && ctrl.openAiMenuAtSelection(ctrl.editor)}
            onOpenChipPicker={() => ctrl.setChipPopoverOpen(true)}
            onOpenImageDialog={() => ctrl.setImageDialogOpen(true)}
            onOpenTemplatePicker={() => ctrl.setTemplatePickerOpen(true)}
            onWikilinkFilterChange={ctrl.setWikilinkFilter}
            onWikilinkOpenChange={ctrl.setWikilinkOpen}
            showAiShortcuts={showAiShortcuts}
            templatesCount={templates.length}
            wikilinkFilter={ctrl.wikilinkFilter}
            wikilinkOpen={ctrl.wikilinkOpen}
          />
        )}

        <div className={cn("min-w-0 max-w-full", borderless ? "p-0" : "p-4 sm:p-6")}>
          <DocumentFindBar
            canReplace={!readOnly}
            editor={ctrl.mode === "rich" ? ctrl.editor : null}
            onClose={() => ctrl.setFindOpen(false)}
            onTextareaValueChange={ctrl.mode === "source" ? ctrl.sync.handleSourceChange : undefined}
            open={ctrl.effectiveFindOpen}
            textareaRef={ctrl.mode === "source" ? ctrl.sourceTextareaRef : undefined}
            textareaValue={ctrl.mode === "source" ? ctrl.sourceDraft : undefined}
          />

          {ctrl.mode === "rich" ? (
            <div
              className={cn("relative w-full min-w-0 max-w-full", !readOnly && !borderless && "sm:pl-8")}
              {...ctrl.surfaceEvents.surfaceHandlers}
              ref={ctrl.editorSurfaceRef}
            >
              <EditorSurfaceContext.Provider value={ctrl.surfaceEvents.surfaceContextValue}>
                {ctrl.editor && !readOnly && (
                  <ArticleEditorOverlays
                    activeTriggerItems={ctrl.triggers.activeTriggerItems}
                    aiSelectionRange={ctrl.aiSelectionRange}
                    bindings={bindings}
                    bridgeSessions={bridgeSessions}
                    contextMenuState={ctrl.surfaceEvents.contextMenuState}
                    creatingMentionDoc={ctrl.triggers.creatingMentionDoc}
                    docTitle={doc.title}
                    documentId={doc.id}
                    editor={ctrl.editor}
                    editorSurfaceRef={ctrl.editorSurfaceRef}
                    expectedVersion={doc.version}
                    isMarqueeDragging={ctrl.surfaceEvents.isMarqueeDragging}
                    lookupSelectionRange={ctrl.lookupSelectionRange}
                    onAiLookupStream={onAiLookupStream}
                    onAiRewrite={onAiRewrite}
                    onAiRewriteStream={onAiRewriteStream}
                    onAskAgent={onAskAgent}
                    onCloseAiMenu={() => ctrl.setAiSelectionRange(null)}
                    onCloseContextMenu={() => ctrl.surfaceEvents.setContextMenuState(null)}
                    onCloseLookup={() => ctrl.setLookupSelectionRange(null)}
                    onCreateComment={onCreateComment}
                    onDispatchAde={onDispatchAde}
                    onDraggingChange={ctrl.surfaceEvents.handleMarqueeDraggingChange}
                    onExtractBlockToDocument={onExtractBlockToDocument}
                    onHighlightSelection={onHighlightSelection}
                    onHoverTriggerIndex={ctrl.navigation.setTriggerSelectedIdx}
                    onOpenAiMenu={() => ctrl.editor && ctrl.openAiMenuAtSelection(ctrl.editor)}
                    onOpenAiSettings={onOpenAiSettings}
                    onOpenDocument={onOpenDocument}
                    onOpenLookup={() => ctrl.editor && ctrl.openLookupAtSelection(ctrl.editor)}
                    onOpenWikilink={onOpenWikilink}
                    onPromoteChecklistToTask={onPromoteChecklistToTask}
                    onSelectTriggerIndex={ctrl.triggers.handleSelectTriggerItem}
                    personalPrompts={personalPrompts}
                    showAiShortcuts={showAiShortcuts}
                    triggerMatch={ctrl.navigation.triggerMatch}
                    triggerSelectedIdx={ctrl.navigation.triggerSelectedIdx}
                    workspaceId={workspaceId}
                  />
                )}

                <div
                  className={cn(
                    "inkade-prose-host w-full min-w-0 max-w-full",
                    ctrl.measureMaxWidthClass,
                  )}
                  data-font={readerFont}
                  data-large-doc={ctrl.isLargeDoc ? "true" : undefined}
                  data-measure={readerMeasure}
                  data-paper={paperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
                  data-size={fontSize}
                >
                  <EditorContent
                    className={borderless ? "[&>.ProseMirror]:min-h-[12rem]" : undefined}
                    editor={ctrl.editor}
                  />
                </div>
              </EditorSurfaceContext.Provider>
            </div>
          ) : (
            <Textarea
              className={cn("min-h-[460px] w-full font-mono text-sm leading-relaxed", ctrl.measureMaxWidthClass)}
              onChange={(e) => ctrl.sync.handleSourceChange(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && ctrl.latestPropsRef.current.onSave) {
                  e.preventDefault();
                  ctrl.latestPropsRef.current.onSave(ctrl.sourceDraft, ctrl.latestPropsRef.current.docVersion);
                } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
                  e.preventDefault();
                  ctrl.setFindOpen(true);
                }
              }}
              readOnly={readOnly}
              ref={ctrl.sourceTextareaRef}
              value={ctrl.sourceDraft}
            />
          )}
        </div>

        <ArticleEditorDialogs
          bindings={bindings}
          canUploadImage={Boolean(onUploadFile) || typeof FileReader !== "undefined"}
          chipPopoverOpen={ctrl.chipPopoverOpen}
          editor={ctrl.editor}
          imageDialogOpen={ctrl.imageDialogOpen}
          onChipPopoverOpenChange={ctrl.setChipPopoverOpen}
          onImageDialogOpenChange={ctrl.setImageDialogOpen}
          onInsertBindingChip={ctrl.handleInsertBindingChip}
          onTemplatePickerOpenChange={ctrl.setTemplatePickerOpen}
          onUploadFile={async (file) => {
            await ctrl.sync.handleFileInsert(file);
          }}
          readOnly={readOnly}
          templatePickerOpen={ctrl.templatePickerOpen}
          templates={templates}
          uploading={ctrl.sync.uploading}
        />
      </div>
    );
  },
);
