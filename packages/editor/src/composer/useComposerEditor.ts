"use client";

import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, inkadeNotifier } from "@inkade/ui";
import Image from "@tiptap/extension-image";
import { type Editor, type Extensions, useEditor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useMemo } from "react";
import { createInkadeBaseExtensions } from "../core/extensions/create-base-extensions.ts";
import { sanitizeMarkdownRawHtml } from "../core/html-sanitize.ts";
import { normalizeExternalUrl, normalizeImageUrl } from "../core/url-utils.ts";
import {
  extractMentionedDocIds,
  InkadeDocMentionExtension,
} from "./DocMentionNode.tsx";
import type {
  RichMarkdownComposerHandle,
  RichMarkdownComposerProps,
} from "./RichMarkdownComposer.tsx";
import { useComposerLinkActions } from "./useComposerLinkActions.ts";
import {
  type ComposerCallbacksSnapshot,
  normalizeComposerMarkdown,
  useComposerHandlerRefs,
  useComposerInstanceSync,
  useComposerSelectionState,
} from "./useComposerSync.ts";
import { useComposerTriggers } from "./useComposerTriggers.ts";

export interface UseComposerEditorOptions {
  readonly props: RichMarkdownComposerProps;
  readonly composerRef: React.ForwardedRef<RichMarkdownComposerHandle>;
}

function buildComposerEditorClassName(isInline: boolean, editorClassName?: string): string {
  return cn(
    "inkade-composer-prose w-full outline-none focus:outline-none",
    "[&_a]:text-primary [&_a]:underline [&_code]:rounded [&_code]:bg-muted/80 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.88em] [&_mark]:rounded-sm [&_mark]:bg-amber-500/20 [&_mark]:px-0.5",
    !isInline &&
      "[&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:my-1 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:my-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:my-1 [&_h3]:text-sm [&_h3]:font-medium",
    editorClassName,
  );
}

interface BuildEditorConfigParams {
  readonly id?: string | undefined;
  readonly value: string;
  readonly readOnly: boolean;
  readonly autoFocus: boolean;
  readonly isInline: boolean;
  readonly composerAriaLabelAttr: string;
  readonly composerEditorClassName: string;
  readonly extensions: Extensions;
  readonly editorRef: React.RefObject<Editor | null>;
  readonly lastEmittedRef: React.MutableRefObject<string>;
  readonly callbacksRef: React.RefObject<ComposerCallbacksSnapshot>;
  readonly triggersRef: React.RefObject<ReturnType<typeof useComposerTriggers> | null>;
  readonly setLinkEditOpen: (open: boolean) => void;
  readonly setLinkError: (error: string | null) => void;
}

