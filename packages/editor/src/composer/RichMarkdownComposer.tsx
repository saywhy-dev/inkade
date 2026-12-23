"use client";

import type { DocumentId, Space } from "@inkade/core";
import { READER_PAPER_MODES } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, useResolvedTheme } from "@inkade/ui";
import { EditorContent } from "@tiptap/react";
import React, { forwardRef, useMemo, useRef } from "react";
import {
  EditorSurfaceContext,
  type EditorWorkspaceDocSummary,
  type TagColorResolver,
  useEditorSurface,
} from "../core/editor-surface-context.tsx";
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
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly preserveTemplateMustaches?: boolean | undefined;
  readonly showFooterHint?: boolean | undefined;
  readonly minRows?: number | undefined;
  readonly minHeightClassName?: string | undefined;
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

type ComposerRowKey = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
type ComposerVariantKey = "bordered" | "borderless";

const STANDARD_MIN_HEIGHT_BY_ROWS: Readonly<
  Record<ComposerVariantKey, Readonly<Record<ComposerRowKey, string>>>
> = {
  borderless: {
    1: "min-h-7",
    2: "min-h-12",
    3: "min-h-17",
    4: "min-h-23",
    5: "min-h-29",
    6: "min-h-35",
    7: "min-h-41",
    8: "min-h-46",
    9: "min-h-52",
    10: "min-h-58",
    11: "min-h-64",
    12: "min-h-70",
  },
  bordered: {
    1: "min-h-11",
    2: "min-h-16",
    3: "min-h-22",
    4: "min-h-28",
    5: "min-h-34",
    6: "min-h-40",
    7: "min-h-45",
    8: "min-h-51",
    9: "min-h-57",
    10: "min-h-63",
    11: "min-h-68",
    12: "min-h-74",
  },
};

const COMPACT_MIN_HEIGHT_BY_ROWS: Readonly<
  Record<ComposerVariantKey, Readonly<Record<ComposerRowKey, string>>>
> = {
  borderless: {
    1: "min-h-6",
    2: "min-h-11",
    3: "min-h-17",
    4: "min-h-22",
    5: "min-h-28",
    6: "min-h-34",
    7: "min-h-39",
    8: "min-h-45",
    9: "min-h-50",
    10: "min-h-56",
    11: "min-h-62",
    12: "min-h-67",
  },
  bordered: {
    1: "min-h-10",
    2: "min-h-15",
    3: "min-h-20",
    4: "min-h-26",
    5: "min-h-32",
    6: "min-h-37",
    7: "min-h-43",
    8: "min-h-48",
    9: "min-h-54",
    10: "min-h-60",
    11: "min-h-65",
    12: "min-h-71",
  },
};

function resolveComposerMinHeightClass(params: {
  readonly isInline: boolean;
  readonly isCompact: boolean;
  readonly variant: ComposerVariantKey;
  readonly minRows?: number | undefined;
}): string {
  const { isInline, isCompact, variant, minRows } = params;
  if (minRows && minRows > 0) {
    const clamped = Math.min(12, Math.max(1, Math.round(minRows))) as ComposerRowKey;
    return isCompact
      ? COMPACT_MIN_HEIGHT_BY_ROWS[variant][clamped]
      : STANDARD_MIN_HEIGHT_BY_ROWS[variant][clamped];
  }
  if (isInline) return variant === "bordered" ? "min-h-11" : "min-h-7";
  if (isCompact) return variant === "bordered" ? "min-h-17" : "min-h-14";
  return variant === "bordered" ? "min-h-22" : "min-h-18";
}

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
    minHeightClassName,
    maxHeightClassName,
    testId,
    variant = "bordered",
    className,
    surfaceClassName,
  } = props;

  const { t } = useInkadeTranslation();
  const isInline = preset === "inline";
  const isCompact = preset === "compact";
  const resolvedMinHeightClass =
    minHeightClassName ??
    resolveComposerMinHeightClass({ isInline, isCompact, variant, minRows });

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const resolvedTheme = useResolvedTheme();
  const parentSurface = useEditorSurface();
  const inheritedPaperMode = parentSurface.paperMode ?? READER_PAPER_MODES.byKey.Default;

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
      paperMode: inheritedPaperMode,
      readOnly,
      workspaceDocs,
      spaces,
      onOpenDocument: hasOpenDocumentHandler
        ? (targetDocId: DocumentId) => callbacksRef.current.onOpenDocument?.(targetDocId)
        : undefined,
      onOpenWikilink: (target: string, event?: MouseEvent | React.MouseEvent) =>
        callbacksRef.current.onOpenWikilink?.(target, event),
    }),
    [callbacksRef, hasOpenDocumentHandler, inheritedPaperMode, readOnly, resolvedTheme, spaces, workspaceDocs],
  );

  const showSelectionToolbar = Boolean(
    editor && !readOnly && !triggers.triggerMatch && (editorState?.hasSelection || linkEditOpen),
  );
  const triggerAnchorRect = triggers.computeAnchorRect(editor);

  const hasContent = Boolean(props.value.trim()) || Boolean(editor && !editor.isEmpty);

  return (
    <div
      className={cn("relative flex w-full min-w-0 flex-col gap-1.5", className)}
      data-composer-preset={preset}
      data-paper={inheritedPaperMode === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
      data-slot="inkade-rich-composer"
      data-testid={testId}
      ref={surfaceRef}
    >
      {showSelectionToolbar && editor && editorState && (
        <ComposerSelectionToolbar
          editor={editor}
          editorState={editorState}
          hostRef={surfaceRef}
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
            "min-w-0 w-full text-foreground transition-colors duration-[var(--duration-quick)]",
            isCompact ? "text-[12.5px] leading-[1.55]" : "text-sm",
            variant === "bordered"
              ? cn(isCompact ? "px-2.5 py-1.5" : "px-3 py-2")
              : "border-0 bg-transparent p-0",
            resolvedMinHeightClass,
            readOnly && "cursor-default opacity-85",
            maxHeightClassName && cn(hasContent ? "overflow-y-auto" : "overflow-y-hidden", maxHeightClassName),
            surfaceClassName,
          )}
          data-composer-variant={variant}
          data-inkade-field={variant === "bordered" ? "surface" : undefined}
          data-readonly={readOnly ? "true" : undefined}
          data-slot="inkade-rich-composer-surface"
          onClick={() => {
            if (editor && !readOnly && !editor.isFocused) {
              editor.commands.focus();
            }
          }}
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
          anchorEl={surfaceRef}
          anchorRect={triggerAnchorRect}
          onHoverIndex={triggers.setTriggerSelectedIdx}
          onOpenDocument={onOpenDocument}
          onSelectIndex={triggers.handleSelectTriggerItem}
          previewDoc={triggers.triggerPreviewDoc}
          previewSpace={triggers.triggerPreviewSpace}
          resolveTagColor={props.resolveTagColor}
          selectedIdx={triggers.triggerSelectedIdx}
          triggerItems={triggers.triggerItems}
          triggerMatch={triggers.triggerMatch}
        />
      )}
    </div>
  );
});

registerMarginaliaSlots({ MarkdownComposer: RichMarkdownComposer });
