import {
  asHighlightId,
  type AdeThreadBinding,
  type ArtifactSandboxTicket,
  type BatchSendHighlightsMode,
  type BridgeSessionId,
  type BridgeSessionRecord,
  type DocumentArtifactId,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightColor,
  type HighlightComment,
  type HighlightId,
  type SelectionAnchor,
  type SendHighlightToAgentResult,
  type Space,
  type SubmitArtifactCommentInput,
  type ThreadBindingId,
  type ViewQueryRequestInput,
  type ViewQueryResponse,
} from "@inkade/core";
import { ArticleEditor, type ArticleEditorHandle } from "@inkade/editor/article";
import {
  MarginaliaInlineLayer,
  MarginaliaOverlay,
  partitionMarginaliaHighlights,
  resolveClickedHighlightMark,
  useIsMdUp,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaInlineAnchorTarget,
  type MarginaliaStatusFilter,
  type ReaderTypographyPrefs,
} from "@inkade/editor/core";
import type { LinkedHighlightTaskSummary } from "./document-marginalia-bridge.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { GridDisclosure } from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";

export interface DocumentArticleEditSessionProps {
  readonly doc: DocumentRecord;
  readonly editorSessionKey?: string | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
  readonly findOpen: boolean;
  readonly hasConflict: boolean;
  readonly isDirty: boolean;
  readonly isReadOnly: boolean;
  readonly saving: boolean;
  readonly editorMode: "rich" | "source";
  readonly showFormatBar: boolean;
  readonly typographyPrefs: ReaderTypographyPrefs;
  readonly effectiveTheme: "light" | "dark";
}

export interface DocumentArticleMarginaliaProps {
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly commentsByHighlightId: Readonly<Record<string, readonly HighlightComment[]>>;
  readonly bridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly activeHighlightId: HighlightId | null;
  readonly linkedTasksByHighlightId?: Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> | undefined;
  readonly marginRailActive?: boolean | undefined;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly replyingHighlightId: HighlightId | null;
  readonly sendingHighlightId: HighlightId | null;
  readonly batchSending?: boolean | undefined;
}

export interface DocumentArticleWorkspaceProps {
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly templates: React.ComponentProps<typeof ArticleEditor>["templates"];
}

