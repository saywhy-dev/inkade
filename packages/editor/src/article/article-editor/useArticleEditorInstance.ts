import type { AdeThreadBinding, DocumentHighlight, HighlightId } from "@inkade/core";
import { Selection } from "@tiptap/pm/state";
import { type Editor, useEditor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type * as Y from "yjs";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import { InkadeSearchReplaceExtension } from "../../core/tiptap-search-bridge.ts";
import { prosemirrorToYXmlFragment } from "../../core/yjs-prosemirror.ts";
import { sanitizeSerializedMarkdown } from "../../markdown/code-mask.ts";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import { inkadeHighlightsDecorationKey } from "../extensions/highlights-decoration.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import type { ArticleEditorHandle } from "../types.ts";
import type { ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

export interface LatestArticleEditorPropsSnapshot {
  onChangeMarkdown: ((markdown: string) => void) | undefined;
  onDirtyChange: (() => void) | undefined;
  onSave: ((markdown: string, expectedVersion: number) => void) | undefined;
  onFocusTitle: (() => void) | undefined;
  onOpenBinding: ((binding: AdeThreadBinding) => void) | undefined;
  onOpenWikilink: ((target: string, event?: React.MouseEvent) => void) | undefined;
  emptyPlaceholder: string;
  focusedPlaceholder: string;
  docVersion: number;
  bindingMap: Map<string, AdeThreadBinding>;
  highlights: readonly DocumentHighlight[];
  activeHighlightId: HighlightId | null;
  hoveredHighlightId: HighlightId | null;
}

export interface UseArticleEditorInstanceOptions {
  readonly ref: React.ForwardedRef<ArticleEditorHandle>;
  readonly incomingMarkdown: string;
  readonly docVersion: number;
  readonly bindings: readonly AdeThreadBinding[];
  readonly highlights: readonly DocumentHighlight[];
  readonly activeHighlightId: HighlightId | null;
  readonly hoveredHighlightId: HighlightId | null;
  readonly readOnly: boolean;
  readonly mode: "rich" | "source";
  readonly sourceDraft: string;
  readonly yjsFragment: Y.XmlFragment | null;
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
  readonly onSwitchMode: (nextMode: "rich" | "source") => void;
  readonly flushMarkdownRef: React.RefObject<() => string>;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onDirtyChange?: (() => void) | undefined;
  readonly onSave?: ((markdown: string, expectedVersion: number) => void) | undefined;
  readonly onFocusTitle?: (() => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
}

export function useArticleEditorInstance({
  ref,
  incomingMarkdown,
  docVersion,
  bindings,
  highlights,
  activeHighlightId,
  hoveredHighlightId,
  readOnly,
  mode,
  yjsFragment,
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
    emptyPlaceholder: t("editor.placeholder"),
    focusedPlaceholder: t("editor.placeholderFocused"),
    docVersion,
    bindingMap: new Map(bindings.map((b) => [b.id, b])),
    highlights,
    activeHighlightId,
    hoveredHighlightId,
  });

  useEffect(() => {
    latestPropsRef.current = {
      onChangeMarkdown,
      onDirtyChange,
      onSave,
      onFocusTitle,
      onOpenBinding,
      onOpenWikilink,
      emptyPlaceholder: t("editor.placeholder"),
      focusedPlaceholder: t("editor.placeholderFocused"),
      docVersion,
      bindingMap: new Map(bindings.map((b) => [b.id, b])),
      highlights,
      activeHighlightId,
      hoveredHighlightId,
    };
  });

  const onChangeMarkdownRef = useRef(onChangeMarkdown);
  const editorRef = useRef<Editor | null>(null);

  useEffect(() => {
    onChangeMarkdownRef.current = onChangeMarkdown;
  });

  const openAiMenuAtSelection = useCallback((activeEditor: Editor): void => {
    const { from, to, empty, $from } = activeEditor.state.selection;
    const rangeFrom = empty ? $from.start() : from;
    const rangeTo = empty ? $from.end() : to;
    const selectedText = activeEditor.state.doc.textBetween(rangeFrom, rangeTo, "\n");
    setAiSelectionRange({ from: rangeFrom, to: rangeTo, text: selectedText });
  }, [setAiSelectionRange]);

  const editor = useEditor(
    {
      editable: !readOnly,
      extensions: [
        ...createArticleEditorExtensions({
          emptyDocPlaceholder: latestPropsRef.current.emptyPlaceholder,
          focusedLinePlaceholder: latestPropsRef.current.focusedPlaceholder,
          getEmptyDocPlaceholder: () => latestPropsRef.current.emptyPlaceholder,
          getFocusedLinePlaceholder: () => latestPropsRef.current.focusedPlaceholder,
          yjsFragment,
          getBindingById: (id) => latestPropsRef.current.bindingMap.get(id),
          getHighlights: () => latestPropsRef.current.highlights,
          getActiveHighlightId: () => latestPropsRef.current.activeHighlightId,
          getHoveredHighlightId: () => latestPropsRef.current.hoveredHighlightId,
          onOpenBinding: (binding) => latestPropsRef.current.onOpenBinding?.(binding),
          onOpenWikilink: (target, event) => latestPropsRef.current.onOpenWikilink?.(target, event),
          onFilesDroppedOrPasted: (files, pos) => fileInsertRef.current(files, pos),
        }),
        InkadeSearchReplaceExtension,
      ],
      ...(yjsFragment && yjsFragment.length > 0
        ? {}
        : { content: incomingMarkdown, contentType: "markdown" as const }),
      onBeforeCreate({ editor: activeEditor }) {
        editorRef.current = activeEditor;
        if (!yjsFragment || yjsFragment.length > 0 || incomingMarkdown.trim().length === 0) {
          return;
        }
        const preParsed =
          typeof activeEditor.options.content === "object" && activeEditor.options.content !== null
            ? activeEditor.options.content
            : activeEditor.markdown?.parse(incomingMarkdown);
        if (
          preParsed &&
          typeof preParsed === "object" &&
          "content" in preParsed &&
          Array.isArray(preParsed.content) &&
          preParsed.content.length > 0
        ) {
          const seedDoc = activeEditor.schema.nodeFromJSON(preParsed);
          prosemirrorToYXmlFragment(seedDoc, yjsFragment);
        }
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
      },
      onUpdate({ editor: activeEditor, transaction }) {
        syncTriggerFromEditor(activeEditor);
        if (!transaction.docChanged) return;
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
    [yjsFragment],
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
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(inkadeHighlightsDecorationKey, true));
  }, [activeHighlightId, editor, highlights, hoveredHighlightId]);

  useImperativeHandle(
    ref,
    () => ({
      focusStart: () => {
        if (mode === "source") {
          const textarea = sourceTextareaRef.current;
          if (!textarea) return;
          textarea.focus();
          textarea.setSelectionRange(0, 0);
          return;
        }
        if (mode === "rich" && editor && !editor.isDestroyed) {
          const { state, view } = editor;
          view.dispatch(state.tr.setSelection(Selection.atStart(state.doc)).scrollIntoView());
          view.focus();
          if (typeof document !== "undefined" && document.activeElement !== view.dom) {
            view.dom.focus();
          }
        }
      },
      focusEnd: () => {
        if (mode === "source") {
          const textarea = sourceTextareaRef.current;
          if (!textarea) return;
          textarea.focus();
          const len = textarea.value.length;
          textarea.setSelectionRange(len, len);
          return;
        }
        if (mode === "rich" && editor && !editor.isDestroyed) {
          const { state, view } = editor;
          view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)).scrollIntoView());
          view.focus();
          if (typeof document !== "undefined" && document.activeElement !== view.dom) {
            view.dom.focus();
          }
        }
      },
      flushMarkdown: () => flushMarkdownRef.current(),
      getMode: () => mode,
      setMode: onSwitchMode,
      toggleToolbar: () => {
        setShowToolbar((prev) => !prev);
        editor?.chain().focus().run();
      },
      replaceRangeWithWikilink: (range, target) => {
        if (mode === "rich" && editor && !editor.isDestroyed) {
          const docSize = editor.state.doc.content.size;
          const from = Math.max(0, Math.min(range.from, docSize));
          const to = Math.max(from, Math.min(range.to, docSize));
          const resolvedFrom = editor.state.doc.resolve(from);
          const resolvedTo = editor.state.doc.resolve(to);
          const sameTextblock =
            resolvedFrom.parent.isTextblock && resolvedFrom.sameParent(resolvedTo);
          editor
            .chain()
            .focus()
            .insertContentAt(
              { from, to },
              sameTextblock
                ? { type: "inkadeWikilink", attrs: { target } }
                : {
                    type: "paragraph",
                    content: [{ type: "inkadeWikilink", attrs: { target } }],
                  },
            )
            .run();
        }
      },
    }),
    [editor, flushMarkdownRef, mode, onSwitchMode, setShowToolbar, sourceTextareaRef],
  );

  return {
    editor,
    latestPropsRef,
    onChangeMarkdownRef,
    openAiMenuAtSelection,
  };
}
