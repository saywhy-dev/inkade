import { stripLeadingDuplicateTitle } from "@inkade/core/pure";
import type { BridgeSessionRecord, ReaderFontSizePref } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useResolvedTheme } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTriggerNavigation } from "../../core/triggers/useTriggerNavigation.ts";
import type { AdeInlineActionMenuProps, AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import { INLINE_ATOM_PLACEHOLDER } from "../menus/inline-rewrite-transaction.ts";
import type { ArticleEditorHandle, ArticleEditorProps } from "../types.ts";
import {
  useArticleEditorSync,
  type ArticleMarkdownEmitter,
} from "./use-article-editor-sync.ts";
import { useArticleTriggers } from "./use-article-triggers.ts";
import { useArticleEditorActions } from "./useArticleEditorActions.ts";
import {
  isLargeArticleDocument,
  useArticleEditorInstance,
} from "./useArticleEditorInstance.ts";
import { useArticleEditorUiState } from "./useArticleEditorUiState.ts";
import { resolveArticleMeasureClass, useArticleSurfaceEvents } from "./useArticleSurfaceEvents.ts";

export interface ExtendedArticleEditorProps extends ArticleEditorProps {
  readonly fontSize?: ReaderFontSizePref | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onAiRewriteStream?: AdeInlineActionMenuProps["onAiRewriteStream"] | undefined;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly suppressInnerSepiaBox?: boolean | undefined;
  readonly findOpen?: boolean | undefined;
  readonly onFindOpenChange?: ((open: boolean) => void) | undefined;
}

function normalizeArticleEditorProps(props: ExtendedArticleEditorProps) {
  return {
    ...props,
    bindings: props.bindings ?? [],
    workspaceDocs: props.workspaceDocs ?? [],
    spaces: props.spaces ?? [],
    comments: props.comments ?? [],
    activeCommentId: props.activeCommentId ?? null,
    hasVersionConflict: props.hasVersionConflict ?? false,
    isDirty: props.isDirty ?? false,
    stripDuplicateTitle: props.stripDuplicateTitle ?? false,
    defaultShowToolbar: props.defaultShowToolbar ?? false,
    readerMeasure: props.readerMeasure ?? "72ch",
    paperMode: props.paperMode ?? "default",
    readOnly: props.readOnly ?? false,
  };
}

export function useArticleEditorController(
  rawProps: ExtendedArticleEditorProps,
  ref: React.ForwardedRef<ArticleEditorHandle>,
) {
  const props = normalizeArticleEditorProps(rawProps);
  const { document: doc } = props;
  const { t } = useInkadeTranslation();
  const incomingMarkdown = useMemo(
    () => (props.stripDuplicateTitle ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title) : doc.contentMarkdown),
    [doc.contentMarkdown, doc.title, props.stripDuplicateTitle],
  );

  const ui = useArticleEditorUiState({
    incomingMarkdown,
    controlledMode: props.mode,
    onModeChange: props.onModeChange,
    controlledShowToolbar: props.showToolbar,
    onShowToolbarChange: props.onShowToolbarChange,
    defaultShowToolbar: props.defaultShowToolbar,
    controlledFindOpen: props.findOpen,
    onFindOpenChange: props.onFindOpenChange,
  });

  const [aiSelectionRange, setAiSelectionRange] = useState<AdeInlineActionSelection | null>(null);
  const [lookupSelectionRange, setLookupSelectionRange] =
    useState<AdeInlineActionSelection | null>(null);
  const [isLargeDoc, setIsLargeDoc] = useState<boolean>(() =>
    isLargeArticleDocument(incomingMarkdown.length),
  );
  const aiMenuActive = aiSelectionRange !== null || lookupSelectionRange !== null;
  const onAiMenuActiveChangeRef = useRef(rawProps.onAiMenuActiveChange);
  useEffect(() => {
    onAiMenuActiveChangeRef.current = rawProps.onAiMenuActiveChange;
  });
  useEffect(() => {
    onAiMenuActiveChangeRef.current?.(aiMenuActive);
  }, [aiMenuActive]);
  useEffect(() => () => {
    onAiMenuActiveChangeRef.current?.(false);
  }, []);
  useEffect(() => {
    setIsLargeDoc((prev) => {
      const next = isLargeArticleDocument(incomingMarkdown.length);
      return prev === next ? prev : next;
    });
  }, [incomingMarkdown.length]);
  const editorSurfaceRef = useRef<HTMLDivElement | null>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const lastEmittedMarkdownRef = useRef<string>(incomingMarkdown);
  const markdownEmitterRef = useRef<ArticleMarkdownEmitter | null>(null);
  const fileInsertRef = useRef<(files: File[], pos?: number) => void>(() => {});
  const flushMarkdownRef = useRef<() => string>(() => lastEmittedMarkdownRef.current);
  const editorHolderRef = useRef<Editor | null>(null);
  const modeSwitchRef = useRef<(nextMode: "rich" | "source") => void>(() => {});
  const onOpenBindingSurfaceRef = useRef(props.onOpenBinding);

  const resolvedTheme = useResolvedTheme(props.theme);
  const navigation = useTriggerNavigation({
    captureTab: false,
    isSuppressed: () => !editorHolderRef.current?.isEditable,
  });

  const surfaceEvents = useArticleSurfaceEvents({
    editorRef: editorHolderRef,
    readOnly: props.readOnly,
    theme: resolvedTheme,
    paperMode: props.paperMode,
    workspaceDocs: props.workspaceDocs,
    spaces: props.spaces,
    bindings: props.bindings,
    embeddedViewSnapshots: props.embeddedViewSnapshots,
    resolveTask: props.resolveTask,
    embeddedTaskSnapshots: props.embeddedTaskSnapshots,
    onToggleTaskComplete: props.onToggleTaskComplete,
    onOpenTask: props.onOpenTask,
    onOpenBindingRef: onOpenBindingSurfaceRef,
    onOpenWikilink: props.onOpenWikilink,
    onOpenDocument: props.onOpenDocument,
    onCreateMissingDoc: props.onCreateMissingDoc,
    resolveTagColor: props.resolveTagColor,
    onQueryInkadeView: props.onQueryInkadeView,
    onIssueArtifactTicket: props.onIssueArtifactTicket,
    onSubmitArtifactComment: props.onSubmitArtifactComment,
    onOpenSecuritySettings: props.onOpenSecuritySettings,
    onSelectComment: props.onSelectComment,
  });

  const { editor, latestPropsRef, onChangeMarkdownRef, openAiMenuAtSelection } =
    useArticleEditorInstance({
      ref,
      incomingMarkdown,
      docVersion: doc.version,
      bindings: props.bindings,
      comments: props.comments,
      activeCommentId: props.activeCommentId,
      hoveredCommentId: surfaceEvents.hoveredCommentId,
      resolveTask: props.resolveTask,
      onToggleTaskComplete: props.onToggleTaskComplete,
      onOpenTask: props.onOpenTask,
      readOnly: props.readOnly,
      mode: ui.mode,
      sourceDraft: ui.sourceDraft,
      t,
      lastEmittedMarkdownRef,
      markdownEmitterRef,
      fileInsertRef,
      sourceTextareaRef,
      syncTriggerFromEditor: navigation.syncTriggerFromEditor,
      handleTriggerKeyDown: navigation.handleTriggerKeyDown,
      setFindOpen: ui.setFindOpen,
      setShowToolbar: ui.setShowToolbar,
      setAiSelectionRange,
      setLookupSelectionRange,
      onLargeDocChange: setIsLargeDoc,
      onSwitchMode: (next) => modeSwitchRef.current(next),
      flushMarkdownRef,
      onChangeMarkdown: props.onChangeMarkdown,
      onDirtyChange: props.onDirtyChange,
      onSave: props.onSave,
      onFocusTitle: props.onFocusTitle,
      onOpenBinding: props.onOpenBinding,
      onOpenWikilink: props.onOpenWikilink,
    });

  const sync = useArticleEditorSync({
    docId: props.editorSessionKey ?? doc.id,
    docVersion: doc.version,
    incomingMarkdown,
    serverSyncToken: props.serverSyncToken,
    hasVersionConflict: props.hasVersionConflict,
    isDirty: props.isDirty,
    readOnly: props.readOnly,
    mode: ui.mode,
    sourceDraft: ui.sourceDraft,
    setSourceDraft: ui.setSourceDraft,
    editor,
    onChangeMarkdown: props.onChangeMarkdown,
    onUploadFile: props.onUploadFile,
    onUploadError: props.onUploadError,
    onChangeMarkdownRef,
    lastEmittedMarkdownRef,
    markdownEmitterRef,
    fileInsertRef,
    clearTrigger: navigation.clearTrigger,
    triggerMatchRef: navigation.triggerMatchRef,
    setAiSelectionRange,
    setLookupSelectionRange,
  });

  const actions = useArticleEditorActions({
    docId: doc.id,
    editor,
    mode: ui.mode,
    setMode: ui.setMode,
    sourceDraft: ui.sourceDraft,
    setSourceDraft: ui.setSourceDraft,
    sync,
    lastEmittedMarkdownRef,
    latestPropsRef,
    setWikilinkOpen: ui.setWikilinkOpen,
    setWikilinkFilter: ui.setWikilinkFilter,
    setChipPopoverOpen: ui.setChipPopoverOpen,
    setImageDialogOpen: ui.setImageDialogOpen,
    setTemplatePickerOpen: ui.setTemplatePickerOpen,
    wikilinkFilter: ui.wikilinkFilter,
    mentionDocuments: props.mentionDocuments,
    workspaceDocs: props.workspaceDocs,
  });

  useEffect(() => {
    editorHolderRef.current = editor;
    flushMarkdownRef.current = sync.flushMarkdown;
    modeSwitchRef.current = actions.handleSwitchMode;
    onOpenBindingSurfaceRef.current = props.onOpenBinding;
  }, [editor, sync.flushMarkdown, actions.handleSwitchMode, props.onOpenBinding]);

  const triggers = useArticleTriggers({
    editor,
    docId: doc.id,
    docTitle: doc.title,
    mode: ui.mode,
    sourceDraft: ui.sourceDraft,
    bindings: props.bindings,
    mentionCandidates: actions.mentionCandidates,
    t,
    triggerMatch: navigation.triggerMatch,
    setTriggerMatch: navigation.setTriggerMatch,
    triggerMatchRef: navigation.triggerMatchRef,
    triggerSelectedIdx: navigation.triggerSelectedIdx,
    setTriggerSelectedIdx: navigation.setTriggerSelectedIdx,
    triggerStateRef: navigation.triggerStateRef,
    onOpenImageDialog: actions.handleOpenImageDialog,
    onOpenTemplatePicker: actions.handleOpenTemplatePicker,
    onOpenChipPicker: actions.handleOpenChipPicker,
    onInsertBindingChip: actions.handleInsertBindingChip,
    onBindAdeThread: props.onBindAdeThread,
    onDispatchAde: props.onDispatchAde,
    onCreateLinkedDocument: props.onCreateLinkedDocument,
    onQuickCreateTask: props.onQuickCreateTask,
  });

  const openLookupAtSelection = (activeEditor: Editor): void => {
    const { from, to, empty, $from } = activeEditor.state.selection;
    const rangeFrom = empty ? $from.start() : from;
    const rangeTo = empty ? $from.end() : to;
    const text = activeEditor.state.doc.textBetween(
      rangeFrom,
      rangeTo,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    );
    if (!text.trim()) return;
    setAiSelectionRange(null);
    setLookupSelectionRange({ from: rangeFrom, to: rangeTo, text });
  };

  return {
    doc,
    editor,
    ...ui,
    aiSelectionRange,
    setAiSelectionRange,
    lookupSelectionRange,
    setLookupSelectionRange,
    isLargeDoc,
    openLookupAtSelection,
    editorSurfaceRef,
    sourceTextareaRef,
    latestPropsRef,
    openAiMenuAtSelection,
    navigation,
    surfaceEvents,
    sync,
    triggers,
    filteredDocs: actions.filteredDocs,
    handleSwitchMode: actions.handleSwitchMode,
    handleInsertWikilink: actions.handleInsertWikilink,
    handleInsertBindingChip: actions.handleInsertBindingChip,
    measureMaxWidthClass: resolveArticleMeasureClass(props.readerMeasure),
  };
}
