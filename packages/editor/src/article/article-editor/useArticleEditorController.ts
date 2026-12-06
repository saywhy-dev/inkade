import {
  stripLeadingDuplicateTitle,
  type AdeThreadBinding,
  type ReaderFontSizePref,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useResolvedTheme } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTriggerNavigation } from "../../core/triggers/useTriggerNavigation.ts";
import type { AdeInlineActionMenuProps, AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import type { ArticleEditorHandle, ArticleEditorProps, MentionDocumentCandidate } from "../types.ts";
import {
  useArticleEditorSync,
  type ArticleMarkdownEmitter,
} from "./use-article-editor-sync.ts";
import { useArticleEditorInstance } from "./useArticleEditorInstance.ts";
import { resolveArticleMeasureClass, useArticleSurfaceEvents } from "./useArticleSurfaceEvents.ts";
import { useArticleTriggers } from "./use-article-triggers.ts";

export interface ExtendedArticleEditorProps extends ArticleEditorProps {
  readonly fontSize?: ReaderFontSizePref | undefined;
  readonly onAiRewriteStream?: AdeInlineActionMenuProps["onAiRewriteStream"] | undefined;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly suppressInnerSepiaBox?: boolean | undefined;
  readonly findOpen?: boolean | undefined;
  readonly onFindOpenChange?: ((open: boolean) => void) | undefined;
}

export function useArticleEditorController(
  props: ExtendedArticleEditorProps,
  ref: React.ForwardedRef<ArticleEditorHandle>,
) {
  const {
    document: doc,
    editorSessionKey,
    bindings = [],
    workspaceDocs = [],
    spaces = [],
    highlights = [],
    activeHighlightId = null,
    mentionDocuments,
    hasVersionConflict = false,
    isDirty = false,
    serverSyncToken,
    onChangeMarkdown,
    onDirtyChange,
    onSave,
    onUploadFile,
    onUploadError,
    onOpenBinding,
    onOpenWikilink,
    onOpenDocument,
    onQueryInkadeView,
    embeddedViewSnapshots,
    onIssueArtifactTicket,
    onSubmitArtifactComment,
    onOpenSecuritySettings,
    onCreateMissingDoc,
    onSelectHighlight,
    onDispatchAde,
    onCreateLinkedDocument,
    onBindAdeThread,
    onFocusTitle,
    stripDuplicateTitle = false,
    mode: controlledMode,
    onModeChange,
    showToolbar: controlledShowToolbar,
    onShowToolbarChange,
    defaultShowToolbar = false,
    readerMeasure = "72ch",
    paperMode = "default",
    findOpen: controlledFindOpen,
    onFindOpenChange,
    theme: explicitTheme,
    readOnly = false,
    collaborativeDoc,
    syncFragmentName = "prosemirror",
  } = props;

  const { t } = useInkadeTranslation();
  const [uncontrolledFindOpen, setUncontrolledFindOpen] = useState(false);
  const effectiveFindOpen = controlledFindOpen ?? uncontrolledFindOpen;
  const setFindOpen = useCallback(
    (next: boolean) => {
      if (controlledFindOpen === undefined) setUncontrolledFindOpen(next);
      onFindOpenChange?.(next);
    },
    [controlledFindOpen, onFindOpenChange],
  );

  const incomingMarkdown = useMemo(
    () =>
      stripDuplicateTitle
        ? stripLeadingDuplicateTitle(doc.contentMarkdown, doc.title)
        : doc.contentMarkdown,
    [doc.contentMarkdown, doc.title, stripDuplicateTitle],
  );

  const [uncontrolledMode, setUncontrolledMode] = useState<"rich" | "source">("rich");
  const mode = controlledMode ?? uncontrolledMode;
  const setMode = useCallback(
    (next: "rich" | "source") => {
      if (controlledMode === undefined) setUncontrolledMode(next);
      onModeChange?.(next);
    },
    [controlledMode, onModeChange],
  );

  const [uncontrolledShowToolbar, setUncontrolledShowToolbar] = useState(defaultShowToolbar);
  const showToolbar = controlledShowToolbar ?? uncontrolledShowToolbar;
  const showToolbarCallbacksRef = useRef({ showToolbar, onShowToolbarChange });
  useEffect(() => {
    showToolbarCallbacksRef.current = { showToolbar, onShowToolbarChange };
  });

  const setShowToolbar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (controlledShowToolbar === undefined) {
        setUncontrolledShowToolbar((prev) => {
          const resolved = typeof next === "function" ? next(prev) : next;
          showToolbarCallbacksRef.current.onShowToolbarChange?.(resolved);
          return resolved;
        });
        return;
      }
      const resolved =
        typeof next === "function" ? next(showToolbarCallbacksRef.current.showToolbar) : next;
      showToolbarCallbacksRef.current.onShowToolbarChange?.(resolved);
    },
    [controlledShowToolbar],
  );

  const [sourceDraft, setSourceDraft] = useState<string>(incomingMarkdown);
  const [wikilinkOpen, setWikilinkOpen] = useState(false);
  const [wikilinkFilter, setWikilinkFilter] = useState("");
  const [chipPopoverOpen, setChipPopoverOpen] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [aiSelectionRange, setAiSelectionRange] = useState<AdeInlineActionSelection | null>(null);

  const editorSurfaceRef = useRef<HTMLDivElement | null>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
  const lastEmittedMarkdownRef = useRef<string>(incomingMarkdown);
  const markdownEmitterRef = useRef<ArticleMarkdownEmitter | null>(null);
  const fileInsertRef = useRef<(files: File[], pos?: number) => void>(() => {});
  const flushMarkdownRef = useRef<() => string>(() => lastEmittedMarkdownRef.current);
  const editorHolderRef = useRef<Editor | null>(null);
  const modeSwitchRef = useRef<(nextMode: "rich" | "source") => void>(() => {});
  const onOpenBindingSurfaceRef = useRef(onOpenBinding);
  useEffect(() => {
    onOpenBindingSurfaceRef.current = onOpenBinding;
  });

  const yjsFragment = useMemo(
    () => (collaborativeDoc ? collaborativeDoc.getXmlFragment(syncFragmentName) : null),
    [collaborativeDoc, syncFragmentName],
  );
  const resolvedTheme = useResolvedTheme(explicitTheme);

  const navigation = useTriggerNavigation({
    captureTab: false,
    isSuppressed: () => !editorHolderRef.current?.isEditable,
  });

  const surfaceEvents = useArticleSurfaceEvents({
    editorRef: editorHolderRef,
    readOnly,
    theme: resolvedTheme,
    paperMode,
    workspaceDocs,
    spaces,
    bindings,
    embeddedViewSnapshots,
    onOpenBindingRef: onOpenBindingSurfaceRef,
    onOpenWikilink,
    onOpenDocument,
    onCreateMissingDoc,
    onQueryInkadeView,
    onIssueArtifactTicket,
    onSubmitArtifactComment,
    onOpenSecuritySettings,
    onSelectHighlight,
  });

  const { editor, latestPropsRef, onChangeMarkdownRef, openAiMenuAtSelection } =
    useArticleEditorInstance({
      ref,
      incomingMarkdown,
      docVersion: doc.version,
      bindings,
      highlights,
      activeHighlightId,
      hoveredHighlightId: surfaceEvents.hoveredHighlightId,
      readOnly,
      mode,
      sourceDraft,
      yjsFragment,
      t,
      lastEmittedMarkdownRef,
      markdownEmitterRef,
      fileInsertRef,
      sourceTextareaRef,
      syncTriggerFromEditor: navigation.syncTriggerFromEditor,
      handleTriggerKeyDown: navigation.handleTriggerKeyDown,
      setFindOpen,
      setShowToolbar,
      setAiSelectionRange,
      onSwitchMode: (next) => modeSwitchRef.current(next),
      flushMarkdownRef,
      onChangeMarkdown,
      onDirtyChange,
      onSave,
      onFocusTitle,
      onOpenBinding,
      onOpenWikilink,
    });

  useEffect(() => {
    editorHolderRef.current = editor;
  }, [editor]);

  const sync = useArticleEditorSync({
    docId: editorSessionKey ?? doc.id,
    docVersion: doc.version,
    incomingMarkdown,
    serverSyncToken,
    hasVersionConflict,
    isDirty,
    readOnly,
    mode,
    sourceDraft,
    setSourceDraft,
    yjsFragment,
    editor,
    onChangeMarkdown,
    onUploadFile,
    onUploadError,
    onChangeMarkdownRef,
    lastEmittedMarkdownRef,
    markdownEmitterRef,
    fileInsertRef,
    clearTrigger: navigation.clearTrigger,
    triggerMatchRef: navigation.triggerMatchRef,
    setAiSelectionRange,
  });

  useEffect(() => {
    flushMarkdownRef.current = sync.flushMarkdown;
  }, [sync.flushMarkdown]);

  const handleSwitchMode = useCallback(
    (nextMode: "rich" | "source"): void => {
      if (nextMode === mode) return;
      if (nextMode === "source" && editor) {
        setSourceDraft(sync.flushMarkdown());
      } else if (nextMode === "rich" && editor) {
        lastEmittedMarkdownRef.current = sourceDraft;
        editor.commands.setContent(sourceDraft, { contentType: "markdown", emitUpdate: false });
      }
      setMode(nextMode);
    },
    [editor, mode, setMode, sourceDraft, sync],
  );

  useEffect(() => {
    modeSwitchRef.current = handleSwitchMode;
  }, [handleSwitchMode]);

  const handleInsertWikilink = (title: string): void => {
    const token = `[[${title}]] `;
    if (mode === "source") {
      sync.handleSourceChange(
        `${sourceDraft}${sourceDraft.endsWith(" ") || !sourceDraft ? "" : " "}${token}`,
      );
    } else if (editor) {
      editor
        .chain()
        .focus()
        .insertContent([{ type: "inkadeWikilink", attrs: { target: title } }, { type: "text", text: " " }])
        .run();
    }
    setWikilinkOpen(false);
    setWikilinkFilter("");
  };

  const handleInsertBindingChip = useCallback(
    (binding: AdeThreadBinding): void => {
      if (mode === "source") {
        const next = `${sourceDraft}\n[[ade:${binding.id}:${binding.adeKind}|${binding.title}]]\n`;
        setSourceDraft(next);
        lastEmittedMarkdownRef.current = next;
        latestPropsRef.current.onChangeMarkdown?.(next);
      } else if (editor) {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "adeThreadChip",
            attrs: {
              bindingId: binding.id,
              adeKind: binding.adeKind,
              status: binding.status,
              title: binding.title,
              externalThreadId: binding.externalThreadId,
            },
          })
          .run();
      }
      setChipPopoverOpen(false);
    },
    [editor, latestPropsRef, mode, sourceDraft],
  );

  const mentionCandidates = useMemo<readonly MentionDocumentCandidate[]>(
    () => mentionDocuments ?? workspaceDocs,
    [mentionDocuments, workspaceDocs],
  );

  const filteredDocs = useMemo(() => {
    const q = wikilinkFilter.trim().toLowerCase();
    return mentionCandidates
      .filter((d) => d.id !== doc.id && (!q || d.title.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [mentionCandidates, wikilinkFilter, doc.id]);

  const triggers = useArticleTriggers({
    editor,
    docId: doc.id,
    docTitle: doc.title,
    mode,
    sourceDraft,
    bindings,
    mentionCandidates,
    t,
    triggerMatch: navigation.triggerMatch,
    setTriggerMatch: navigation.setTriggerMatch,
    triggerMatchRef: navigation.triggerMatchRef,
    triggerSelectedIdx: navigation.triggerSelectedIdx,
    setTriggerSelectedIdx: navigation.setTriggerSelectedIdx,
    triggerStateRef: navigation.triggerStateRef,
    onOpenImageDialog: () => setImageDialogOpen(true),
    onOpenTemplatePicker: () => setTemplatePickerOpen(true),
    onOpenChipPicker: () => setChipPopoverOpen(true),
    onInsertBindingChip: handleInsertBindingChip,
    onBindAdeThread,
    onDispatchAde,
    onCreateLinkedDocument,
  });

  return {
    doc,
    editor,
    mode,
    showToolbar,
    effectiveFindOpen,
    setFindOpen,
    sourceDraft,
    wikilinkOpen,
    setWikilinkOpen,
    wikilinkFilter,
    setWikilinkFilter,
    chipPopoverOpen,
    setChipPopoverOpen,
    templatePickerOpen,
    setTemplatePickerOpen,
    imageDialogOpen,
    setImageDialogOpen,
    aiSelectionRange,
    setAiSelectionRange,
    editorSurfaceRef,
    sourceTextareaRef,
    latestPropsRef,
    openAiMenuAtSelection,
    navigation,
    surfaceEvents,
    sync,
    triggers,
    filteredDocs,
    handleSwitchMode,
    setShowToolbar,
    handleInsertWikilink,
    handleInsertBindingChip,
    measureMaxWidthClass: resolveArticleMeasureClass(readerMeasure),
  };
}
