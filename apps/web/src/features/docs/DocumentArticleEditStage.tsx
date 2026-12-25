import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  BridgeSessionId,
  BridgeSessionRecord,
  CommentColor,
  DocumentArtifactId,
  DocumentRecord,
  DocumentSummary,
  EntityCommentId,
  EntityCommentRecord,
  HighlightColor,
  SelectionAnchor,
  Space,
  SubmitArtifactCommentInput,
  ThreadBindingId,
  ViewQueryRequestInput,
  ViewQueryResponse,
  DocumentAutosaveStatus, EffectiveTheme
} from "@inkade/core";
import { ArticleEditor, type ArticleEditorHandle } from "@inkade/editor/article";
import {
  MarginaliaInlineLayer,
  partitionMarginaliaComments,
  readCommentMarkId,
  resolveClickedCommentMark,
  type BatchSendCommentsMode,
  type CommentReplyMentionContext,
  type DispatchEntityCommentResult,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaInlineAnchorTarget,
  type MarginaliaSharedUiProps,
  type MarginaliaStatusFilter,
  type ReaderTypographyPrefs,
} from "@inkade/editor/core";
import type React from "react";
import { useCallback, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import type { LinkedCommentTaskSummary } from "./document-marginalia-bridge.ts";

export interface DocumentArticleEditSessionProps {
  readonly doc: DocumentRecord;
  readonly editorSessionKey?: string | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly onEditorHostChange?: ((el: HTMLDivElement | null) => void) | undefined;
  readonly autosaveStatus: DocumentAutosaveStatus;
  readonly findOpen: boolean;
  readonly hasConflict: boolean;
  readonly conflictServerVersion?: number | undefined;
  readonly suppressConflictBanner?: boolean | undefined;
  readonly isDirty: boolean;
  readonly isReadOnly: boolean;
  readonly saving: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly effectiveTheme: EffectiveTheme;
}

export interface DocumentArticleMarginaliaProps {
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly repliesByCommentId: Readonly<Record<string, readonly EntityCommentRecord[]>>;
  readonly bridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly activeCommentId: EntityCommentId | null;
  readonly marginaliaUi?: MarginaliaSharedUiProps | undefined;
  readonly linkedTasksByCommentId?: Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> | undefined;
  readonly marginRailActive?: boolean | undefined;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly replyingCommentId: EntityCommentId | null;
  readonly sendingCommentId: EntityCommentId | null;
  readonly batchSending?: boolean | undefined;
}

export interface DocumentArticleWorkspaceProps {
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly templates: React.ComponentProps<typeof ArticleEditor>["templates"];
  readonly resolveTagColor?: React.ComponentProps<typeof ArticleEditor>["resolveTagColor"];
  readonly personalPrompts?: React.ComponentProps<typeof ArticleEditor>["personalPrompts"];
  readonly showAiShortcuts?: boolean | undefined;
}

export interface DocumentArticleEditActions {
  readonly onAiRewriteStream: NonNullable<React.ComponentProps<typeof ArticleEditor>["onAiRewriteStream"]>;
  readonly onAiLookupStream?: React.ComponentProps<typeof ArticleEditor>["onAiLookupStream"];
  readonly onAiMenuActiveChange?: React.ComponentProps<typeof ArticleEditor>["onAiMenuActiveChange"];
  readonly onAskAgent: (anchor: SelectionAnchor) => void;
  readonly onAskFromComment: (comment: EntityCommentRecord) => void;
  readonly onBindAdeThread: (query: string) => void;
  readonly onChangeMarkdown: (next: string) => void;
  readonly onDirtyChange?: (() => void) | undefined;
  readonly onCreateComment: NonNullable<React.ComponentProps<typeof ArticleEditor>["onCreateComment"]>;
  readonly onCreateLinkedDocument: NonNullable<React.ComponentProps<typeof ArticleEditor>["onCreateLinkedDocument"]>;
  readonly onCreateMissingDoc: (title: string) => void;
  readonly onDeleteComment: (id: EntityCommentId) => void;
  readonly onDispatchAde: (input: { readonly anchor: SelectionAnchor; readonly instruction?: string | undefined }) => void;
  readonly onExtractBlockToDocument?: React.ComponentProps<typeof ArticleEditor>["onExtractBlockToDocument"];
  readonly onFindOpenChange: (open: boolean) => void;
  readonly onFocusTitle: () => void;
  readonly onHighlightSelection: (input: { readonly quote: string; readonly color: HighlightColor }) => void;
  readonly onIssueArtifactTicket: (artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>;
  readonly onModeChange: (mode: "rich" | "source") => void;
  readonly onOpenAiSettings: () => void;
  readonly onOpenBinding: (binding: AdeThreadBinding) => void;
  readonly onOpenDocument: (targetId: DocumentRecord["id"]) => void;
  readonly onOpenSecuritySettings: () => void;
  readonly onOpenTask?: React.ComponentProps<typeof ArticleEditor>["onOpenTask"];
  readonly onOpenWikilink: (slugOrTitle: string, event?: MouseEvent | React.MouseEvent) => void;
  readonly onPromoteChecklistToTask?: React.ComponentProps<typeof ArticleEditor>["onPromoteChecklistToTask"];
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>;
  readonly onQuickCreateTask?: React.ComponentProps<typeof ArticleEditor>["onQuickCreateTask"];
  readonly onReopenComment: (commentId: EntityCommentId) => void;
  readonly onResolveConflict: () => void;
  readonly onResolveComment: (commentId: EntityCommentId) => void;
  readonly onSave: (markdown: string, expectedVersion: number) => void;
  readonly onSelectComment: (commentId: EntityCommentId) => void;
  readonly onScrollToComment: (commentId: EntityCommentId) => void;
  readonly onSendToAgent: (
    commentId: EntityCommentId,
    options?: {
      readonly bridgeSessionId?: BridgeSessionId | null | undefined;
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly bodyMarkdown?: string | undefined;
      readonly mentionBindingId?: ThreadBindingId | null | undefined;
    },
  ) => void | Promise<unknown>;
  readonly onAddComment: (
    commentId: EntityCommentId,
    bodyMarkdown: string,
    mention?: CommentReplyMentionContext,
  ) => void | Promise<unknown>;
  readonly onBatchSendComments?: ((input: {
    readonly commentIds: readonly EntityCommentId[];
    readonly mode: BatchSendCommentsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly onShowToolbarChange: (show: boolean) => void;
  readonly onStatusFilterChange: (next: MarginaliaStatusFilter) => void;
  readonly onConvertToTask?: ((comment: EntityCommentRecord) => void | Promise<unknown>) | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onToggleTaskComplete?: React.ComponentProps<typeof ArticleEditor>["onToggleTaskComplete"];
  readonly onSubmitArtifactComment: (
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<DispatchEntityCommentResult>;
  readonly onUpdateComment: (
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => void | Promise<unknown>;
  readonly onUploadError?: React.ComponentProps<typeof ArticleEditor>["onUploadError"];
  readonly onUploadFile: NonNullable<React.ComponentProps<typeof ArticleEditor>["onUploadFile"]>;
  readonly resolveTask?: React.ComponentProps<typeof ArticleEditor>["resolveTask"];
}

export interface DocumentArticleEditStageProps {
  readonly session: DocumentArticleEditSessionProps;
  readonly marginalia: DocumentArticleMarginaliaProps;
  readonly workspace: DocumentArticleWorkspaceProps;
  readonly actions: DocumentArticleEditActions;
}

function EditInlineMarginaliaLayer({
  doc,
  editorHostRef,
  marginalia,
  actions,
  isReadOnly,
  enabled,
  typographyPrefs,
  shouldSubmitReplyOnKeyDown,
  target,
  onTargetChange,
}: {
  readonly doc: DocumentRecord;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly marginalia: DocumentArticleMarginaliaProps;
  readonly actions: DocumentArticleEditActions;
  readonly isReadOnly: boolean;
  readonly enabled: boolean;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly shouldSubmitReplyOnKeyDown: (event: React.KeyboardEvent) => boolean;
  readonly target: MarginaliaInlineAnchorTarget | null;
  readonly onTargetChange: (next: MarginaliaInlineAnchorTarget | null) => void;
}): React.ReactElement {
  return (
    <MarginaliaInlineLayer
      {...marginalia.marginaliaUi}
      activeCommentId={marginalia.activeCommentId}
      bindings={marginalia.bindings}
      bridgeSessions={marginalia.bridgeSessions}
      comments={marginalia.comments}
      containerRef={editorHostRef}
      deliveryReceipts={marginalia.deliveryReceipts}
      docMarkdown={doc.contentMarkdown}
      docTitle={doc.title}
      enabled={enabled}
      linkedTasksByCommentId={marginalia.linkedTasksByCommentId}
      measureKey={`${doc.id}:${doc.version}:${doc.contentMarkdown.length}:${typographyPrefs.fontFamily}:${typographyPrefs.fontSize}:${typographyPrefs.measure}`}
      onAddComment={actions.onAddComment}
      onAskFromComment={actions.onAskFromComment}
      onConvertToTask={actions.onConvertToTask}
      onDeleteComment={actions.onDeleteComment}
      onOpenBinding={actions.onOpenBinding}
      onReopenComment={actions.onReopenComment}
      onResolveComment={actions.onResolveComment}
      onSelectComment={actions.onScrollToComment}
      onSendToAgent={actions.onSendToAgent}
      onStatusFilterChange={actions.onStatusFilterChange}
      onTargetChange={onTargetChange}
      onToggleLinkedTask={actions.onToggleLinkedTask}
      onUpdateComment={actions.onUpdateComment}
      readOnly={isReadOnly}
      repliesByCommentId={marginalia.repliesByCommentId}
      replyingCommentId={marginalia.replyingCommentId}
      sendingCommentId={marginalia.sendingCommentId}
      shouldSubmitOnKeyDown={shouldSubmitReplyOnKeyDown}
      statusFilter={marginalia.statusFilter}
      target={target}
    />
  );
}

function EditArticleEditorSurface({
  session,
  marginalia,
  workspace,
  actions,
}: {
  readonly session: DocumentArticleEditSessionProps;
  readonly marginalia: DocumentArticleMarginaliaProps;
  readonly workspace: DocumentArticleWorkspaceProps;
  readonly actions: DocumentArticleEditActions;
}): React.ReactElement {
  const { doc } = session;
  return (
    <ArticleEditor
      activeCommentId={marginalia.activeCommentId}
      autosaveStatus={session.autosaveStatus} bindings={marginalia.bindings} borderless
      bridgeSessions={marginalia.bridgeSessions}
      comments={marginalia.comments}
      defaultShowToolbar={false} document={doc}
      editorSessionKey={session.editorSessionKey} findOpen={session.findOpen}
      fontSize={session.typographyPrefs.fontSize} hasVersionConflict={session.hasConflict}
      conflictServerVersion={session.conflictServerVersion}
      suppressConflictBanner={session.suppressConflictBanner}
      hideTopChrome isDirty={session.isDirty} mentionDocuments={workspace.workspaceDocs}
      mode={session.editorMode} onAiLookupStream={actions.onAiLookupStream} onAiMenuActiveChange={actions.onAiMenuActiveChange} onAiRewriteStream={actions.onAiRewriteStream} onAskAgent={actions.onAskAgent}
      onBindAdeThread={actions.onBindAdeThread} onChangeMarkdown={actions.onChangeMarkdown}
      onCreateComment={actions.onCreateComment} onCreateLinkedDocument={actions.onCreateLinkedDocument}
      onCreateMissingDoc={actions.onCreateMissingDoc} onDirtyChange={actions.onDirtyChange}
      onDispatchAde={actions.onDispatchAde} onExtractBlockToDocument={actions.onExtractBlockToDocument}
      onFindOpenChange={actions.onFindOpenChange} onFocusTitle={actions.onFocusTitle}
      onHighlightSelection={actions.onHighlightSelection} onIssueArtifactTicket={actions.onIssueArtifactTicket}
      onModeChange={actions.onModeChange} onOpenAiSettings={actions.onOpenAiSettings}
      onOpenBinding={actions.onOpenBinding} onOpenDocument={actions.onOpenDocument}
      onOpenSecuritySettings={actions.onOpenSecuritySettings} onOpenTask={actions.onOpenTask}
      onOpenWikilink={actions.onOpenWikilink} onPromoteChecklistToTask={actions.onPromoteChecklistToTask}
      onQueryInkadeView={actions.onQueryInkadeView} onQuickCreateTask={actions.onQuickCreateTask}
      onResolveConflict={actions.onResolveConflict} onSave={actions.onSave}
      onSelectComment={actions.onSelectComment} onShowToolbarChange={actions.onShowToolbarChange}
      onSubmitArtifactComment={actions.onSubmitArtifactComment} onToggleTaskComplete={actions.onToggleTaskComplete}
      onUploadError={actions.onUploadError} onUploadFile={actions.onUploadFile}
      paperMode={session.typographyPrefs.paper} personalPrompts={workspace.personalPrompts} readerFont={session.typographyPrefs.fontFamily}
      readerMeasure={session.typographyPrefs.measure} ref={session.editorRef}
      resolveTagColor={workspace.resolveTagColor}
      resolveTask={actions.resolveTask} saving={session.saving}
      serverSyncToken={doc.updatedAt} showAiShortcuts={workspace.showAiShortcuts} showToolbar={session.showFormatBar} spaces={workspace.spaces}
      stripDuplicateTitle suppressInnerSepiaBox templates={workspace.templates}
      theme={session.effectiveTheme} workspaceDocs={workspace.workspaceDocs} workspaceId={doc.workspaceId}
    />
  );
}

export function DocumentArticleEditStage({
  session,
  marginalia,
  workspace,
  actions,
}: DocumentArticleEditStageProps): React.ReactElement {
  const { doc } = session;
  const sendMessageKey = useSendMessageKey();
  const [inlinePopoverTarget, setInlinePopoverTarget] = useState<MarginaliaInlineAnchorTarget | null>(null);
  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const { anchoredComments } = partitionMarginaliaComments(marginalia.comments);
  const inlineMarginaliaEnabled =
    !marginalia.marginRailActive && session.editorMode === "rich" && anchoredComments.length > 0;

  const handleHostClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!inlineMarginaliaEnabled) return;
      const markEl = resolveClickedCommentMark(event.target);
      if (!markEl) return;
      const parsedId = readCommentMarkId(markEl);
      if (!parsedId || !anchoredComments.some((c) => c.id === parsedId)) return;
      actions.onSelectComment(parsedId);
      setInlinePopoverTarget({
        commentId: parsedId,
        anchorRect: markEl.getBoundingClientRect(),
        anchorElement: markEl,
      });
    },
    [actions, anchoredComments, inlineMarginaliaEnabled],
  );

  const { editorHostRef, onEditorHostChange } = session;
  const handleEditorHostRef = useCallback(
    (el: HTMLDivElement | null) => {
      (editorHostRef as { current: HTMLDivElement | null }).current = el;
      onEditorHostChange?.(el);
    },
    [editorHostRef, onEditorHostChange],
  );

  return (
    <div className="relative min-w-0 max-w-full" onClick={handleHostClick} ref={handleEditorHostRef}>
      <EditArticleEditorSurface
        actions={actions}
        marginalia={marginalia}
        session={session}
        workspace={workspace}
      />
      <EditInlineMarginaliaLayer
        actions={actions}
        doc={doc}
        editorHostRef={session.editorHostRef}
        enabled={inlineMarginaliaEnabled}
        isReadOnly={session.isReadOnly}
        marginalia={marginalia}
        onTargetChange={setInlinePopoverTarget}
        shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
        target={inlinePopoverTarget}
        typographyPrefs={session.typographyPrefs}
      />
    </div>
  );
}
