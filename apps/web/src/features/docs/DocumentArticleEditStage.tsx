import type {
  AdeThreadBinding,
  ArtifactSandboxTicket,
  BatchSendHighlightsMode,
  BridgeSessionId,
  BridgeSessionRecord,
  DocumentArtifactId,
  DocumentHighlight,
  DocumentRecord,
  DocumentSummary,
  HighlightColor,
  HighlightComment,
  HighlightId,
  SelectionAnchor,
  SendHighlightToAgentResult,
  Space,
  SubmitArtifactCommentInput,
  ThreadBindingId,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import { ArticleEditor, type ArticleEditorHandle } from "@inkade/editor/article";
import {
  MarginaliaOverlay,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaStatusFilter,
} from "@inkade/editor/core";
import type { ReaderTypographyPrefs } from "@inkade/editor/core";
import type React from "react";
import { useCallback } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";

export interface DocumentArticleEditStageProps {
  readonly doc: DocumentRecord;
  readonly editorSessionKey?: string | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly activeHighlightId: HighlightId | null;
  readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
  readonly bindings: readonly AdeThreadBinding[];
  readonly highlights: readonly DocumentHighlight[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>>;
  readonly bridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly highlightStatusFilter: MarginaliaStatusFilter;
  readonly replyingHighlightId: HighlightId | null;
  readonly sendingHighlightId: HighlightId | null;
  readonly batchSendingHighlights?: boolean | undefined;
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly editorAnchorPositions: readonly MarginaliaAnchorPosition[];
  readonly findOpen: boolean;
  readonly hasConflict: boolean;
  readonly isDirty: boolean;
  readonly isReadOnly: boolean;
  readonly saving: boolean;
  readonly showInlineMarginalia: boolean;
  readonly showRailMarginalia: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly effectiveTheme: "light" | "dark";
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly templates: React.ComponentProps<typeof ArticleEditor>["templates"];
  readonly onAiRewriteStream: NonNullable<React.ComponentProps<typeof ArticleEditor>["onAiRewriteStream"]>;
  readonly onAskAgent: (anchor: SelectionAnchor) => void;
  readonly onAskFromHighlight: (hl: DocumentHighlight) => void;
  readonly onBindAdeThread: (query: string) => void;
  readonly onChangeMarkdown: (next: string) => void;
  readonly onDirtyChange?: (() => void) | undefined;
  readonly onCreateHighlight: NonNullable<React.ComponentProps<typeof ArticleEditor>["onCreateHighlight"]>;
  readonly onCreateLinkedDocument: NonNullable<React.ComponentProps<typeof ArticleEditor>["onCreateLinkedDocument"]>;
  readonly onCreateMissingDoc: (title: string) => void;
  readonly onDeleteHighlight: (id: HighlightId) => void;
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
  readonly onOpenWikilink: (slugOrTitle: string, event?: React.MouseEvent) => void;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => Promise<ViewQueryResponse>;
  readonly onReopenHighlight: (highlightId: HighlightId) => void;
  readonly onResolveConflict: () => void;
  readonly onResolveHighlight: (highlightId: HighlightId) => void;
  readonly onSave: (markdown: string, expectedVersion: number) => void;
  readonly onSelectHighlight: (hlId: HighlightId) => void;
  readonly onScrollToHighlight: (hlId: HighlightId) => void;
  readonly onSendToAgent: (
    highlightId: HighlightId,
    options?: {
      readonly bridgeSessionId?: BridgeSessionId | null | undefined;
      readonly bindingId?: ThreadBindingId | null | undefined;
      readonly bodyMarkdown?: string | undefined;
    },
  ) => void | Promise<unknown>;
  readonly onAddHighlightComment: (highlightId: HighlightId, bodyMarkdown: string) => void | Promise<unknown>;
  readonly onShowToolbarChange: (show: boolean) => void;
  readonly onStatusFilterChange: (next: MarginaliaStatusFilter) => void;
  readonly onSubmitArtifactComment: (
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ) => Promise<SendHighlightToAgentResult>;
  readonly onUpdateHighlight: (
    highlightId: HighlightId,
    patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string },
  ) => void;
  readonly onUploadError?: React.ComponentProps<typeof ArticleEditor>["onUploadError"];
  readonly onUploadFile: NonNullable<React.ComponentProps<typeof ArticleEditor>["onUploadFile"]>;
}

export function DocumentArticleEditStage(props: DocumentArticleEditStageProps): React.ReactElement {
  const { doc, highlights, bindings } = props;
  const sendMessageKey = useSendMessageKey();
  // Highlight replies (document comment box) honor the shared "send message key" preference.
  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const hasMarginalia = highlights.length > 0 || bindings.some((b) => Boolean(b.selectionAnchor?.quote));

  const sharedMarginaliaProps = {
    activeHighlightId: props.activeHighlightId,
    anchorPositions: props.editorAnchorPositions,
    batchSending: props.batchSendingHighlights,
    bindings,
    bridgeSessions: props.bridgeSessions,
    commentsByHighlightId: props.commentsByHighlightId,
    deliveryReceipts: props.deliveryReceipts,
    docMarkdown: doc.contentMarkdown,
    docTitle: doc.title,
    highlights,
    onAddComment: props.onAddHighlightComment,
    onAskFromHighlight: props.onAskFromHighlight,
    onBatchSendHighlights: props.onBatchSendHighlights,
    onDeleteHighlight: props.onDeleteHighlight,
    onOpenBinding: props.onOpenBinding,
    onReopenHighlight: props.onReopenHighlight,
    onResolveHighlight: props.onResolveHighlight,
    onSelectHighlight: props.onScrollToHighlight,
    onSendToAgent: props.onSendToAgent,
    onStatusFilterChange: props.onStatusFilterChange,
    onUpdateHighlight: props.onUpdateHighlight,
    readOnly: props.isReadOnly,
    replyingHighlightId: props.replyingHighlightId,
    shouldSubmitOnKeyDown: shouldSubmitReplyOnKeyDown,
    sendingHighlightId: props.sendingHighlightId,
    statusFilter: props.highlightStatusFilter,
  };

  return (
    <div className="flex min-w-0 max-w-full items-start gap-6">
      <div className="min-w-0 max-w-full flex-1" ref={props.editorHostRef}>
        <ArticleEditor
          activeHighlightId={props.activeHighlightId}
          autosaveStatus={props.autosaveStatus}
          bindings={bindings}
          borderless
          defaultShowToolbar={false}
          document={doc}
          editorSessionKey={props.editorSessionKey}
          findOpen={props.findOpen}
          fontSize={props.typographyPrefs.fontSize}
          hasVersionConflict={props.hasConflict}
          hideTopChrome
          highlights={highlights}
          isDirty={props.isDirty}
          mentionDocuments={props.workspaceDocs}
          mode={props.editorMode}
          onAiRewriteStream={props.onAiRewriteStream}
          onAskAgent={props.onAskAgent}
          onBindAdeThread={props.onBindAdeThread}
          onChangeMarkdown={props.onChangeMarkdown}
          onDirtyChange={props.onDirtyChange}
          onCreateHighlight={props.onCreateHighlight}
          onCreateLinkedDocument={props.onCreateLinkedDocument}
          onCreateMissingDoc={props.onCreateMissingDoc}
          onDispatchAde={props.onDispatchAde}
          onExtractBlockToDocument={props.onExtractBlockToDocument}
          onFindOpenChange={props.onFindOpenChange}
          onFocusTitle={props.onFocusTitle}
          onHighlightSelection={props.onHighlightSelection}
          onIssueArtifactTicket={props.onIssueArtifactTicket}
          onModeChange={props.onModeChange}
          onOpenAiSettings={props.onOpenAiSettings}
          onOpenBinding={props.onOpenBinding}
          onOpenDocument={props.onOpenDocument}
          onOpenSecuritySettings={props.onOpenSecuritySettings}
          onOpenWikilink={props.onOpenWikilink}
          onQueryInkadeView={props.onQueryInkadeView}
          onResolveConflict={props.onResolveConflict}
          onSave={props.onSave}
          onSelectHighlight={props.onSelectHighlight}
          onShowToolbarChange={props.onShowToolbarChange}
          onSubmitArtifactComment={props.onSubmitArtifactComment}
          onUploadError={props.onUploadError}
          onUploadFile={props.onUploadFile}
          paperMode={props.typographyPrefs.paper}
          readerFont={props.typographyPrefs.fontFamily}
          readerMeasure={props.typographyPrefs.measure}
          ref={props.editorRef}
          saving={props.saving}
          serverSyncToken={doc.updatedAt}
          showToolbar={props.showFormatBar}
          spaces={props.spaces}
          stripDuplicateTitle
          suppressInnerSepiaBox
          templates={props.templates}
          theme={props.effectiveTheme}
          workspaceDocs={props.workspaceDocs}
        />

        {props.showInlineMarginalia && hasMarginalia && (
          <MarginaliaOverlay {...sharedMarginaliaProps} mode="inline" />
        )}
      </div>

      {props.showRailMarginalia && hasMarginalia && (
        <div className="hidden flex-col gap-6 xl:flex">
          <MarginaliaOverlay {...sharedMarginaliaProps} mode="rail" />
        </div>
      )}
    </div>
  );
}
