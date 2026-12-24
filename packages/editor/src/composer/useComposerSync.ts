"use client";

import { sanitizeSerializedMarkdown, unescapeTemplateMustaches } from "@inkade/core/pure";
import { type Editor, useEditorState } from "@tiptap/react";
import type React from "react";
import { useEffect, useImperativeHandle, useRef } from "react";
import type { BareUrlPastePayload } from "../core/extensions/index.ts";
import { sanitizeMarkdownRawHtml } from "../core/html-sanitize.ts";
import { extractMentionedDocIds } from "./DocMentionNode.tsx";
import type {
  RichMarkdownComposerHandle,
  RichMarkdownComposerProps,
} from "./RichMarkdownComposer.tsx";
import type { useComposerTriggers } from "./useComposerTriggers.ts";

export function normalizeComposerMarkdown(raw: string, preserveMustaches: boolean): string {
  const sanitized = sanitizeSerializedMarkdown(raw);
  return preserveMustaches ? unescapeTemplateMustaches(sanitized) : sanitized;
}

export interface ComposerCallbacksSnapshot {
  readonly readOnly: boolean;
  readonly onChange: RichMarkdownComposerProps["onChange"];
  readonly onSubmit: RichMarkdownComposerProps["onSubmit"];
  readonly onBlur: RichMarkdownComposerProps["onBlur"];
  readonly onCancel: RichMarkdownComposerProps["onCancel"];
  readonly onUploadFile: RichMarkdownComposerProps["onUploadFile"];
  readonly onUploadError: RichMarkdownComposerProps["onUploadError"];
  readonly onIngestUrl: RichMarkdownComposerProps["onIngestUrl"];
  readonly onFetchUrlTitle: RichMarkdownComposerProps["onFetchUrlTitle"];
  readonly onMentionedDocsChange: RichMarkdownComposerProps["onMentionedDocsChange"];
  readonly onOpenDocument: RichMarkdownComposerProps["onOpenDocument"];
  readonly onOpenWikilink: RichMarkdownComposerProps["onOpenWikilink"];
  readonly preserveTemplateMustaches: boolean;
  readonly workspaceDocs: NonNullable<RichMarkdownComposerProps["workspaceDocs"]>;
}

/**
 * Holds stable mutable refs for ProseMirror event handlers without triggering render-time ref writes.
 */
export function useComposerHandlerRefs(params: {
  readonly initialValue: string;
  readonly placeholder: string;
  readonly callbacks: ComposerCallbacksSnapshot;
}) {
  const lastEmittedRef = useRef<string>(
    normalizeComposerMarkdown(params.initialValue, params.callbacks.preserveTemplateMustaches),
  );
  const placeholderRef = useRef(params.placeholder);
  const editorRef = useRef<Editor | null>(null);
  const callbacksRef = useRef<ComposerCallbacksSnapshot>(params.callbacks);
  const triggersRef = useRef<ReturnType<typeof useComposerTriggers> | null>(null);

  useEffect(() => {
    placeholderRef.current = params.placeholder;
    callbacksRef.current = params.callbacks;
  });

  return { lastEmittedRef, placeholderRef, editorRef, callbacksRef, triggersRef };
}

/**
 * Keeps the TipTap editor synced with external `value` / `readOnly` props, exposes the
 * imperative `RichMarkdownComposerHandle`, and mirrors live triggers ref updates.
 */