function buildComposerEditorConfig(params: BuildEditorConfigParams) {
  const {
    id, value, readOnly, autoFocus, isInline, composerAriaLabelAttr,
    composerEditorClassName, extensions, editorRef, lastEmittedRef,
    callbacksRef, triggersRef, setLinkEditOpen, setLinkError,
  } = params;
  const autofocus: "end" | false =
    autoFocus && typeof requestAnimationFrame === "function" ? "end" : false;
  return {
    immediatelyRender: false,
    editable: !readOnly,
    autofocus,
    extensions,
    content: sanitizeMarkdownRawHtml(value),
    contentType: "markdown" as const,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        class: composerEditorClassName,
        "aria-label": composerAriaLabelAttr,
      },
      handleKeyDown: (_view: unknown, event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return false;
        const activeEd = editorRef.current;
        if (triggersRef.current?.handleTriggerKeyDown(event)) return true;
        if (event.key === "Escape" && callbacksRef.current.onCancel) {
          event.preventDefault();
          callbacksRef.current.onCancel();
          return true;
        }
        const submitCb = callbacksRef.current.onSubmit;
        if (submitCb && activeEd && !activeEd.isDestroyed) {
          const submitInline = isInline && event.key === "Enter" && !event.shiftKey && !event.altKey;
          const submitBlock = !isInline && event.key === "Enter" && (event.metaKey || event.ctrlKey);
          if (submitInline || submitBlock) {
            event.preventDefault();
            const markdown = normalizeComposerMarkdown(
              activeEd.getMarkdown(),
              callbacksRef.current.preserveTemplateMustaches,
            );
            const mentionedDocIds = extractMentionedDocIds(activeEd, callbacksRef.current.workspaceDocs);
            submitCb({ markdown, mentionedDocIds });
            return true;
          }
        }
        return false;
      },
      handleDOMEvents: {
        compositionend: () => {
          const activeEd = editorRef.current;
          if (activeEd && !activeEd.isDestroyed) {
            requestAnimationFrame(() => triggersRef.current?.syncTriggerFromEditor(activeEd));
          }
          return false;
        },
      },
    },
    onUpdate({ editor: activeEditor }: { editor: Editor }) {
      triggersRef.current?.syncTriggerFromEditor(activeEditor);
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
    onSelectionUpdate({ editor: activeEditor }: { editor: Editor }) {
      triggersRef.current?.syncTriggerFromEditor(activeEditor);
      if (activeEditor.state.selection.empty) {
        setLinkEditOpen(false);
        setLinkError(null);
      }
    },
    onBlur({ editor: activeEditor, event }: { editor: Editor; event: FocusEvent }) {
      const nextTarget = event.relatedTarget;
      if (
        nextTarget instanceof Element &&
        nextTarget.closest('[data-slot="composer-selection-toolbar"]')
      ) {
        return;
      }
      const blurCb = callbacksRef.current.onBlur;
      if (!blurCb || activeEditor.isDestroyed) return;
      const markdown = normalizeComposerMarkdown(
        activeEditor.getMarkdown(),
        callbacksRef.current.preserveTemplateMustaches,
      );
      const mentionedDocIds = extractMentionedDocIds(activeEditor, callbacksRef.current.workspaceDocs);
      blurCb({ markdown, mentionedDocIds });
    },
  };
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

function isImageUploadFile(file: File, filename: string): boolean {
  return file.type.toLowerCase().startsWith("image/") || IMAGE_FILE_EXT_RE.test(filename);
}

async function uploadAndInsertComposerFiles(params: {
  readonly files: readonly File[];
  readonly callbacksRef: React.RefObject<ComposerCallbacksSnapshot>;
  readonly editorRef: React.MutableRefObject<Editor | null>;
  readonly fallbackErrorMessage: string;
}): Promise<void> {
  const { files, callbacksRef, editorRef, fallbackErrorMessage } = params;
  const upload = callbacksRef.current.onUploadFile;
  const activeEd = editorRef.current;
  if (!upload || !activeEd || activeEd.isDestroyed || callbacksRef.current.readOnly) return;
  for (const file of files) {
    try {
      const uploaded = await upload(file);
      if (activeEd.isDestroyed) return;
      const safeUrl = normalizeExternalUrl(uploaded.url);
      if (!safeUrl) continue;
      const resolvedName = uploaded.filename.trim() || file.name.trim();
      const content =
        isImageUploadFile(file, resolvedName) && activeEd.schema.nodes.image
          ? [{ type: "image", attrs: { src: safeUrl, alt: resolvedName || "image" } }, { type: "text", text: " " }]
          : [
              { type: "text", text: resolvedName || "attachment", marks: [{ type: "link", attrs: { href: safeUrl } }] },
              { type: "text", text: " " },
            ];
      activeEd.chain().focus().insertContent(content).run();
    } catch (err) {
      console.warn("[RichMarkdownComposer] File upload failed:", err);
      callbacksRef.current.onUploadError?.(err, file);
      inkadeNotifier.error(fallbackErrorMessage, err);
    }
  }
}

