"use client";

import type {
  AdeThreadBinding,
  CommentColor,
  DocumentId,
  HighlightColor,
  SelectionAnchor,
  ThreadBindingId,
} from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import type { PromoteChecklistToTaskHandler } from "../../core/task-embed-types.ts";
import { EditorMarqueeSelection } from "../EditorMarqueeSelection.tsx";
import {
  AdeInlineActionMenu,
  type AdeInlineActionMenuProps,
  type AdeInlineActionSelection,
} from "../menus/AdeInlineActionMenu.tsx";
import { EditorBubbleMenu } from "../menus/EditorBubbleMenu.tsx";
import { EditorContextMenu, type EditorContextMenuState } from "../menus/EditorContextMenu.tsx";
import { EditorDragHandle } from "../menus/EditorDragHandle.tsx";
import { LinkBubblePopover } from "../menus/LinkBubblePopover.tsx";
import { TableEdgeHandles } from "../menus/TableEdgeHandles.tsx";
import { TriggerCommandMenu } from "../menus/TriggerCommandMenu.tsx";
import type { TriggerCandidate, TriggerMatch } from "../types.ts";

export interface ArticleEditorOverlaysProps {
  readonly editor: Editor;
  readonly docTitle: string;
  readonly editorSurfaceRef: React.RefObject<HTMLDivElement | null>;
  readonly isMarqueeDragging: boolean;
  readonly creatingMentionDoc: boolean;
  readonly triggerMatch: TriggerMatch | null;
  readonly activeTriggerItems: readonly TriggerCandidate[];
  readonly triggerSelectedIdx: number;
  readonly aiSelectionRange: AdeInlineActionSelection | null;
  readonly contextMenuState: EditorContextMenuState | null;
  readonly onDraggingChange: (dragging: boolean) => void;
  readonly onOpenAiMenu: () => void;
  readonly onCloseAiMenu: () => void;
  readonly onCloseContextMenu: () => void;
  readonly onHoverTriggerIndex: (index: number) => void;
  readonly onSelectTriggerIndex: (index: number) => void;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onHighlightSelection?: ((input: {
    readonly quote: string;
    readonly color: HighlightColor;
  }) => void) | undefined;
  readonly onCreateComment?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string | undefined;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onPromoteChecklistToTask?: PromoteChecklistToTaskHandler | undefined;
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onExtractBlockToDocument?: ((payload: {
    readonly markdown: string;
    readonly titleHint: string;
    readonly replaceRange?: { readonly from: number; readonly to: number } | undefined;
  }) => void) | undefined;
  readonly onDispatchAde?: ((payload: {
    readonly anchor: SelectionAnchor;
    readonly instruction?: string | undefined;
  }) => void) | undefined;
  readonly onAiRewrite?: AdeInlineActionMenuProps["onAiRewrite"] | undefined;
  readonly onAiRewriteStream?: AdeInlineActionMenuProps["onAiRewriteStream"] | undefined;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
}

export function ArticleEditorOverlays({
  editor,
  docTitle,
  editorSurfaceRef,
  isMarqueeDragging,
  creatingMentionDoc,
  triggerMatch,
  activeTriggerItems,
  triggerSelectedIdx,
  aiSelectionRange,
  contextMenuState,
  onDraggingChange,
  onOpenAiMenu,
  onCloseAiMenu,
  onCloseContextMenu,
  onHoverTriggerIndex,
  onSelectTriggerIndex,
  onHighlightSelection,
  onCreateComment,
  onPromoteChecklistToTask,
  bindings,
  onAskAgent,
  onExtractBlockToDocument,
  onDispatchAde,
  onAiRewrite,
  onAiRewriteStream,
  onOpenAiSettings,
  onOpenDocument,
  onOpenWikilink,
}: ArticleEditorOverlaysProps): React.ReactElement {
  return (
    <>
      <EditorMarqueeSelection
        editor={editor}
        onDraggingChange={onDraggingChange}
        surfaceRef={editorSurfaceRef}
      />
      <EditorDragHandle
        editor={editor}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onPromoteChecklistToTask={onPromoteChecklistToTask}
      />
      <EditorBubbleMenu
        bindings={bindings}
        disabled={aiSelectionRange !== null || isMarqueeDragging}
        editor={editor}
        onAskAgent={onAskAgent}
        onCreateComment={onCreateComment}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onHighlightSelection={onHighlightSelection}
        onOpenAiMenu={onOpenAiMenu}
        onPromoteChecklistToTask={onPromoteChecklistToTask}
      />
      <LinkBubblePopover disabled={aiSelectionRange !== null} editor={editor} />
      <TableEdgeHandles
        editor={editor}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onOpenDocument={onOpenDocument}
        onOpenWikilink={onOpenWikilink}
      />

      {triggerMatch && (
        <TriggerCommandMenu
          creatingMentionDoc={creatingMentionDoc}
          editor={editor}
          items={activeTriggerItems}
          onHoverIndex={onHoverTriggerIndex}
          onSelectIndex={onSelectTriggerIndex}
          selectedIdx={triggerSelectedIdx}
          triggerMatch={triggerMatch}
        />
      )}

      {aiSelectionRange && (
        <AdeInlineActionMenu
          docTitle={docTitle}
          editor={editor}
          onAiRewrite={onAiRewrite}
          onAiRewriteStream={onAiRewriteStream}
          onClose={onCloseAiMenu}
          onDispatchAde={onDispatchAde}
          onOpenAiSettings={onOpenAiSettings}
          selectionRange={aiSelectionRange}
        />
      )}

      <EditorContextMenu
        editor={editor}
        menuState={contextMenuState}
        onClose={onCloseContextMenu}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onOpenDocument={onOpenDocument}
        onOpenWikilink={onOpenWikilink}
        onPromoteChecklistToTask={onPromoteChecklistToTask}
      />
    </>
  );
}