export interface DocumentArticleEditActions {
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
  readonly onBatchSendHighlights?: ((input: {
    readonly highlightIds: readonly HighlightId[];
    readonly mode: BatchSendHighlightsMode;
  }) => void | Promise<unknown>) | undefined;
  readonly onShowToolbarChange: (show: boolean) => void;
  readonly onStatusFilterChange: (next: MarginaliaStatusFilter) => void;
  readonly onConvertToTask?: ((hl: DocumentHighlight) => void | Promise<unknown>) | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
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

export interface DocumentArticleEditStageProps {
  readonly session: DocumentArticleEditSessionProps;
  readonly marginalia: DocumentArticleMarginaliaProps;
  readonly workspace: DocumentArticleWorkspaceProps;
  readonly actions: DocumentArticleEditActions;
}

function MobileEditInlineMarginalia({
  doc,
  marginalia,
  actions,
  isReadOnly,
  shouldSubmitReplyOnKeyDown,
}: {
  readonly doc: DocumentRecord;
  readonly marginalia: DocumentArticleMarginaliaProps;
  readonly actions: DocumentArticleEditActions;
  readonly isReadOnly: boolean;
  readonly shouldSubmitReplyOnKeyDown: (event: React.KeyboardEvent) => boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(true);
  const count =
    marginalia.highlights.length +
    marginalia.bindings.filter((b) => Boolean(b.selectionAnchor?.quote)).length;

  return (
    <div className="mt-4 md:hidden" data-testid="edit-mobile-marginalia">
      <button
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs font-medium text-foreground"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        <span>{t("reader.marginaliaCount", { count })}</span>
        {open ? (
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3.5 text-muted-foreground" />
        )}
      </button>
      <GridDisclosure duration="quick" open={open}>
        <MarginaliaOverlay
          activeHighlightId={marginalia.activeHighlightId}
          anchorPositions={marginalia.anchorPositions}
          batchSending={marginalia.batchSending}
          bindings={marginalia.bindings}
          bridgeSessions={marginalia.bridgeSessions}
          commentsByHighlightId={marginalia.commentsByHighlightId}
          deliveryReceipts={marginalia.deliveryReceipts}
          docMarkdown={doc.contentMarkdown}
          docTitle={doc.title}
          highlights={marginalia.highlights}
          linkedTasksByHighlightId={marginalia.linkedTasksByHighlightId}
          mode="inline"
          onAddComment={actions.onAddHighlightComment}
          onAskFromHighlight={actions.onAskFromHighlight}
          onBatchSendHighlights={actions.onBatchSendHighlights}
          onConvertToTask={actions.onConvertToTask}
          onDeleteHighlight={actions.onDeleteHighlight}
          onOpenBinding={actions.onOpenBinding}
          onReopenHighlight={actions.onReopenHighlight}
          onResolveHighlight={actions.onResolveHighlight}
          onSelectHighlight={actions.onScrollToHighlight}
          onSendToAgent={actions.onSendToAgent}
          onStatusFilterChange={actions.onStatusFilterChange}
          onToggleLinkedTask={actions.onToggleLinkedTask}
          onUpdateHighlight={actions.onUpdateHighlight}
          readOnly={isReadOnly}
          replyingHighlightId={marginalia.replyingHighlightId}
          sendingHighlightId={marginalia.sendingHighlightId}
          shouldSubmitOnKeyDown={shouldSubmitReplyOnKeyDown}
          statusFilter={marginalia.statusFilter}
        />
      </GridDisclosure>
    </div>
  );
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
      activeHighlightId={marginalia.activeHighlightId}
      bindings={marginalia.bindings}
      bridgeSessions={marginalia.bridgeSessions}
      commentsByHighlightId={marginalia.commentsByHighlightId}
      containerRef={editorHostRef}
      deliveryReceipts={marginalia.deliveryReceipts}
      docMarkdown={doc.contentMarkdown}
      docTitle={doc.title}
      enabled={enabled}
      highlights={marginalia.highlights}
      linkedTasksByHighlightId={marginalia.linkedTasksByHighlightId}
      measureKey={`${doc.id}:${doc.version}:${doc.contentMarkdown.length}:${typographyPrefs.fontFamily}:${typographyPrefs.fontSize}:${typographyPrefs.measure}`}
      onAddComment={actions.onAddHighlightComment}
      onAskFromHighlight={actions.onAskFromHighlight}
      onConvertToTask={actions.onConvertToTask}
      onDeleteHighlight={actions.onDeleteHighlight}
      onOpenBinding={actions.onOpenBinding}
      onReopenHighlight={actions.onReopenHighlight}
      onResolveHighlight={actions.onResolveHighlight}
      onSelectHighlight={actions.onScrollToHighlight}
      onSendToAgent={actions.onSendToAgent}
      onTargetChange={onTargetChange}
      onToggleLinkedTask={actions.onToggleLinkedTask}
      onUpdateHighlight={actions.onUpdateHighlight}
      readOnly={isReadOnly}
      replyingHighlightId={marginalia.replyingHighlightId}
      sendingHighlightId={marginalia.sendingHighlightId}
      shouldSubmitOnKeyDown={shouldSubmitReplyOnKeyDown}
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
      activeHighlightId={marginalia.activeHighlightId}
      autosaveStatus={session.autosaveStatus} bindings={marginalia.bindings} borderless
      defaultShowToolbar={false} document={doc}
      editorSessionKey={session.editorSessionKey} findOpen={session.findOpen}
      fontSize={session.typographyPrefs.fontSize} hasVersionConflict={session.hasConflict}
      hideTopChrome highlights={marginalia.highlights} isDirty={session.isDirty} mentionDocuments={workspace.workspaceDocs}
      mode={session.editorMode} onAiRewriteStream={actions.onAiRewriteStream} onAskAgent={actions.onAskAgent}
      onBindAdeThread={actions.onBindAdeThread} onChangeMarkdown={actions.onChangeMarkdown}
      onCreateHighlight={actions.onCreateHighlight} onCreateLinkedDocument={actions.onCreateLinkedDocument}
      onCreateMissingDoc={actions.onCreateMissingDoc} onDirtyChange={actions.onDirtyChange}
      onDispatchAde={actions.onDispatchAde} onExtractBlockToDocument={actions.onExtractBlockToDocument}
      onFindOpenChange={actions.onFindOpenChange} onFocusTitle={actions.onFocusTitle}
      onHighlightSelection={actions.onHighlightSelection} onIssueArtifactTicket={actions.onIssueArtifactTicket}
      onModeChange={actions.onModeChange} onOpenAiSettings={actions.onOpenAiSettings}
      onOpenBinding={actions.onOpenBinding} onOpenDocument={actions.onOpenDocument}
      onOpenSecuritySettings={actions.onOpenSecuritySettings} onOpenWikilink={actions.onOpenWikilink}
      onQueryInkadeView={actions.onQueryInkadeView} onResolveConflict={actions.onResolveConflict}
      onSave={actions.onSave} onSelectHighlight={actions.onSelectHighlight}
      onShowToolbarChange={actions.onShowToolbarChange} onSubmitArtifactComment={actions.onSubmitArtifactComment}
      onUploadError={actions.onUploadError} onUploadFile={actions.onUploadFile}
      paperMode={session.typographyPrefs.paper} readerFont={session.typographyPrefs.fontFamily}
      readerMeasure={session.typographyPrefs.measure} ref={session.editorRef} saving={session.saving}
      serverSyncToken={doc.updatedAt} showToolbar={session.showFormatBar} spaces={workspace.spaces}
      stripDuplicateTitle suppressInnerSepiaBox templates={workspace.templates}
      theme={session.effectiveTheme} workspaceDocs={workspace.workspaceDocs}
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
  const isMdUp = useIsMdUp();
  const sendMessageKey = useSendMessageKey();
  const [inlinePopoverTarget, setInlinePopoverTarget] = useState<MarginaliaInlineAnchorTarget | null>(null);
  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const { anchoredHighlights } = partitionMarginaliaHighlights(marginalia.highlights);
  const hasMarginalia =
    marginalia.highlights.length > 0 || marginalia.bindings.some((b) => Boolean(b.selectionAnchor?.quote));
  const inlineMarginaliaEnabled =
    !marginalia.marginRailActive && session.editorMode === "rich" && anchoredHighlights.length > 0;

  const handleHostClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!inlineMarginaliaEnabled) return;
      const markEl = resolveClickedHighlightMark(event.target);
      if (!markEl) return;
      const hlId = markEl.getAttribute("data-highlight-id")?.trim();
      if (!hlId) return;
      const parsedId = asHighlightId(hlId);
      if (!anchoredHighlights.some((hl) => hl.id === parsedId)) return;
      actions.onSelectHighlight(parsedId);
      setInlinePopoverTarget({
        highlightId: parsedId,
        anchorRect: markEl.getBoundingClientRect(),
        anchorElement: markEl,
      });
    },
    [actions, anchoredHighlights, inlineMarginaliaEnabled],
  );

  return (
    <div className="relative min-w-0 max-w-full" onClick={handleHostClick} ref={session.editorHostRef}>
      <EditArticleEditorSurface
        actions={actions}
        marginalia={marginalia}
        session={session}
        workspace={workspace}
      />
      {!isMdUp && hasMarginalia ? (
        <MobileEditInlineMarginalia
          actions={actions}
          doc={doc}
          isReadOnly={session.isReadOnly}
          marginalia={marginalia}
          shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
        />
      ) : null}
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
