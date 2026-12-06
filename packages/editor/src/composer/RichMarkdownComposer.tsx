"use client";

import {
  asDocumentId,
  formatDocumentWikilinkTarget,
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  EditorPopoverSurface,
  GlideHighlight,
  Heading1Icon,
  Input,
  Kbd,
} from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { HighlighterIcon } from "@solar-icons/react/linear/highlighter";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, type Extensions, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  EditorSurfaceContext,
  type EditorWorkspaceDocSummary,
} from "../article/context.tsx";
import { InkadeHighlightMark } from "../article/extensions/highlight.ts";
import { InkadeTaskItem } from "../article/extensions/task-item.ts";
import { InkadeWikilinkExtension } from "../article/extensions/wikilink.ts";
import {
  computeMentionDateCandidates,
  detectEditorTrigger,
  normalizeExternalUrl,
  sanitizeSerializedMarkdown,
  unescapeTemplateMustaches,
} from "../article/markdown-utils.ts";
import { INLINE_MARK_ACTIONS } from "../article/menus/formatting-actions.ts";
import type { TriggerMatch } from "../article/types.ts";
import { FloatingTriggerMenu, toDomRect } from "../core/FloatingTriggerMenu.tsx";
import { SelectionActionBar } from "../core/SelectionActionBar.tsx";
import { DocumentHoverPreviewCard } from "../render/DocumentHoverPreviewCard.tsx";
import {
  extractMentionedDocIds,
  InkadeDocMentionExtension,
} from "./DocMentionNode.tsx";
import {
  createInkadeSmartPasteExtension,
  type BareUrlPastePayload,
} from "./InkadeSmartPasteExtension.ts";

export interface ComposerPromptItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly contentMarkdown: string;
}

export interface ComposerTemplateItem {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly contentMarkdown?: string | undefined;
}

export interface RichMarkdownComposerHandle {
  readonly focus: () => void;
  readonly clear: () => void;
  readonly flushMarkdown: () => string;
  readonly setContent: (markdown: string) => void;
  readonly insertText: (text: string) => void;
  readonly getMentionedDocIds: () => string[];
}

export interface RichMarkdownComposerProps {
  readonly value: string;
  readonly onChange: (markdown: string) => void;
  readonly preset?: "composer" | "inline" | undefined;
  readonly placeholder?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly docId?: string | undefined;
  readonly workspaceDocs?: readonly EditorWorkspaceDocSummary[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly templates?: readonly ComposerTemplateItem[] | undefined;
  readonly prompts?: readonly ComposerPromptItem[] | undefined;
  readonly onSubmit?: ((payload: { readonly markdown: string; readonly mentionedDocIds: string[] }) => void) | undefined;
  readonly onBlur?: ((payload: { readonly markdown: string; readonly mentionedDocIds: string[] }) => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly onUploadFile?: ((file: File) => Promise<{ readonly url: string; readonly filename: string }>) | undefined;
  readonly onIngestUrl?: ((url: string) => Promise<{ readonly title?: string | undefined; readonly docId?: string | undefined } | void>) | undefined;
  readonly onFetchUrlTitle?: ((url: string) => Promise<{ readonly title: string } | null>) | undefined;
  readonly onMentionedDocsChange?: ((docIds: string[]) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: React.MouseEvent) => void) | undefined;
  readonly preserveTemplateMustaches?: boolean | undefined;
  readonly showFooterHint?: boolean | undefined;
  readonly minRows?: number | undefined;
  readonly maxHeightClassName?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly variant?: "bordered" | "borderless" | undefined;
  readonly className?: string | undefined;
  readonly surfaceClassName?: string | undefined;
  readonly editorClassName?: string | undefined;
}

type ComposerTriggerItem =
  | {
      readonly itemKind: "doc";
      readonly id: string;
      readonly doc: EditorWorkspaceDocSummary;
      readonly mode: "mention" | "wikilink";
    }
  | {
      readonly itemKind: "date";
      readonly id: string;
      readonly isoDate: string;
      readonly label: string;
      readonly keywords: string;
    }
  | {
      readonly itemKind: "slash-block";
      readonly id: "todo" | "h2" | "quote" | "highlight";
      readonly label: string;
      readonly shortcut: string;
    }
  | {
      readonly itemKind: "slash-snippet";
      readonly id: string;
      readonly label: string;
      readonly description?: string | undefined;
      readonly contentMarkdown: string;
    };

function normalizeComposerMarkdown(raw: string, preserveMustaches: boolean): string {
  const sanitized = sanitizeSerializedMarkdown(raw);
  return preserveMustaches ? unescapeTemplateMustaches(sanitized) : sanitized;
}

function triggersEqual(a: TriggerMatch | null, b: TriggerMatch | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.query === b.query &&
    a.rangeFrom === b.rangeFrom &&
    a.rangeTo === b.rangeTo
  );
}