export function useComposerInstanceSync(params: {
  readonly editor: Editor | null;
  readonly composerRef: React.ForwardedRef<RichMarkdownComposerHandle>;
  readonly triggers: ReturnType<typeof useComposerTriggers>;
  readonly value: string;
  readonly readOnly: boolean;
  readonly preserveTemplateMustaches: boolean;
  readonly editorRef: React.MutableRefObject<Editor | null>;
  readonly lastEmittedRef: React.MutableRefObject<string>;
  readonly callbacksRef: React.RefObject<ComposerCallbacksSnapshot>;
  readonly triggersRef: React.MutableRefObject<ReturnType<typeof useComposerTriggers> | null>;
  readonly setBareUrlPrompt: React.Dispatch<React.SetStateAction<BareUrlPastePayload | null>>;
}): void {
  const {
    editor,
    composerRef,
    triggers,
    value,
    readOnly,
    preserveTemplateMustaches,
    editorRef,
    lastEmittedRef,
    callbacksRef,
    triggersRef,
    setBareUrlPrompt,
  } = params;

  useEffect(() => {
    triggersRef.current = triggers;
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor, editorRef]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.isEditable !== !readOnly) {
      editor.setEditable(!readOnly);
    }
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const normalizedProp = normalizeComposerMarkdown(value, preserveTemplateMustaches);
    if (normalizedProp === lastEmittedRef.current) return;
    const currentNormalized = normalizeComposerMarkdown(
      editor.getMarkdown(),
      preserveTemplateMustaches,
    );
    if (normalizedProp === currentNormalized) {
      lastEmittedRef.current = normalizedProp;
      return;
    }
    lastEmittedRef.current = normalizedProp;
    editor.commands.setContent(sanitizeMarkdownRawHtml(value), {
      contentType: "markdown",
      emitUpdate: false,
    });
    callbacksRef.current.onMentionedDocsChange?.(
      extractMentionedDocIds(editor, callbacksRef.current.workspaceDocs),
    );
  }, [callbacksRef, editor, lastEmittedRef, preserveTemplateMustaches, value]);

  useImperativeHandle(
    composerRef,
    () => ({
      focus: () => {
        editor?.chain().focus("end").run();
      },
      clear: () => {
        if (!editor || editor.isDestroyed) return;
        lastEmittedRef.current = "";
        editor.commands.clearContent(false);
        setBareUrlPrompt(null);
        callbacksRef.current.onChange("");
        callbacksRef.current.onMentionedDocsChange?.([]);
      },
      flushMarkdown: () => {
        if (!editor || editor.isDestroyed) return lastEmittedRef.current;
        return normalizeComposerMarkdown(
          editor.getMarkdown(),
          callbacksRef.current.preserveTemplateMustaches,
        );
      },
      setContent: (markdown: string) => {
        if (!editor || editor.isDestroyed) return;
        lastEmittedRef.current = normalizeComposerMarkdown(
          markdown,
          callbacksRef.current.preserveTemplateMustaches,
        );
        editor.commands.setContent(sanitizeMarkdownRawHtml(markdown), {
          contentType: "markdown",
          emitUpdate: false,
        });
        callbacksRef.current.onMentionedDocsChange?.(
          extractMentionedDocIds(editor, callbacksRef.current.workspaceDocs),
        );
      },
      insertText: (text: string) => {
        editor?.chain().focus().insertContent(text).run();
      },
      getMentionedDocIds: () =>
        extractMentionedDocIds(editor, callbacksRef.current.workspaceDocs),
    }),
    [callbacksRef, editor, lastEmittedRef, setBareUrlPrompt],
  );
}

export function useComposerSelectionState(editor: Editor | null) {
  return useEditorState({
    editor,
    selector: (ctx) => {
      if (!ctx.editor) {
        return {
          hasSelection: false,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          code: false,
          highlight: false,
          link: false,
          linkHref: "",
        };
      }
      const { empty } = ctx.editor.state.selection;
      return {
        hasSelection: !empty && ctx.editor.isFocused,
        bold: ctx.editor.isActive("bold"),
        italic: ctx.editor.isActive("italic"),
        underline: ctx.editor.isActive("underline"),
        strike: ctx.editor.isActive("strike"),
        code: ctx.editor.isActive("code"),
        highlight: ctx.editor.isActive("inkadeHighlight"),
        link: ctx.editor.isActive("link"),
        linkHref: String(ctx.editor.getAttributes("link").href ?? ""),
      };
    },
  });
}