export function useComposerEditor({ props, composerRef }: UseComposerEditorOptions) {
  const {
    id, value, onChange, preset = "composer", placeholder, readOnly = false, docId,
    workspaceDocs = [], spaces = [], templates = [], prompts = [], onSubmit, onBlur, onCancel,
    onUploadFile, onUploadError, onIngestUrl, onFetchUrlTitle, onMentionedDocsChange,
    onOpenDocument, onOpenWikilink, preserveTemplateMustaches = true, autoFocus = false,
    ariaLabel, editorClassName,
  } = props;

  const { t } = useInkadeTranslation();
  const isInline = preset === "inline";
  const { lastEmittedRef, placeholderRef, editorRef, callbacksRef, triggersRef } = useComposerHandlerRefs({
    initialValue: value,
    placeholder: placeholder ?? "",
    callbacks: {
      readOnly, onChange, onSubmit, onBlur, onCancel, onUploadFile, onUploadError,
      onIngestUrl, onFetchUrlTitle, onMentionedDocsChange, onOpenDocument, onOpenWikilink,
      preserveTemplateMustaches, workspaceDocs,
    },
  });
  const triggers = useComposerTriggers({
    editorRef, docId, isInline, workspaceDocs, spaces, prompts, templates,
  });
  const linkActions = useComposerLinkActions({
    editorRef, readOnly, onFetchUrlTitle, onIngestUrl,
  });
  const { setBareUrlPrompt, setLinkEditOpen, setLinkError } = linkActions;

  const insertUploadedFiles = useCallback(
    (files: File[]) =>
      uploadAndInsertComposerFiles({
        files,
        callbacksRef,
        editorRef,
        fallbackErrorMessage: t("editor.composerFileUploadFailed"),
      }),
    [callbacksRef, editorRef, t],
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
          ...(isInline
            ? []
            : [
                Image.extend({
                  addAttributes() {
                    return {
                      ...this.parent?.(),
                      src: {
                        default: "",
                        parseHTML: (el) => normalizeImageUrl(el.getAttribute("src") ?? "") ?? "",
                        renderHTML: (attrs) => {
                          const safe = normalizeImageUrl(String(attrs.src ?? ""));
                          return safe ? { src: safe } : {};
                        },
                      },
                    };
                  },
                }).configure({ inline: true, allowBase64: true }),
              ]),
          InkadeDocMentionExtension.configure({
            onOpenDocument: (targetDocId: DocumentId) =>
              callbacksRef.current.onOpenDocument?.(targetDocId),
          }),
        ],
      }),
    [callbacksRef, insertUploadedFiles, isInline, placeholderRef, setBareUrlPrompt],
  );

  const composerEditorClassName = useMemo(
    () => buildComposerEditorClassName(isInline, editorClassName),
    [editorClassName, isInline],
  );
  const composerAriaLabelAttr = ariaLabel || placeholder || t("editor.composerAria");

  const editor = useEditor(
    buildComposerEditorConfig({
      id, value, readOnly, autoFocus, isInline, composerAriaLabelAttr, composerEditorClassName,
      extensions, editorRef, lastEmittedRef, callbacksRef, triggersRef, setLinkEditOpen, setLinkError,
    }),
    [extensions, isInline],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const prevProps = editor.options.editorProps;
    const prevAttrs =
      typeof prevProps.attributes === "function" ? undefined : prevProps.attributes;
    if (
      prevAttrs?.class === composerEditorClassName &&
      prevAttrs?.id === id &&
      prevAttrs?.["aria-label"] === composerAriaLabelAttr
    ) {
      return;
    }
    const nextAttrs: Record<string, string> = {
      ...(prevAttrs as Record<string, string> | undefined),
      class: composerEditorClassName,
      "aria-label": composerAriaLabelAttr,
    };
    if (id) nextAttrs.id = id;
    else delete nextAttrs.id;
    editor.setOptions({
      editorProps: {
        ...prevProps,
        attributes: nextAttrs,
      },
    });
  }, [composerAriaLabelAttr, composerEditorClassName, editor, id]);

  useComposerInstanceSync({
    editor, composerRef, triggers, value, readOnly, preserveTemplateMustaches,
    editorRef, lastEmittedRef, callbacksRef, triggersRef, setBareUrlPrompt,
  });

  const editorState = useComposerSelectionState(editor);

  return {
    editor,
    editorState,
    callbacksRef,
    ...linkActions,
    triggers,
  };
}
