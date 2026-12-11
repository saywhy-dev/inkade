import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  BatchSendHighlightsMode,
  BridgeSessionId,
  DocumentArtifactId,
  DocumentRecord,
  HighlightColor,
  HighlightId,
  SelectionAnchor,
  SendHighlightToAgentResult,
  SubmitArtifactCommentInput,
  ThreadBindingId,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import type React from "react";
import type { MarginaliaAnchorPosition, MarginaliaStatusFilter } from "../../core/MarginaliaOverlay.tsx";

export interface ArticleReaderHighlightActions {
  readonly onCreate?: ((input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string;
  }) => void) | undefined;
  readonly onUpdate?: ((
    highlightId: HighlightId,
    patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string },
  ) => void) | undefined;
  readonly onDelete?: ((highlightId: HighlightId) => void) | undefined;
  readonly onAddComment?: ((highlightId: HighlightId, bodyMarkdown: string) => void | Promise<unknown>) | undefined;
  readonly onResolve?: ((highlightId: HighlightId) => void) | undefined;
  readonly onReopen?: ((highlightId: HighlightId) => void) | undefined;
  readonly onSelect?: ((highlightId: HighlightId) => void) | undefined;
  readonly onStatusFilterChange?: ((next: MarginaliaStatusFilter) => void) | undefined;
  readonly onSelectionQuoteChange?: ((quote: string | null) => void) | undefined;
  readonly onAnchorPositionsChange?: ((positions: readonly MarginaliaAnchorPosition[]) => void) | undefined;
}

export interface ArticleReaderAgentActions {
  readonly onAskAgent?: ((anchor: SelectionAnchor) => void) | undefined;
  readonly onSendToAgent?: ((
    highlightId: HighlightId,
    options?: {
      readonly bridgeSessionId?: BridgeSessionId | null | undefined;
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly bodyMarkdown?: string | undefined;
    },
  ) => void | Promise<unknown>) | undefined;
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly batchSendingHighlights?: boolean | undefined;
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
  ) => Promise<SendHighlightToAgentResult>) | undefined;
}
