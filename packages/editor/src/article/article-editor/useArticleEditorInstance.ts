import { sanitizeSerializedMarkdown } from "@inkade/core/pure";
import type { AdeThreadBinding, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { type Editor, useEditor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import { sanitizeMarkdownRawHtml } from "../../core/html-sanitize.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";
import { InkadeSearchReplaceExtension } from "../../core/tiptap-search-bridge.ts";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import {
  inkadeHighlightsDecorationKey,
  REFRESH_HIGHLIGHT_DECORATIONS_META,
} from "../extensions/highlights-decoration.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import { INLINE_ATOM_PLACEHOLDER } from "../menus/inline-rewrite-transaction.ts";
import type { ArticleEditorHandle, ArticleImeSuppressionOptions } from "../types.ts";
import { buildArticleEditorHandle } from "./article-editor-handle.ts";
import {
  setArticleEditorImeSuppressed,
  subscribeArticleEditorSelection,
} from "./article-selection-state.ts";
import type { ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

export const LARGE_ARTICLE_DOC_CHAR_THRESHOLD = 20_000;

export function isLargeArticleDocument(charCount: number): boolean {
  return charCount > LARGE_ARTICLE_DOC_CHAR_THRESHOLD;
}

export interface LatestArticleEditorPropsSnapshot {
  onChangeMarkdown: ((markdown: string) => void) | undefined;
  onDirtyChange: (() => void) | undefined;
  onSave: ((markdown: string, expectedVersion: number) => void) | undefined;
  onFocusTitle: (() => void) | undefined;
  onOpenBinding: ((binding: AdeThreadBinding) => void) | undefined;
  onOpenWikilink: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  resolveTask: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  onToggleTaskComplete: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  onOpenTask: ((taskId: string) => void) | undefined;
  emptyPlaceholder: string;
  focusedPlaceholder: string;
  docVersion: number;
  bindingMap: Map<string, AdeThreadBinding>;
  comments: readonly EntityCommentRecord[];
  activeCommentId: EntityCommentId | null;
  hoveredCommentId: EntityCommentId | null;
}

export interface UseArticleEditorInstanceOptions {
  readonly ref: React.ForwardedRef<ArticleEditorHandle>;
  readonly incomingMarkdown: string;
  readonly docVersion: number;
  readonly bindings: readonly AdeThreadBinding[];
  readonly comments: readonly EntityCommentRecord[];
  readonly activeCommentId: EntityCommentId | null;
  readonly hoveredCommentId: EntityCommentId | null;
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly readOnly: boolean;
  readonly mode: "rich" | "source";
  readonly sourceDraft: string;
  readonly t: InkadeTranslate;
  readonly lastEmittedMarkdownRef: React.RefObject<string>;
  readonly markdownEmitterRef: React.RefObject<ArticleMarkdownEmitter | null>;
  readonly fileInsertRef: React.RefObject<(files: File[], pos?: number) => void>;
  readonly sourceTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly syncTriggerFromEditor: (ed: Editor | null) => void;
  readonly handleTriggerKeyDown: (event: KeyboardEvent) => boolean;
  readonly setFindOpen: (next: boolean) => void;
  readonly setShowToolbar: (next: boolean | ((prev: boolean) => boolean)) => void;
  readonly setAiSelectionRange: (next: AdeInlineActionSelection | null) => void;
  readonly setLookupSelectionRange: (next: AdeInlineActionSelection | null) => void;
  readonly onLargeDocChange?: ((isLarge: boolean) => void) | undefined;
  readonly onSwitchMode: (nextMode: "rich" | "source") => void;
  readonly flushMarkdownRef: React.RefObject<() => string>;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onDirtyChange?: (() => void) | undefined;
  readonly onSave?: ((markdown: string, expectedVersion: number) => void) | undefined;
  readonly onFocusTitle?: (() => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
}

export function useArticleEditorInstance({
  ref,
  incomingMarkdown,
  docVersion,
  bindings,
  comments,
  activeCommentId,
  hoveredCommentId,
  resolveTask,
  onToggleTaskComplete,
  onOpenTask,
  readOnly,
  mode,
  t,
  lastEmittedMarkdownRef,
  markdownEmitterRef,
  fileInsertRef,
  sourceTextareaRef,
  syncTriggerFromEditor,
  handleTriggerKeyDown,
  setFindOpen,
  setShowToolbar,
  setAiSelectionRange,
  setLookupSelectionRange,
  onLargeDocChange,
  onSwitchMode,
  flushMarkdownRef,
  onChangeMarkdown,
  onDirtyChange,
  onSave,
  onFocusTitle,
  onOpenBinding,
  onOpenWikilink,
}: UseArticleEditorInstanceOptions) {
  const latestPropsRef = useRef<LatestArticleEditorPropsSnapshot>({
    onChangeMarkdown,
    onDirtyChange,
    onSave,
    onFocusTitle,
    onOpenBinding,
    onOpenWikilink,
    resolveTask,
    onToggleTaskComplete,
    onOpenTask,
    emptyPlaceholder: t("editor.placeholder"),
    focusedPlaceholder: t("editor.placeholderFocused"),
    docVersion,
    bindingMap: new Map(bindings.map((b) => [b.id, b])),
    comments,
    activeCommentId,
    hoveredCommentId,
  });

  useEffect(() => {
    latestPropsRef.current = {
      onChangeMarkdown,
      onDirtyChange,
      onSave,
      onFocusTitle,
      onOpenBinding,
      onOpenWikilink,
      resolveTask,
      onToggleTaskComplete,
      onOpenTask,
      emptyPlaceholder: t("editor.placeholder"),
      focusedPlaceholder: t("editor.placeholderFocused"),
      docVersion,
      bindingMap: new Map(bindings.map((b) => [b.id, b])),
      comments,
      activeCommentId,
      hoveredCommentId,
    };
  });

  const onChangeMarkdownRef = useRef(onChangeMarkdown);
  const onLargeDocChangeRef = useRef(onLargeDocChange);
  const editorRef = useRef<Editor | null>(null);
  const imeSuppressionRef = useRef<{
    suppressed: boolean;
    options?: ArticleImeSuppressionOptions | undefined;
  }>({ suppressed: false });
  const selectionListenersRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    onChangeMarkdownRef.current = onChangeMarkdown;
    onLargeDocChangeRef.current = onLargeDocChange;
  });

  const openAiMenuAtSelection = useCallback((activeEditor: Editor): void => {
    const { from, to, empty, $from } = activeEditor.state.selection;
    const rangeFrom = empty ? $from.start() : from;
    const rangeTo = empty ? $from.end() : to;
    const selectedText = activeEditor.state.doc.textBetween(
      rangeFrom,
      rangeTo,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    );
    setLookupSelectionRange(null);
    setAiSelectionRange({ from: rangeFrom, to: rangeTo, text: selectedText });
  }, [setAiSelectionRange, setLookupSelectionRange]);

  const editor = useEditor(
    {
      editable: !readOnly,
      extensions: [
        ...createArticleEditorExtensions({
          emptyDocPlaceholder: latestPropsRef.current.emptyPlaceholder,
          focusedLinePlaceholder: latestPropsRef.current.focusedPlaceholder,
          getEmptyDocPlaceholder: () => latestPropsRef.current.emptyPlaceholder,
          getFocusedLinePlaceholder: () => latestPropsRef.current.focusedPlaceholder,
          getBindingById: (id) => latestPropsRef.current.bindingMap.get(id),
          getComments: () => latestPropsRef.current.comments,
          getActiveCommentId: () => latestPropsRef.current.activeCommentId,
          getHoveredCommentId: () => latestPropsRef.current.hoveredCommentId,
          resolveTask: (taskId) => latestPropsRef.current.resolveTask?.(taskId),
          onToggleTaskComplete: (taskId, nextCompleted) =>
            latestPropsRef.current.onToggleTaskComplete?.(taskId, nextCompleted),
          onOpenTask: (taskId) => latestPropsRef.current.onOpenTask?.(taskId),
          onOpenBinding: (binding) => latestPropsRef.current.onOpenBinding?.(binding),
          onOpenWikilink: (target, event) => latestPropsRef.current.onOpenWikilink?.(target, event),
          onFilesDroppedOrPasted: (files, pos) => fileInsertRef.current(files, pos),
        }),
        InkadeSearchReplaceExtension,
      ],
      content: sanitizeMarkdownRawHtml(incomingMarkdown),
      contentType: "markdown" as const,
      onBeforeCreate({ editor: activeEditor }) {
        editorRef.current = activeEditor;
      },
      editorProps: {
        attributes: {
          "aria-label": t("editor.richText"),
          class: "inkade-prose min-h-[380px] outline-none focus:outline-none",
        },
        handleKeyDown: (view, event) => {
          if (event.isComposing || event.keyCode === 229) return false;
          const activeEd = editorRef.current;

          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            if (latestPropsRef.current.onSave) {
              event.preventDefault();
              markdownEmitterRef.current?.cancel();
              const md = activeEd
                ? sanitizeSerializedMarkdown(activeEd.getMarkdown())
                : lastEmittedMarkdownRef.current;
              lastEmittedMarkdownRef.current = md;
              latestPropsRef.current.onChangeMarkdown?.(md);
              latestPropsRef.current.onSave(md, latestPropsRef.current.docVersion);
              return true;
            }
          }

          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
            if (activeEd && activeEd.isEditable) {
              event.preventDefault();
              openAiMenuAtSelection(activeEd);
              return true;
            }
          }

          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
            event.preventDefault();
            setFindOpen(true);
            return true;
          }

          if (handleTriggerKeyDown(event)) {
            return true;
          }

          if (
            event.key === "ArrowUp" &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.shiftKey &&
            latestPropsRef.current.onFocusTitle
          ) {
            const { selection } = view.state;
            if (selection.empty && selection.$from.depth >= 1) {
              let atVeryFirstBlock = true;
              for (let d = 0; d < selection.$from.depth; d += 1) {
                if (selection.$from.index(d) !== 0) {
                  atVeryFirstBlock = false;
                  break;
                }
              }
              if (atVeryFirstBlock && view.endOfTextblock("up")) {
                event.preventDefault();
                latestPropsRef.current.onFocusTitle();
                return true;
              }
            }
          }

          return false;
        },
        handleDOMEvents: {
          compositionend: () => {
            const activeEd = editorRef.current;
            if (activeEd) {
              requestAnimationFrame(() => syncTriggerFromEditor(activeEd));
            }
            return false;
          },
        },
      },
      onUpdate({ editor: activeEditor, transaction }) {
        syncTriggerFromEditor(activeEditor);
        if (!transaction.docChanged) return;
        onLargeDocChangeRef.current?.(isLargeArticleDocument(activeEditor.state.doc.content.size));
        latestPropsRef.current.onDirtyChange?.();
        markdownEmitterRef.current?.emitDebounced(activeEditor);
      },
      onSelectionUpdate({ editor: activeEditor }) {
        syncTriggerFromEditor(activeEditor);
      },
      onBlur({ editor: activeEditor }) {
        if (markdownEmitterRef.current?.isPending()) {
          markdownEmitterRef.current.flushEditor(activeEditor);
        }
      },
    },
    [],
  );

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr);
  }, [editor, t]);

  useEffect(() => {
    if (editor && editor.isEditable !== !readOnly) {
      editor.setEditable(!readOnly);
    }
    if (editor && !editor.isDestroyed && imeSuppressionRef.current.suppressed) {
      setArticleEditorImeSuppressed(editor, true, imeSuppressionRef.current.options);
    }
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(inkadeHighlightsDecorationKey, REFRESH_HIGHLIGHT_DECORATIONS_META),
    );
  }, [activeCommentId, comments, editor, hoveredCommentId]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const handleSelectionEvent = (): void => {
      for (const listener of selectionListenersRef.current) {
        listener();
      }
    };
    const unsubscribe = subscribeArticleEditorSelection(editor, handleSelectionEvent);
    if (selectionListenersRef.current.size > 0) {
      handleSelectionEvent();
    }
    return unsubscribe;
  }, [editor]);

  const applyImeSuppressed = useCallback(
    (suppressed: boolean, options?: ArticleImeSuppressionOptions): void => {
      imeSuppressionRef.current = { suppressed, options };
    },
    [],
  );

  const subscribeSelection = useCallback((listener: () => void): (() => void) => {
    selectionListenersRef.current.add(listener);
    if (editorRef.current && !editorRef.current.isDestroyed) {
      listener();
    }
    return () => {
      selectionListenersRef.current.delete(listener);
    };
  }, []);

  useImperativeHandle(
    ref,
    () =>
      buildArticleEditorHandle({
        editor,
        mode,
        flushMarkdownRef,
        markdownEmitterRef,
        sourceTextareaRef,
        onSwitchMode,
        setShowToolbar,
        applyImeSuppressed,
        subscribeSelection,
      }),
    [applyImeSuppressed, editor, flushMarkdownRef, markdownEmitterRef, mode, onSwitchMode, setShowToolbar, sourceTextareaRef, subscribeSelection],
  );

  return {
    editor,
    latestPropsRef,
    onChangeMarkdownRef,
    openAiMenuAtSelection,
  };
}
