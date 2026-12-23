import { Selection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import type React from "react";
import type { ArticleEditorHandle, ArticleImeSuppressionOptions } from "../types.ts";
import { blurDocumentActiveElement } from "./article-command-helpers.ts";
import {
  executeArticleEditorCommand,
  insertTextAtArticleEditorTrigger,
} from "./article-commands.ts";
import { applyExactTextRewriteSingleTx } from "../menus/inline-rewrite-transaction.ts";
import {
  clearArticleEditorFind,
  detectArticleEditorTrigger,
  readArticleEditorSelectionRange,
  readArticleEditorSelectionState,
  setArticleEditorFindQuery,
  setArticleEditorImeSuppressed,
  setArticleEditorSelectionRange,
  stepArticleEditorFindMatch,
} from "./article-selection-state.ts";
import type { ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

export interface BuildArticleEditorHandleOptions {
  readonly editor: Editor | null;
  readonly mode: "rich" | "source";
  readonly flushMarkdownRef: React.RefObject<() => string>;
  readonly markdownEmitterRef: React.RefObject<ArticleMarkdownEmitter | null>;
  readonly sourceTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onSwitchMode: (nextMode: "rich" | "source") => void;
  readonly setShowToolbar: (next: boolean | ((prev: boolean) => boolean)) => void;
  readonly applyImeSuppressed: (
    suppressed: boolean,
    options?: ArticleImeSuppressionOptions,
  ) => void;
  readonly subscribeSelection: (listener: () => void) => () => void;
}

function getLiveRichEditor(mode: "rich" | "source", editor: Editor | null): Editor | null {
  if (mode !== "rich" || !editor || editor.isDestroyed) {
    return null;
  }
  return editor;
}

export function buildArticleEditorHandle({
  editor,
  mode,
  flushMarkdownRef,
  markdownEmitterRef,
  sourceTextareaRef,
  onSwitchMode,
  setShowToolbar,
  applyImeSuppressed,
  subscribeSelection,
}: BuildArticleEditorHandleOptions): ArticleEditorHandle {
  const focusEdge = (edge: "start" | "end"): void => {
    if (mode === "source") {
      const textarea = sourceTextareaRef.current;
      if (!textarea) return;
      textarea.focus();
      const pos = edge === "start" ? 0 : textarea.value.length;
      textarea.setSelectionRange(pos, pos);
      return;
    }
    const liveEditor = getLiveRichEditor(mode, editor);
    if (!liveEditor) return;
    const { state, view } = liveEditor;
    const targetSelection =
      edge === "start" ? Selection.atStart(state.doc) : Selection.atEnd(state.doc);
    view.dispatch(state.tr.setSelection(targetSelection).scrollIntoView());
    view.focus();
    if (typeof document !== "undefined" && document.activeElement !== view.dom) {
      view.dom.focus();
    }
  };

  return {
    focusStart: () => focusEdge("start"),
    focusEnd: () => focusEdge("end"),
    flushMarkdown: () => flushMarkdownRef.current(),
    hasPendingChanges: () => markdownEmitterRef.current?.isPending() ?? false,
    getMode: () => mode,
    setMode: onSwitchMode,
    toggleToolbar: () => {
      setShowToolbar((prev) => !prev);
      editor?.chain().focus().run();
    },
    replaceRangeWithWikilink: (range, target) => {
      const liveEditor = getLiveRichEditor(mode, editor);
      if (!liveEditor) return;
      const docSize = liveEditor.state.doc.content.size;
      const from = Math.max(0, Math.min(range.from, docSize));
      const to = Math.max(from, Math.min(range.to, docSize));
      const resolvedFrom = liveEditor.state.doc.resolve(from);
      const resolvedTo = liveEditor.state.doc.resolve(to);
      const sameTextblock =
        resolvedFrom.parent.isTextblock && resolvedFrom.sameParent(resolvedTo);
      liveEditor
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
    },
    replaceExactTextSingleTx: (params) =>
      applyExactTextRewriteSingleTx(getLiveRichEditor(mode, editor), params),
    executeCommand: (command, payload, options) => {
      const liveEditor = getLiveRichEditor(mode, editor);
      if (!liveEditor) {
        if (command === "focus") {
          focusEdge("end");
          return true;
        }
        if (command === "blur") {
          sourceTextareaRef.current?.blur();
          blurDocumentActiveElement();
          return true;
        }
        return false;
      }
      return executeArticleEditorCommand(liveEditor, command, payload, options);
    },
    getSelectionState: (isDirty = false) =>
      readArticleEditorSelectionState(getLiveRichEditor(mode, editor), isDirty),
    getSelectionRange: () => readArticleEditorSelectionRange(getLiveRichEditor(mode, editor)),
    setSelectionRange: (range) =>
      setArticleEditorSelectionRange(getLiveRichEditor(mode, editor), range),
    detectActiveTrigger: () => detectArticleEditorTrigger(getLiveRichEditor(mode, editor)),
    insertAtTrigger: (input) =>
      insertTextAtArticleEditorTrigger(getLiveRichEditor(mode, editor), input),
    setFindQuery: (query, options) =>
      setArticleEditorFindQuery(getLiveRichEditor(mode, editor), query, options),
    stepFindMatch: (direction) =>
      stepArticleEditorFindMatch(getLiveRichEditor(mode, editor), direction),
    clearFind: () => {
      clearArticleEditorFind(getLiveRichEditor(mode, editor));
    },
    setImeSuppressed: (suppressed, options) => {
      applyImeSuppressed(suppressed, options);
      const liveEditor = getLiveRichEditor(mode, editor);
      if (liveEditor) {
        setArticleEditorImeSuppressed(liveEditor, suppressed, options);
      } else if (suppressed) {
        sourceTextareaRef.current?.blur();
        blurDocumentActiveElement();
      }
    },
    subscribeSelectionChange: subscribeSelection,
  };
}
