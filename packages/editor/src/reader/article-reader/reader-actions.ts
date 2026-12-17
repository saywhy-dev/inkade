import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  BridgeSessionId,
  CommentColor,
  DocumentArtifactId,
  DocumentRecord,
  EntityCommentId,
  SelectionAnchor,
  SubmitArtifactCommentInput,
  ThreadBindingId,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import type React from "react";
import type {
  BatchSendCommentsMode,
  DispatchEntityCommentResult,
  MarginaliaStatusFilter,
} from "../../core/marginalia-helpers.ts";
import type { MarginaliaAnchorPosition } from "../../core/marginalia-layout.ts";
import type { CommentReplyMentionContext } from "../../core/marginalia-overlay-props.ts";
import type { TaskEmbedSummary } from "../../core/task-embed-types.ts";

export interface ArticleReaderCommentActions {
  readonly onCreate?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => void) | undefined;
  readonly onUpdate?: ((
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => void) | undefined;
  readonly onDelete?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onAddComment?: ((
    commentId: EntityCommentId,
    bodyMarkdown: string,
    mention?: CommentReplyMentionContext,
  ) => void | Promise<unknown>) | undefined;
  readonly onResolve?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onReopen?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onSelect?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly onSelectionQuoteChange?: ((quote: string | null) => void) | undefined;
  readonly onAnchorPositionsChange?: ((positions: readonly MarginaliaAnchorPosition[]) => void) | undefined;
}

export interface ArticleReaderAgentActions {
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onSendToAgent?: ((
    commentId: EntityCommentId,
    options?: {
      readonly bridgeSessionId?: BridgeSessionId | null | undefined;
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly bodyMarkdown?: string | undefined;
      readonly mentionBindingId?: ThreadBindingId | null | undefined;
    },
  ) => void | Promise<unknown>) | undefined;
  readonly onBatchSendComments?: ((input: {
    readonly commentIds: readonly EntityCommentId[];
    readonly mode: BatchSendCommentsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly batchSendingComments?: boolean | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkAgentUpdateRead?: (() => void) | undefined;
  readonly onViewDiff?: (() => void) | undefined;
}

export interface ArticleReaderNavigationActions {
  readonly onOpenWikilink?: ((targetSlugOrTitle: string, event?: React.MouseEvent) => void) | undefined;
  readonly onOpenDocument?: ((docId: DocumentRecord["id"], publicShareToken?: string | null) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly onExcerptToDaily?: ((anchor: SelectionAnchor, markdownQuote: string) => void) | undefined;
  readonly onCopyQuoteLink?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onOpenSecuritySettings?: (() => void) | undefined;
  readonly onEdit?: (() => void) | undefined;
}

export interface ArticleReaderArtifactActions {
  readonly onQueryInkadeView?: ((spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>) | undefined;
  readonly onIssueArtifactTicket?: ((artifactId: DocumentArtifactId) => Promise<ArtifactSandboxTicket>) | undefined;
  readonly onSubmitArtifactComment?: ((
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<DispatchEntityCommentResult>) | undefined;
}

export interface ArticleReaderTaskActions {
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly embeddedTaskSnapshots?: Readonly<Record<string, TaskEmbedSummary>> | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onToggleChecklistItem?: ((itemIndex: number, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
}
