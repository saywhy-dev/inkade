"use client";

import type { DocumentId, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, useResolvedTheme } from "@inkade/ui";
import { EditorContent } from "@tiptap/react";
import React, { forwardRef, useMemo, useRef } from "react";
import { EditorSurfaceContext, type EditorWorkspaceDocSummary } from "../core/editor-surface-context.tsx";
import { registerMarginaliaSlots } from "../core/marginalia-slots.tsx";
import { ComposerBareUrlBar } from "./ComposerBareUrlBar.tsx";
import { ComposerSelectionToolbar } from "./ComposerSelectionToolbar.tsx";
import { ComposerTriggerMenu } from "./ComposerTriggerMenu.tsx";
import { useComposerEditor } from "./useComposerEditor.ts";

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
  readonly id?: string | undefined;
  readonly value: string;
  readonly onChange: (markdown: string) => void;
  readonly preset?: "composer" | "inline" | "compact" | undefined;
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
  readonly onUploadError?: ((error: unknown, file: File) => void) | undefined;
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

const EMPTY_WORKSPACE_DOCS: readonly EditorWorkspaceDocSummary[] = [];
const EMPTY_SPACES: readonly Pick<Space, "id" | "name" | "color" | "icon">[] = [];

/**
 * Shared modular TipTap Markdown composer (`@inkade/editor/composer`) replacing bare `<Textarea>`
 * surfaces across Quick Capture, Task Notes, AI Chat/Ask, Templates, Marginalia, and Speaker Notes.
 * Never statically imports `mermaid`, `shiki`, `katex`, or `@inkade/sdk`.
 */
export const RichMarkdownComposer = forwardRef<
  RichMarkdownComposerHandle,
  RichMarkdownComposerProps
>(function RichMarkdownComposer(props, ref): React.ReactElement {
  const {
    preset = "composer",
    readOnly = false,
    workspaceDocs = EMPTY_WORKSPACE_DOCS,
    spaces = EMPTY_SPACES,
    onIngestUrl,
    onFetchUrlTitle,
    onOpenDocument,
    showFooterHint = false,
    minRows,
    maxHeightClassName,
    testId,
    variant = "bordered",
    className,
    surfaceClassName,
  } = props;

  const { t } = useInkadeTranslation();
  const isInline = preset === "inline";
  const isCompact = preset === "compact";
  const resolvedMinHeight =
    minRows && minRows > 0
      ? isCompact
        ? `calc(${minRows} * 1.4rem + 1.15rem)`
        : `${Math.max(isInline ? 2.5 : 4.25, minRows * 1.45 + 1.125)}rem`
      : isInline
        ? "2.625rem"
        : isCompact
          ? "4.25rem"
          : "5.5rem";

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const resolvedTheme = useResolvedTheme();

  const {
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
  } = useComposerEditor({ props, composerRef: ref });

  const hasOpenDocumentHandler = Boolean(onOpenDocument);
  const stableSurfaceContext = useMemo(
    () => ({
      theme: resolvedTheme,
      paperMode: "default" as const,
      readOnly,
      workspaceDocs,
      spaces,
      onOpenDocument: hasOpenDocumentHandler
        ? (targetDocId: DocumentId) => callbacksRef.current.onOpenDocument?.(targetDocId)
        : undefined,
      onOpenWikilink: (target: string, event?: React.MouseEvent) =>
        callbacksRef.current.onOpenWikilink?.(target, event),
    }),
    [callbacksRef, hasOpenDocumentHandler, readOnly, resolvedTheme, spaces, workspaceDocs],
  );

  const showSelectionToolbar = Boolean(
    editor && !readOnly && !triggers.triggerMatch && editorState?.hasSelection,
  );
  const triggerAnchorRect = triggers.computeAnchorRect(editor);

  const hasContent = Boolean(props.value.trim()) || Boolean(editor && !editor.isEmpty);

  return (
    <div
      className={cn("relative flex w-full min-w-0 flex-col gap-1.5", className)}
      data-composer-preset={preset}
      data-slot="inkade-rich-composer"
      data-testid={testId}
      ref={surfaceRef}
    >
      {showSelectionToolbar && editor && editorState && (
        <ComposerSelectionToolbar
          editor={editor}
          editorState={editorState}
          linkEditOpen={linkEditOpen}
          linkEditValue={linkEditValue}
          linkError={linkError}
          onApplyLink={handleApplyInlineLink}
          onClearLinkError={() => setLinkError(null)}
          onLinkEditOpenChange={setLinkEditOpen}
          onLinkEditValueChange={setLinkEditValue}
          placement={isCompact ? "below" : "above"}
        />
      )}

      <EditorSurfaceContext.Provider value={stableSurfaceContext}>
        <div
          className={cn(
            "min-w-0 w-full text-foreground transition-[border-color,box-shadow] duration-[var(--duration-quick)]",
            isCompact ? "text-[12.5px] leading-[1.55]" : "text-sm",
            variant === "bordered"
              ? cn(
                  "rounded-[var(--radius-control)] border border-input bg-card hover:border-[color-mix(in_oklab,var(--input)_72%,var(--foreground)_28%)] focus-within:border-[color-mix(in_oklab,var(--primary)_72%,var(--foreground)_28%)] focus-within:ring-1 focus-within:ring-[color-mix(in_oklab,var(--primary)_26%,transparent)]",
                  isCompact ? "px-2.5 py-1.5" : "px-3 py-2",
                )
              : "border-0 bg-transparent p-0 focus-within:ring-0",
            readOnly &&
              (variant === "bordered"
                ? "cursor-default bg-muted/35 opacity-85"
                : "cursor-default opacity-85"),
            maxHeightClassName && cn(hasContent ? "overflow-y-auto" : "overflow-y-hidden", maxHeightClassName),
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
        <ComposerBareUrlBar
          busy={bareUrlBusy}
          canFetchTitle={Boolean(onFetchUrlTitle)}
          canIngest={Boolean(onIngestUrl)}
          onDismiss={() => setBareUrlPrompt(null)}
          onFetchTitle={() => void handleFetchTitleAction()}
          onIngest={() => void handleIngestUrlAction()}
          prompt={bareUrlPrompt}
        />
      )}

      {showFooterHint && !readOnly && (
        <p className="text-[11px] text-muted-foreground">
          {isInline ? t("editor.composerSendHint") : t("editor.composerBlockHint")}
        </p>
      )}

      {editor && !readOnly && triggers.triggerMatch && (
        <ComposerTriggerMenu
          anchorRect={triggerAnchorRect}
          onHoverIndex={triggers.setTriggerSelectedIdx}
          onOpenDocument={onOpenDocument}
          onSelectIndex={triggers.handleSelectTriggerItem}
          previewDoc={triggers.triggerPreviewDoc}
          previewSpace={triggers.triggerPreviewSpace}
          selectedIdx={triggers.triggerSelectedIdx}
          triggerItems={triggers.triggerItems}
          triggerMatch={triggers.triggerMatch}
        />
      )}
    </div>
  );
});

registerMarginaliaSlots({ MarkdownComposer: RichMarkdownComposer });
