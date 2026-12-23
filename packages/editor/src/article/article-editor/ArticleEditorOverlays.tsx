"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  CommentColor,
  DocumentId,
  HighlightColor,
  PersonalPromptTemplate,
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
import {
  InlineLookupPopover,
  type InlineLookupPopoverProps,
} from "../menus/InlineLookupPopover.tsx";
import { LinkBubblePopover } from "../menus/LinkBubblePopover.tsx";
import { TableEdgeHandles } from "../menus/TableEdgeHandles.tsx";
import { TriggerCommandMenu } from "../menus/TriggerCommandMenu.tsx";
import type { TriggerCandidate, TriggerMatch } from "../types.ts";

export interface ArticleEditorOverlaysProps {
  readonly editor: Editor;
  readonly docTitle: string;
  readonly workspaceId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly expectedVersion?: number | undefined;
  readonly personalPrompts?: readonly PersonalPromptTemplate[] | undefined;
  readonly showAiShortcuts?: boolean | undefined;
  readonly editorSurfaceRef: React.RefObject<HTMLDivElement | null>;
  readonly isMarqueeDragging: boolean;
  readonly creatingMentionDoc: boolean;
  readonly triggerMatch: TriggerMatch | null;
  readonly activeTriggerItems: readonly TriggerCandidate[];
  readonly triggerSelectedIdx: number;
  readonly aiSelectionRange: AdeInlineActionSelection | null;
  readonly lookupSelectionRange: AdeInlineActionSelection | null;
  readonly contextMenuState: EditorContextMenuState | null;
  readonly onDraggingChange: (dragging: boolean) => void;
  readonly onOpenAiMenu: () => void;
  readonly onCloseAiMenu: () => void;
  readonly onOpenLookup: () => void;
  readonly onCloseLookup: () => void;
  readonly onCloseContextMenu: () => void;
  readonly onHoverTriggerIndex: (index: number) => void;
  readonly onSelectTriggerIndex: (index: number) => void;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly bridgeSessions?: readonly BridgeSessionRecord[] | undefined;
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
  readonly onAiLookupStream?: InlineLookupPopoverProps["onLookupStream"] | undefined;
  readonly onOpenAiSettings?: (() => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentId) => void) | undefined;
  readonly onOpenWikilink?: ((target: string, event?: MouseEvent | React.MouseEvent) => void) | undefined;
}

export function ArticleEditorOverlays({
  editor,
  docTitle,
  workspaceId,
  documentId,
  expectedVersion,
  personalPrompts,
  showAiShortcuts = true,
  editorSurfaceRef,
  isMarqueeDragging,
  creatingMentionDoc,
  triggerMatch,
  activeTriggerItems,
  triggerSelectedIdx,
  aiSelectionRange,
  lookupSelectionRange,
  contextMenuState,
  onDraggingChange,
  onOpenAiMenu,
  onCloseAiMenu,
  onOpenLookup,
  onCloseLookup,
  onCloseContextMenu,
  onHoverTriggerIndex,
  onSelectTriggerIndex,
  onHighlightSelection,
  onCreateComment,
  onPromoteChecklistToTask,
  bindings,
  bridgeSessions,
  onAskAgent,
  onExtractBlockToDocument,
  onDispatchAde,
  onAiRewrite,
  onAiRewriteStream,
  onAiLookupStream,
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
        disabled={aiSelectionRange !== null || lookupSelectionRange !== null || isMarqueeDragging}
        editor={editor}
        onAskAgent={onAskAgent}
        onCreateComment={onCreateComment}
        onExtractBlockToDocument={onExtractBlockToDocument}
        onHighlightSelection={onHighlightSelection}
        onOpenAiMenu={onOpenAiMenu}
        onOpenLookup={onAiLookupStream ? onOpenLookup : undefined}
        onPromoteChecklistToTask={onPromoteChecklistToTask}
        onlineBridgeSessions={bridgeSessions}
        showAiShortcuts={showAiShortcuts}
      />
      <LinkBubblePopover disabled={aiSelectionRange !== null || lookupSelectionRange !== null} editor={editor} />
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
          documentId={documentId}
          editor={editor}
          expectedVersion={expectedVersion}
          onAiRewrite={onAiRewrite}
          onAiRewriteStream={onAiRewriteStream}
          onClose={onCloseAiMenu}
          onDispatchAde={onDispatchAde}
          onOpenAiSettings={onOpenAiSettings}
          personalPrompts={personalPrompts}
          selectionRange={aiSelectionRange}
          workspaceId={workspaceId}
        />
      )}

      {lookupSelectionRange && onAiLookupStream && (
        <InlineLookupPopover
          documentId={documentId}
          editor={editor}
          onClose={onCloseLookup}
          onLookupStream={onAiLookupStream}
          selectionRange={lookupSelectionRange}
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
