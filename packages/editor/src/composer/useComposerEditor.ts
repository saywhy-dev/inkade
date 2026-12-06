"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, toastManager } from "@inkade/ui";
import {
  type Editor,
  type Extensions,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { BareUrlPastePayload } from "../core/extensions/index.ts";
import { createInkadeBaseExtensions } from "../core/extensions/create-base-extensions.ts";
import { normalizeExternalUrl } from "../core/url-utils.ts";
import {
  sanitizeSerializedMarkdown,
  unescapeTemplateMustaches,
} from "../markdown/code-mask.ts";
import {
  extractMentionedDocIds,
  InkadeDocMentionExtension,
} from "./DocMentionNode.tsx";
import type {
  RichMarkdownComposerHandle,
  RichMarkdownComposerProps,
} from "./RichMarkdownComposer.tsx";
import { useComposerTriggers } from "./useComposerTriggers.ts";

export function normalizeComposerMarkdown(raw: string, preserveMustaches: boolean): string {
  const sanitized = sanitizeSerializedMarkdown(raw);
  return preserveMustaches ? unescapeTemplateMustaches(sanitized) : sanitized;
}

export interface UseComposerEditorOptions {
  readonly props: RichMarkdownComposerProps;
  readonly composerRef: React.ForwardedRef<RichMarkdownComposerHandle>;
}

export function useComposerEditor({ props, composerRef }: UseComposerEditorOptions) {
  const {
    value,
    onChange,
    preset = "composer",
    placeholder,
    readOnly = false,
    docId,
    workspaceDocs = [],
    spaces = [],
    templates = [],
    prompts = [],
    onSubmit,
    onBlur,
    onCancel,
    onUploadFile,
    onUploadError,
    onIngestUrl,
    onFetchUrlTitle,
    onMentionedDocsChange,
    onOpenDocument,
    onOpenWikilink,
    preserveTemplateMustaches = true,
    autoFocus = false,
    ariaLabel,
    editorClassName,
  } = props;

  const { t } = useInkadeTranslation();
  const isInline = preset === "inline";
  const [bareUrlPrompt, setBareUrlPrompt] = useState<BareUrlPastePayload | null>(null);
  const [bareUrlBusy, setBareUrlBusy] = useState(false);
  const [linkEditOpen, setLinkEditOpen] = useState(false);
  const [linkEditValue, setLinkEditValue] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  const lastEmittedRef = useRef<string>(normalizeComposerMarkdown(value, preserveTemplateMustaches));
  const placeholderRef = useRef(placeholder ?? "");
  const editorRef = useRef<Editor | null>(null);
  const callbacksRef = useRef({
    readOnly,
    onChange,
    onSubmit,
    onBlur,
    onCancel,
    onUploadFile,
    onUploadError,
    onIngestUrl,
    onFetchUrlTitle,
    onMentionedDocsChange,
    onOpenDocument,
    onOpenWikilink,
    preserveTemplateMustaches,
    workspaceDocs,
  });

  useEffect(() => {
    placeholderRef.current = placeholder ?? "";
    callbacksRef.current = {
      readOnly,
      onChange,
      onSubmit,
      onBlur,
      onCancel,
      onUploadFile,
      onUploadError,
      onIngestUrl,
      onFetchUrlTitle,
      onMentionedDocsChange,
      onOpenDocument,
      onOpenWikilink,
      preserveTemplateMustaches,
      workspaceDocs,
    };
  });

  const triggers = useComposerTriggers({
    editorRef,
    docId,
    isInline,
    workspaceDocs,
    spaces,
    prompts,
    templates,
  });

  const triggersRef = useRef(triggers);
  useEffect(() => {
    triggersRef.current = triggers;
  });

  const insertUploadedFiles = useCallback(
    async (files: File[]): Promise<void> => {
      const upload = callbacksRef.current.onUploadFile;
      const activeEd = editorRef.current;
      if (!upload || !activeEd || activeEd.isDestroyed || callbacksRef.current.readOnly) return;

      for (const file of files) {
        if (!file.type.startsWith("image/")) continue;
        try {
          const uploaded = await upload(file);
          if (activeEd.isDestroyed) return;
          const safeUrl = normalizeExternalUrl(uploaded.url);
          if (!safeUrl) continue;
          const label = uploaded.filename.trim() || "image";
          activeEd.chain().focus().insertContent(`![${label}](${safeUrl}) `).run();
        } catch (err) {
          console.warn("[RichMarkdownComposer] Image upload failed:", err);
          callbacksRef.current.onUploadError?.(err, file);
          toastManager.add({
            title: err instanceof Error ? err.message : t("common.unknownError"),
            type: "error",
          });
        }
      }
    },
    [t],
  );

  const extensions = useMemo<Extensions>(
    () =>
      createInkadeBaseExtensions({
        preset: isInline ? "inline" : "composer",
        linkOnPaste: false,
        placeholder: () => placeholderRef.current,
        getSmartPasteOptions: () => ({
          readOnly: callbacksRef.current.readOnly,
          onUploadFiles: callbacksRef.current.onUploadFile
            ? (files) => {
                void insertUploadedFiles(files);
              }
            : undefined,
          onBareUrlPaste:
            callbacksRef.current.onFetchUrlTitle || callbacksRef.current.onIngestUrl
              ? (payload) => {
                  setBareUrlPrompt(payload);
                }
              : undefined,
        }),
        onOpenWikilink: (target, event) => callbacksRef.current.onOpenWikilink?.(target, event),
        extraExtensions: [
          InkadeDocMentionExtension.configure({
            onOpenDocument: (targetDocId: DocumentId) =>
              callbacksRef.current.onOpenDocument?.(targetDocId),
          }),
        ],
      }),
    [insertUploadedFiles, isInline],
  );

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: !readOnly,
      autofocus: autoFocus && typeof requestAnimationFrame === "function" ? "end" : false,
      extensions,
      content: value,
      contentType: "markdown",
      editorProps: {
        attributes: {
          class: cn(
            "inkade-composer-prose w-full outline-none focus:outline-none [overflow-wrap:anywhere]",
            "[&_p]:my-0.5 [&_a]:text-primary [&_a]:underline [&_code]:rounded [&_code]:bg-muted/80 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.88em] [&_mark]:rounded-sm [&_mark]:bg-amber-500/20 [&_mark]:px-0.5",
            !isInline &&
              "[&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:my-1 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:my-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:my-1 [&_h3]:text-sm [&_h3]:font-medium [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ul[data-type='taskList']]:list-none [&_ul[data-type='taskList']]:pl-1 [&_li[data-type='taskItem']]:flex [&_li[data-type='taskItem']]:items-start [&_li[data-type='taskItem']]:gap-2",
            editorClassName,
          ),
          "aria-label": ariaLabel || placeholder || t("editor.composerAria"),
        },
        handleKeyDown: (_view, event) => {
          if (event.isComposing || event.keyCode === 229) return false;
          const activeEd = editorRef.current;

          if (triggersRef.current.handleTriggerKeyDown(event)) {
            return true;
          }

          if (event.key === "Escape" && callbacksRef.current.onCancel) {
            event.preventDefault();
            callbacksRef.current.onCancel();
            return true;
          }

          const submitCb = callbacksRef.current.onSubmit;
          if (submitCb && activeEd && !activeEd.isDestroyed) {
            const shouldSubmitInline =
              isInline &&
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey;
            const shouldSubmitBlock =
              !isInline && event.key === "Enter" && (event.metaKey || event.ctrlKey);

            if (shouldSubmitInline || shouldSubmitBlock) {
              event.preventDefault();
              const markdown = normalizeComposerMarkdown(
                activeEd.getMarkdown(),
                callbacksRef.current.preserveTemplateMustaches,
              );
              const mentionedDocIds = extractMentionedDocIds(
                activeEd,
                callbacksRef.current.workspaceDocs,
              );
              submitCb({ markdown, mentionedDocIds });
              return true;
            }
          }
          return false;
        },
      },
      onUpdate({ editor: activeEditor }) {
        triggersRef.current.syncTriggerFromEditor(activeEditor);
        const md = normalizeComposerMarkdown(
          activeEditor.getMarkdown(),
          callbacksRef.current.preserveTemplateMustaches,
        );
        lastEmittedRef.current = md;
        callbacksRef.current.onChange(md);
        callbacksRef.current.onMentionedDocsChange?.(
          extractMentionedDocIds(activeEditor, callbacksRef.current.workspaceDocs),
        );
      },
      onSelectionUpdate({ editor: activeEditor }) {
        triggersRef.current.syncTriggerFromEditor(activeEditor);
        if (activeEditor.state.selection.empty) {
          setLinkEditOpen(false);
          setLinkError(null);
        }
      },
      onBlur({ editor: activeEditor }) {
        const blurCb = callbacksRef.current.onBlur;
        if (!blurCb || activeEditor.isDestroyed) return;
        const markdown = normalizeComposerMarkdown(
          activeEditor.getMarkdown(),
          callbacksRef.current.preserveTemplateMustaches,
        );
        const mentionedDocIds = extractMentionedDocIds(
          activeEditor,
          callbacksRef.current.workspaceDocs,
        );
        blurCb({ markdown, mentionedDocIds });
      },
    },
    [extensions, isInline],
  );

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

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
    editor.commands.setContent(value, { contentType: "markdown", emitUpdate: false });
    callbacksRef.current.onMentionedDocsChange?.(
      extractMentionedDocIds(editor, callbacksRef.current.workspaceDocs),
    );
  }, [editor, preserveTemplateMustaches, value]);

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
        editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: false });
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
    [editor],
  );

  const editorState = useEditorState({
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

  const handleFetchTitleAction = async (): Promise<void> => {
    if (!bareUrlPrompt || !onFetchUrlTitle || !editor || editor.isDestroyed || readOnly) return;
    setBareUrlBusy(true);
    try {
      const res = await onFetchUrlTitle(bareUrlPrompt.url);
      const cleanTitle = res?.title.trim();
      if (cleanTitle && !editor.isDestroyed) {
        const docSize = editor.state.doc.content.size;
        const safeFrom = Math.max(0, Math.min(bareUrlPrompt.from, docSize));
        const safeTo = Math.max(safeFrom, Math.min(bareUrlPrompt.to, docSize));
        const textAtRange = editor.state.doc.textBetween(safeFrom, safeTo, "");
        if (textAtRange === bareUrlPrompt.url) {
          editor
            .chain()
            .focus()
            .deleteRange({ from: safeFrom, to: safeTo })
            .insertContent({
              type: "text",
              text: cleanTitle,
              marks: [{ type: "link", attrs: { href: bareUrlPrompt.url } }],
            })
            .run();
        }
      }
    } catch (err) {
      console.warn("[RichMarkdownComposer] Failed to fetch URL bookmark title:", err);
      toastManager.add({
        title: err instanceof Error ? err.message : t("common.unknownError"),
        type: "error",
      });
    } finally {
      setBareUrlBusy(false);
      setBareUrlPrompt(null);
    }
  };

  const handleIngestUrlAction = async (): Promise<void> => {
    if (!bareUrlPrompt || !onIngestUrl || readOnly) return;
    setBareUrlBusy(true);
    try {
      await onIngestUrl(bareUrlPrompt.url);
    } catch (err) {
      console.warn("[RichMarkdownComposer] Failed to ingest URL:", err);
      toastManager.add({
        title: err instanceof Error ? err.message : t("common.unknownError"),
        type: "error",
      });
    } finally {
      setBareUrlBusy(false);
      setBareUrlPrompt(null);
    }
  };

  const handleApplyInlineLink = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!editor || editor.isDestroyed || readOnly) return;
    const trimmed = linkEditValue.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkError(null);
      setLinkEditOpen(false);
      return;
    }
    const safeUrl = normalizeExternalUrl(trimmed);
    if (!safeUrl) {
      setLinkError(t("validation.urlInvalid"));
      return;
    }
    editor.chain().focus().setLink({ href: safeUrl }).run();
    setLinkError(null);
    setLinkEditOpen(false);
  };

  return {
    editor,
    editorState,
    callbacksRef,
    bareUrlPrompt,
    setBareUrlPrompt,
    bareUrlBusy,
    linkEditOpen,
    setLinkEditOpen,
    linkEditValue,
    setLinkEditValue,
    linkError,
    setLinkError,
    triggers,
    handleFetchTitleAction,
    handleIngestUrlAction,
    handleApplyInlineLink,
  };
}