/**
 * Shared modular TipTap Markdown composer (`@inkade/editor/composer`) replacing bare `<Textarea>`
 * surfaces across Quick Capture, Task Notes, AI Chat/Ask, Templates, Marginalia, and Speaker Notes.
 * Never statically imports `mermaid`, `shiki`, `katex`, or `@inkade/sdk`.
 */
export const RichMarkdownComposer = forwardRef<
  RichMarkdownComposerHandle,
  RichMarkdownComposerProps
>(function RichMarkdownComposer(
  {
    value,
    onChange,
    preset = "composer",
    placeholder,
    readOnly = false,
    autoFocus = false,
    docId,
    workspaceDocs = [],
    spaces = [],
    templates = [],
    prompts = [],
    onSubmit,
    onBlur,
    onCancel,
    onUploadFile,
    onIngestUrl,
    onFetchUrlTitle,
    onMentionedDocsChange,
    onOpenDocument,
    onOpenWikilink,
    preserveTemplateMustaches = true,
    showFooterHint = false,
    minRows,
    maxHeightClassName,
    ariaLabel,
    testId,
    variant = "bordered",
    className,
    surfaceClassName,
    editorClassName,
  },
  ref,
): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isInline = preset === "inline";
  const resolvedMinHeight =
    minRows && minRows > 0
      ? `${Math.max(isInline ? 2.25 : 4, minRows * 1.45)}rem`
      : isInline
        ? "2.5rem"
        : "5.5rem";

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const triggerMatchRef = useRef<TriggerMatch | null>(null);
  const [triggerMatch, setTriggerMatch] = useState<TriggerMatch | null>(null);
  const [triggerSelectedIdx, setTriggerSelectedIdx] = useState(0);
  const [bareUrlPrompt, setBareUrlPrompt] = useState<BareUrlPastePayload | null>(null);
  const [bareUrlBusy, setBareUrlBusy] = useState(false);
  const [linkEditOpen, setLinkEditOpen] = useState(false);
  const [linkEditValue, setLinkEditValue] = useState("");
  const lastEmittedRef = useRef<string>(value);
  const placeholderRef = useRef(placeholder ?? "");
  placeholderRef.current = placeholder ?? "";

  const callbacksRef = useRef({
    readOnly,
    onChange,
    onSubmit,
    onBlur,
    onCancel,
    onUploadFile,
    onIngestUrl,
    onFetchUrlTitle,
    onMentionedDocsChange,
    onOpenDocument,
    onOpenWikilink,
    preserveTemplateMustaches,
    workspaceDocs,
  });
  callbacksRef.current = {
    readOnly,
    onChange,
    onSubmit,
    onBlur,
    onCancel,
    onUploadFile,
    onIngestUrl,
    onFetchUrlTitle,
    onMentionedDocsChange,
    onOpenDocument,
    onOpenWikilink,
    preserveTemplateMustaches,
    workspaceDocs,
  };

  const triggerRuntimeRef = useRef<{
    match: TriggerMatch | null;
    itemsCount: number;
    selectedIdx: number;
    onSelect: (idx: number) => void;
  }>({
    match: null,
    itemsCount: 0,
    selectedIdx: 0,
    onSelect: () => {},
  });

  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  const insertUploadedFiles = useCallback(async (files: File[]): Promise<void> => {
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
        activeEd
          .chain()
          .focus()
          .insertContent(`![${label}](${safeUrl}) `)
          .run();
      } catch {
        // Upload failures stay non-fatal for the inline composer.
      }
    }
  }, []);

  const syncTriggerState = useCallback(
    (activeEditor: NonNullable<ReturnType<typeof useEditor>>): void => {
      if (!activeEditor.isEditable) {
        if (triggerMatchRef.current !== null) {
          triggerMatchRef.current = null;
          setTriggerMatch(null);
        }
        return;
      }
      const { from, empty, $from } = activeEditor.state.selection;
      let next: TriggerMatch | null = null;
      if (empty && $from.parent.isTextblock && $from.parent.type.name !== "codeBlock") {
        const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
        next = detectEditorTrigger(textBefore, from);
        if (next && next.kind === "blockref") {
          next = null;
        }
      }
      if (!triggersEqual(triggerMatchRef.current, next)) {
        triggerMatchRef.current = next;
        setTriggerMatch(next);
        setTriggerSelectedIdx(0);
      }
    },
    [],
  );

  const extensions = useMemo<Extensions>(() => {
    const base: Extensions = [
      StarterKit.configure({
        link: false,
        codeBlock: false,
        ...(isInline
          ? {
              heading: false,
              blockquote: false,
              bulletList: false,
              orderedList: false,
              horizontalRule: false,
            }
          : {}),
      }),
      createInkadeSmartPasteExtension({
        getOptions: () => ({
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
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: false,
      }),
      Placeholder.configure({
        showOnlyCurrent: true,
        includeChildren: false,
        placeholder: () => placeholderRef.current,
      }),
      InkadeHighlightMark,
      InkadeWikilinkExtension.configure({
        onOpenWikilink: (target, event) => callbacksRef.current.onOpenWikilink?.(target, event),
      }),
      InkadeDocMentionExtension.configure({
        onOpenDocument: (targetDocId) =>
          callbacksRef.current.onOpenDocument?.(targetDocId),
      }),
      Markdown,
    ];

    if (!isInline) {
      base.push(
        TaskList,
        InkadeTaskItem.configure({
          nested: true,
          HTMLAttributes: { "data-type": "taskItem" },
        }),
      );
    }

    return base;
  }, [insertUploadedFiles, isInline]);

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

          const runtime = triggerRuntimeRef.current;
          if (runtime.match) {
            if (event.key === "Escape") {
              event.preventDefault();
              triggerMatchRef.current = null;
              setTriggerMatch(null);
              return true;
            }
            if (runtime.itemsCount > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setTriggerSelectedIdx((i) => (i + 1) % runtime.itemsCount);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setTriggerSelectedIdx((i) => (i - 1 + runtime.itemsCount) % runtime.itemsCount);
                return true;
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                runtime.onSelect(runtime.selectedIdx);
                return true;
              }
            }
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
        syncTriggerState(activeEditor);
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
        syncTriggerState(activeEditor);
        if (activeEditor.state.selection.empty) {
          setLinkEditOpen(false);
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

  editorRef.current = editor;

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.isEditable !== !readOnly) {
      editor.setEditable(!readOnly);
    }
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(value, { contentType: "markdown", emitUpdate: false });
    callbacksRef.current.onMentionedDocsChange?.(
      extractMentionedDocIds(editor, callbacksRef.current.workspaceDocs),
    );
  }, [editor, value]);

  useImperativeHandle(
    ref,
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
        lastEmittedRef.current = markdown;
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

  const untitledFallback = t("common.untitled");

  const triggerItems = useMemo<readonly ComposerTriggerItem[]>(() => {
    if (!triggerMatch) return [];
    const q = triggerMatch.query.trim().toLowerCase();

    if (triggerMatch.kind === "mention" || triggerMatch.kind === "wikilink") {
      const matchedDocs: ComposerTriggerItem[] = workspaceDocs
        .filter((d) => {
          if (docId && d.id === docId) return false;
          if (!q) return true;
          const display = resolveDocumentDisplayTitle(d, untitledFallback).toLowerCase();
          return (
            display.includes(q) ||
            d.slug.toLowerCase().includes(q) ||
            (d.tags?.some((tag) => tag.toLowerCase().includes(q)) ?? false)
          );
        })
        .slice(0, 8)
        .map((doc) => ({
          itemKind: "doc",
          id: doc.id,
          doc,
          mode: triggerMatch.kind === "mention" ? "mention" : "wikilink",
        }));

      if (triggerMatch.kind === "wikilink") {
        return matchedDocs;
      }

      const dateItems: ComposerTriggerItem[] = computeMentionDateCandidates()
        .map((entry) => {
          if (entry.id === "date-today") {
            return {
              itemKind: "date" as const,
              id: entry.id,
              isoDate: entry.isoDate,
              label: t("editor.mentionDateToday", { date: entry.isoDate }),
              keywords: `today 今天 ${entry.isoDate}`,
            };
          }
          if (entry.id === "date-tomorrow") {
            return {
              itemKind: "date" as const,
              id: entry.id,
              isoDate: entry.isoDate,
              label: t("editor.mentionDateTomorrow", { date: entry.isoDate }),
              keywords: `tomorrow 明天 ${entry.isoDate}`,
            };
          }
          return {
            itemKind: "date" as const,
            id: entry.id,
            isoDate: entry.isoDate,
            label: t("editor.mentionDateNextWeek", { date: entry.isoDate }),
            keywords: `next monday 周一 ${entry.isoDate}`,
          };
        })
        .filter(
          (entry) =>
            !q ||
            entry.label.toLowerCase().includes(q) ||
            entry.keywords.toLowerCase().includes(q),
        );

      return [...matchedDocs, ...dateItems];
    }

    if (triggerMatch.kind === "slash") {
      type SlashComposerTriggerItem = Extract<
        ComposerTriggerItem,
        { readonly itemKind: "slash-block" | "slash-snippet" }
      >;
      const snippets: SlashComposerTriggerItem[] = [
        ...prompts.map((p) => ({
          itemKind: "slash-snippet" as const,
          id: `prompt:${p.id}`,
          label: p.label,
          description: p.description,
          contentMarkdown: p.contentMarkdown,
        })),
        ...templates.map((tpl) => ({
          itemKind: "slash-snippet" as const,
          id: `template:${tpl.id}`,
          label: tpl.name,
          description: tpl.description,
          contentMarkdown: tpl.contentMarkdown ?? "",
        })),
      ];

      const blockItems: SlashComposerTriggerItem[] = isInline
        ? []
        : [
            {
              itemKind: "slash-block",
              id: "todo",
              label: t("editor.slashTaskList"),
              shortcut: "[]",
            },
            {
              itemKind: "slash-block",
              id: "h2",
              label: t("editor.slashHeading2"),
              shortcut: "##",
            },
            {
              itemKind: "slash-block",
              id: "quote",
              label: t("editor.slashBlockquote"),
              shortcut: ">",
            },
            {
              itemKind: "slash-block",
              id: "highlight",
              label: t("editor.bubbleHighlight"),
              shortcut: "==",
            },
          ];

      const all: readonly SlashComposerTriggerItem[] = [
        ...snippets,
        ...blockItems,
      ];
      if (!q) return all;
      return all.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.itemKind === "slash-snippet" && item.description?.toLowerCase().includes(q)),
      );
    }

    return [];
  }, [docId, isInline, prompts, t, templates, triggerMatch, untitledFallback, workspaceDocs]);

  const handleSelectTriggerItem = useCallback(
    (index: number): void => {
      if (!editor || editor.isDestroyed || !triggerMatch) return;
      const clamped = Math.max(0, Math.min(index, triggerItems.length - 1));
      const item = triggerItems[clamped];
      if (!item) return;

      const clearMenu = (): void => {
        triggerMatchRef.current = null;
        setTriggerMatch(null);
      };

      const { rangeFrom, rangeTo } = triggerMatch;

      if (item.itemKind === "doc") {
        if (item.mode === "mention") {
          editor
            .chain()
            .focus()
            .deleteRange({ from: rangeFrom, to: rangeTo })
            .insertContent([
              {
                type: "inkadeDocMention",
                attrs: {
                  id: item.doc.id,
                  kind: item.doc.kind,
                  title: item.doc.title,
                  slug: item.doc.slug,
                  spaceId: item.doc.spaceId ?? "",
                },
              },
              { type: "text", text: " " },
            ])
            .run();
        } else {
          const targetStr = formatDocumentWikilinkTarget(item.doc, untitledFallback).slice(2, -2);
          editor
            .chain()
            .focus()
            .deleteRange({ from: rangeFrom, to: rangeTo })
            .insertContent([
              { type: "inkadeWikilink", attrs: { target: targetStr } },
              { type: "text", text: " " },
            ])
            .run();
        }
        clearMenu();
        return;
      }

      if (item.itemKind === "date") {
        editor
          .chain()
          .focus()
          .deleteRange({ from: rangeFrom, to: rangeTo })
          .insertContent([
            { type: "inkadeWikilink", attrs: { target: item.isoDate } },
            { type: "text", text: " " },
          ])
          .run();
        clearMenu();
        return;
      }

      if (item.itemKind === "slash-snippet") {
        editor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo }).run();
        if (item.contentMarkdown) {
          editor.commands.insertContent(item.contentMarkdown, { contentType: "markdown" });
        }
        clearMenu();
        return;
      }

      const chain = editor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo });
      if (item.id === "todo") chain.toggleTaskList().run();
      else if (item.id === "h2") chain.toggleHeading({ level: 2 }).run();
      else if (item.id === "quote") chain.toggleBlockquote().run();
      else if (item.id === "highlight") chain.toggleMark("inkadeHighlight", { color: "amber" }).run();
      clearMenu();
    },
    [editor, triggerItems, triggerMatch, untitledFallback],
  );

  triggerRuntimeRef.current = {
    match: triggerMatch,
    itemsCount: triggerItems.length,
    selectedIdx: triggerSelectedIdx,
    onSelect: handleSelectTriggerItem,
  };

  const triggerAnchorRect = useMemo<DOMRect | null>(() => {
    if (!triggerMatch || !editor || editor.isDestroyed) return null;
    try {
      const pos = Math.min(triggerMatch.rangeTo, editor.state.doc.content.size);
      return toDomRect(editor.view.coordsAtPos(pos));
    } catch {
      return toDomRect({ left: 120, top: 120, width: 1, height: 18 });
    }
  }, [editor, triggerMatch]);

  const activePreviewItem = triggerItems[triggerSelectedIdx];
  const triggerPreviewDoc =
    activePreviewItem?.itemKind === "doc" ? activePreviewItem.doc : null;
  const triggerPreviewSpace = triggerPreviewDoc?.spaceId
    ? spaces.find((s) => s.id === triggerPreviewDoc.spaceId)
    : undefined;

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
    } catch {
      // Caller handles fetch failures; prevent unhandled rejection.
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
    } catch {
      // Caller handles ingest failures; prevent unhandled rejection.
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
      setLinkEditOpen(false);
      return;
    }
    const safeUrl = normalizeExternalUrl(trimmed);
    if (!safeUrl) return;
    editor.chain().focus().setLink({ href: safeUrl }).run();
    setLinkEditOpen(false);
  };

  const resolvedTheme: "light" | "dark" =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";

  const stableSurfaceContext = useMemo(
    () => ({
      theme: resolvedTheme,
      paperMode: "default" as const,
      readOnly,
      workspaceDocs,
      spaces,
      onOpenDocument: callbacksRef.current.onOpenDocument
        ? (targetDocId: DocumentId) => callbacksRef.current.onOpenDocument?.(targetDocId)
        : undefined,
      onOpenWikilink: (target: string, event?: React.MouseEvent) =>
        callbacksRef.current.onOpenWikilink?.(target, event),
    }),
    [readOnly, resolvedTheme, spaces, workspaceDocs],
  );
  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const showSelectionToolbar = Boolean(
    editor && !readOnly && !triggerMatch && editorState?.hasSelection,
  );

  return (
    <div
      className={cn("relative flex min-w-0 flex-col gap-1.5", className)}
      data-composer-preset={preset}
      data-slot="inkade-rich-composer"
      data-testid={testId}
      ref={surfaceRef}
    >
      {showSelectionToolbar && editor && (
        <div className="z-20 flex justify-start pb-0.5">
          <SelectionActionBar
            drawer={
              linkEditOpen ? (
                <EditorPopoverSurface className="w-72" density="panel">
                  <form className="flex items-center gap-1.5" onSubmit={handleApplyInlineLink}>
                    <Input
                      autoFocus
                      className="h-7 flex-1 text-xs"
                      onChange={(ev) => setLinkEditValue(ev.target.value)}
                      placeholder={t("editor.bubbleLinkPlaceholder")}
                      value={linkEditValue}
                    />
                    <Button size="icon-xs" type="submit" variant="default">
                      <CheckIcon className="size-3.5" />
                    </Button>
                  </form>
                </EditorPopoverSurface>
              ) : undefined
            }
            drawerOpen={linkEditOpen}
            morphKey={linkEditOpen ? "link" : "marks"}
            onMouseDown={(e) => {
              if (!(e.target instanceof HTMLInputElement)) {
                e.preventDefault();
              }
            }}
          >
            {INLINE_MARK_ACTIONS.map((action) => {
              const Icon = action.icon;
              const isActive = editorState?.[action.id] ?? false;
              return (
                <Button
                  aria-label={t(action.labelKey)}
                  aria-pressed={isActive}
                  key={action.id}
                  onClick={() => action.toggle(editor)}
                  size="icon-xs"
                  title={t(action.labelKey)}
                  type="button"
                  variant={isActive ? "secondary" : "ghost"}
                >
                  <Icon className="size-3.5" />
                </Button>
              );
            })}
            <Button
              aria-label={t("editor.bubbleHighlight")}
              aria-pressed={editorState?.highlight ?? false}
              onClick={() =>
                editor.chain().focus().toggleMark("inkadeHighlight", { color: "amber" }).run()
              }
              size="icon-xs"
              title={t("editor.bubbleHighlight")}
              type="button"
              variant={editorState?.highlight ? "secondary" : "ghost"}
            >
              <HighlighterIcon className="size-3.5" />
            </Button>
            <Button
              aria-label={t("editor.linkEditAria")}
              aria-pressed={editorState?.link ?? false}
              onClick={() => {
                setLinkEditValue(editorState?.linkHref ?? "");
                setLinkEditOpen((prev) => !prev);
              }}
              size="icon-xs"
              title={t("editor.linkEditAria")}
              type="button"
              variant={editorState?.link || linkEditOpen ? "secondary" : "ghost"}
            >
              <LinkMinimalistic2Icon className="size-3.5" />
            </Button>
          </SelectionActionBar>
        </div>
      )}

      <EditorSurfaceContext.Provider value={stableSurfaceContext}>
        <div
          className={cn(
            "min-w-0 w-full text-sm text-foreground transition-colors",
            variant === "bordered"
              ? "rounded-[var(--radius-control)] border border-input bg-background px-3 py-2 focus-within:border-[var(--border-focus)] focus-within:ring-1 focus-within:ring-[var(--border-focus)]/25"
              : "border-0 bg-transparent p-0 focus-within:ring-0",
            readOnly &&
              (variant === "bordered"
                ? "cursor-default bg-muted/35 opacity-85"
                : "cursor-default opacity-85"),
            maxHeightClassName && cn("overflow-y-auto", maxHeightClassName),
            surfaceClassName,
          )}
          data-composer-variant={variant}
          data-slot="inkade-rich-composer-surface"
          onClick={() => {
            if (editor && !readOnly && !editor.isFocused) {
              editor.commands.focus();
            }
          }}
          style={{ minHeight: resolvedMinHeight }}
        >
          <EditorContent editor={editor} />
        </div>
      </EditorSurfaceContext.Provider>

      {bareUrlPrompt && !readOnly && (onFetchUrlTitle || onIngestUrl) && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/75 bg-muted/40 px-2.5 py-1.5 text-xs"
          data-testid="composer-bare-url-bar"
        >
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <LinkMinimalistic2Icon className="size-3.5 shrink-0 text-primary" />
            <span className="max-w-52 truncate font-mono text-[11px]">{bareUrlPrompt.url}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              disabled={bareUrlBusy}
              onClick={() => setBareUrlPrompt(null)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("editor.composerBareUrlPlain")}
            </Button>
            {onFetchUrlTitle && (
              <Button
                disabled={bareUrlBusy}
                onClick={() => void handleFetchTitleAction()}
                size="xs"
                type="button"
                variant="outline"
              >
                {bareUrlBusy ? t("editor.composerBareUrlFetching") : t("editor.composerBareUrlBookmark")}
              </Button>
            )}
            {onIngestUrl && (
              <Button
                disabled={bareUrlBusy}
                onClick={() => void handleIngestUrlAction()}
                size="xs"
                type="button"
                variant="secondary"
              >
                <FileAddIcon className="size-3.5" />
                {t("editor.composerBareUrlClip")}
              </Button>
            )}
            <Button
              aria-label={t("editor.composerBareUrlDismiss")}
              onClick={() => setBareUrlPrompt(null)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CloseIcon className="size-3" />
            </Button>
          </div>
        </div>
      )}

      {showFooterHint && !readOnly && (
        <p className="text-[11px] text-muted-foreground">
          {isInline ? t("editor.composerSendHint") : t("editor.composerBlockHint")}
        </p>
      )}

      {editor && !readOnly && triggerMatch && (
        <FloatingTriggerMenu
          anchorRect={triggerAnchorRect}
          emptyState={
            <div className="px-2.5 py-2 text-xs text-muted-foreground">
              {t("editor.composerMentionNoDocs")}
            </div>
          }
          header={
            <div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
              <span>
                {triggerMatch.kind === "slash"
                  ? t("editor.composerSlashPromptGroup")
                  : t("editor.composerMentionDocGroup")}
              </span>
              <Kbd>{triggerMatch.kind === "slash" ? "/" : triggerMatch.kind === "wikilink" ? "[[" : "@"}</Kbd>
            </div>
          }
          isEmpty={triggerItems.length === 0}
          open={triggerMatch.kind !== "slash" || triggerItems.length > 0}
          portal
          preview={
            triggerPreviewDoc ? (
              <DocumentHoverPreviewCard
                compact
                doc={triggerPreviewDoc}
                onOpenDocument={
                  onOpenDocument ? (id) => onOpenDocument(asDocumentId(id)) : undefined
                }
                space={triggerPreviewSpace}
              />
            ) : undefined
          }
          selectedIndex={triggerSelectedIdx}
        >
          <GlideHighlight
            className="flex flex-col gap-0.5"
            highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
            mode="pointer"
          >
            {triggerItems.map((item, idx) => {
              const active = idx === triggerSelectedIdx;
              return (
                <button
                  className={cn(
                    "relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                    active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/60",
                  )}
                  data-active={active ? "true" : undefined}
                  data-glide-item
                  key={item.id}
                  onClick={() => handleSelectTriggerItem(idx)}
                  onMouseEnter={() => setTriggerSelectedIdx(idx)}
                  type="button"
                >
                  {item.itemKind === "doc" && (
                    <>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <DocumentKindIcon className="shrink-0" kind={item.doc.kind} size="xs" />
                        <span className="truncate font-medium">
                          {resolveDocumentDisplayTitle(item.doc, untitledFallback)}
                        </span>
                      </span>
                      <Badge className="shrink-0" size="sm" variant="secondary">
                        {kindLabels[item.doc.kind]}
                      </Badge>
                    </>
                  )}
                  {item.itemKind === "date" && (
                    <>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <CalendarIcon className="size-3.5 shrink-0 text-primary" />
                        <span className="truncate font-medium">{item.label}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                        {item.isoDate}
                      </span>
                    </>
                  )}
                  {item.itemKind === "slash-snippet" && (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                      <span className="truncate font-medium">{item.label}</span>
                    </span>
                  )}
                  {item.itemKind === "slash-block" && (
                    <>
                      <span className="flex min-w-0 items-center gap-1.5">
                        {item.id === "todo" && <CheckSquareIcon className="size-3.5 shrink-0" />}
                        {item.id === "h2" && <Heading1Icon className="size-3.5 shrink-0" />}
                        {item.id === "quote" && <QuoteIcon className="size-3.5 shrink-0" />}
                        {item.id === "highlight" && <HighlighterIcon className="size-3.5 shrink-0" />}
                        <span className="truncate font-medium">{item.label}</span>
                      </span>
                      <Kbd>{item.shortcut}</Kbd>
                    </>
                  )}
                </button>
              );
            })}
          </GlideHighlight>
        </FloatingTriggerMenu>
      )}
    </div>
  );
});
