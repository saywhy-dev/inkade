export {
  ADE_STATUS_META,
  AdeThreadChip,
  formatAdeKindLabel,
  type AdeThreadChipProps,
} from "./AdeThreadChip.tsx";
export {
  readBindingAnchorString,
  readBindingHeadingSlug,
  readBindingQuote,
} from "./ade-status.ts";
export {
  AGENT_MENTION_SYNTAX_REGEX,
  applyAgentMentionSelection,
  applyCandidateMentionToDraft,
  buildAgentMentionCandidates,
  buildStructuredCommentReplyPayload,
  detectAgentMentionTrigger,
  extractAgentMentions,
  formatAgentMentionMarkdown,
  hasActiveAgentSurface,
  hasOnlineBridgeConsumer,
  isBindingActiveForAgentMention,
  resolveActiveAgentMentionBindingId,
  type AgentMentionCandidate,
  type AgentMentionTrigger,
  type ParsedAgentMention,
  type StructuredCommentMentionOutput,
} from "./agent-mention.ts";
export {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
} from "./MarginaliaReplyParts.tsx";
export {
  useAgentMentionComposer,
  type AgentMentionComposerState,
  type UseAgentMentionComposerOptions,
} from "./useAgentMentionComposer.ts";
export {
  DocumentCanvasFrame,
  useIsMdUp,
  type DocumentCanvasFrameProps,
} from "./DocumentCanvasFrame.tsx";
export { DocumentFindBar, type DocumentFindBarProps } from "./DocumentFindBar.tsx";
export {
  EditorPortal,
  type EditorPortalAnchor,
  type EditorPortalProps,
} from "./EditorPortal.tsx";
export {
  FloatingTriggerMenu,
  toDomRect,
  type FloatingTriggerMenuProps,
  type RectLike,
} from "./FloatingTriggerMenu.tsx";
export {
  COMMENT_COLOR_SPECS,
  COMMENT_COLOR_SPEC_MAP,
  computeMarginaliaLayout,
  estimateMarginaliaCardHeight,
  filterMarginaliaComments,
  formatCommentsReviewMarkdown,
  formatCommentsSourcedMarkdown,
  formatThreadReceiptInfo,
  getCommentColorSpec,
  MarginaliaOverlay,
  matchHighlightAnchor,
  normalizeCommentColor,
  partitionMarginaliaComments,
  readCommentMarkId,
  resolveCommentBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type BatchSendCommentsMode,
  type CommentColorSpec,
  type CommentReplyMentionContext,
  type CommentWakeDeliveryTarget,
  type DispatchEntityCommentResult,
  type EstimateMarginaliaHeightOptions,
  type LinkedCommentTaskSummary,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaOverlayProps,
  type MarginaliaPositionedItem,
  type MarginaliaSharedUiProps,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
  type ResolveMarginaliaCollisionOptions,
} from "./MarginaliaOverlay.tsx";
export {
  MarginaliaBatchBar,
  type MarginaliaBatchBarProps,
} from "./MarginaliaBatchBar.tsx";
export {
  computeClampedInlinePopoverCoords,
  MarginaliaInlineLayer,
  MarginaliaInlinePopover,
  resolveClickedCommentMark,
  type MarginaliaInlineAnchorTarget,
  type MarginaliaInlineLayerProps,
  type MarginaliaInlinePopoverProps,
} from "./MarginaliaInlinePopover.tsx";
export {
  MarginaliaInlineAnchorBadges,
  measureCommentInlineBadges,
  type MarginaliaInlineAnchorBadgesProps,
  type MarginaliaInlineBadgeLayout,
} from "./marginalia-surfaces.tsx";
export {
  MarginaliaBatchHeaderToggle,
  MarginaliaFilterBar,
} from "./MarginaliaStatusFilterBar.tsx";
export { useMarginaliaCardRenderer } from "./useMarginaliaCardRenderer.tsx";
export {
  useMarginaliaSelection,
  type MarginaliaSelectionOptions,
} from "./useMarginaliaSelection.ts";
export {
  MarginaliaHighlightCard,
  type MarginaliaCommentCardActions,
  type MarginaliaCommentCardItem,
  type MarginaliaCommentCardSlots,
  type MarginaliaCommentCardState,
  type MarginaliaHighlightCardProps,
} from "./MarginaliaHighlightCard.tsx";
export {
  exportMermaidPng,
  exportMermaidSvg,
  MermaidZoomDialog,
  useMermaidDiagramSvg,
  type MermaidZoomDialogProps,
  type UseMermaidDiagramSvgOptions,
  type UseMermaidDiagramSvgResult,
} from "./MermaidZoomView.tsx";
export {
  computeSelectionAnchorRect,
  SelectionActionBar,
  type SelectionActionBarProps,
  type SelectionAnchorRect,
} from "./SelectionActionBar.tsx";
export {
  DEFAULT_TYPOGRAPHY_PREFS,
  TypographyPopover,
  TypographySettingsPanel,
  type ReaderTypographyPrefs,
  type TypographyPopoverProps,
} from "./TypographyPopover.tsx";
export {
  InkadeArtifactBlock,
  type InkadeArtifactBlockProps,
} from "./blocks/InkadeArtifactBlock.tsx";
export {
  InkadePendingBlock,
  type InkadePendingBlockProps,
} from "./blocks/InkadePendingBlock.tsx";
export {
  InkadeViewBlock,
  type EditorWorkspaceDocSummary,
  type InkadeViewBlockProps,
} from "./blocks/InkadeViewBlock.tsx";
export {
  buildStandaloneDocumentHtml,
  renderExportMarkdownToHtml,
  triggerDocxFileDownload,
  triggerHtmlFileDownload,
  type StandaloneHtmlExportInput,
} from "./document-export.ts";
export {
  createInkadeMarkdownHtmlProcessor,
  createInkadeMarkdownUrlTransform,
  createInkadeRehypePlugins,
  createInkadeRemarkPlugins,
  INKADE_BLOCK_REF_REGEX,
  INKADE_CALLOUT_HEADER_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  parseWikilinkInner,
  remarkInkadeAgentMentions,
  remarkInkadeCallouts,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
  type GfmCalloutKind,
  type InkadeRehypeOptions,
  type InkadeRemarkOptions,
  type MdastBlockquoteNode,
  type MdastLinkNode,
  type MdastNode,
  type MdastParagraphNode,
  type MdastRoot,
  type MdastTextNode,
  type ParsedWikilink,
} from "./markdown-pipeline.ts";
export {
  sanitizeExternalHtml,
  sanitizeMarkdownRawHtml,
  sanitizeMermaidChart,
} from "./html-sanitize.ts";
export {
  buildMermaidCacheKey,
  getCachedMermaidSvg,
  renderMermaidDiagram,
  sanitizeMermaidSvg,
  setCachedMermaidSvg,
} from "./mermaid-theme.ts";
export {
  ensureCodeTokens,
  ensureShikiLanguage,
  getCachedShikiHtml,
  getShikiHighlighter,
  highlightCodeToHtml,
  PRIORITY_SHIKI_LANGUAGES,
  resolveShikiLanguage,
  SHIKI_SUPPORTED_LANGUAGES,
  tokenizeCodeSync,
  type ShikiThemeKind,
} from "./shiki-highlighter.ts";
export {
  createFrameSlicedQueue,
  useViewportDeferred,
  yieldToBrowserFrame,
  type ViewportDeferredOptions,
} from "./viewport-deferred.ts";
export {
  DiffViewer,
  type DiffViewerProps,
} from "./track-changes/DiffViewer.tsx";
export {
  InlineTrackChangesViewer,
  type InlineTrackChangesViewerProps,
} from "./track-changes/InlineTrackChangesViewer.tsx";
export {
  ReviewHeaderBar,
  ReviewKeyboardLegend,
  type ReviewHeaderBarProps,
} from "./track-changes/ReviewHeaderBar.tsx";
export {
  SuggestionHunkCard,
  type SuggestionHunkCardProps,
  type SuggestionViewMode,
} from "./track-changes/SuggestionHunkCard.tsx";
export {
  ReviewViewModeBar,
  type ReviewViewModeBarProps,
} from "./track-changes/ReviewViewModeBar.tsx";
export {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
} from "@inkade/core/pure";
export type {
  InlineReviewSegment,
  InlineTokenDiff,
  SuggestionDecision,
  SuggestionHunk,
} from "@inkade/core";
export {
  applyHunkDecisionWithHistory,
  findNextReviewHunkIndex,
  undoLastHunkDecision,
  type ReviewHistoryEntry,
  type ReviewSessionState,
} from "./track-changes/review-session.ts";
export { getAdeStatusLabel } from "./ade-status.ts";
export {
  formatDocumentKindLabel,
  getDocumentKindLabelMap,
} from "./document-kind-labels.ts";
export {
  ARTICLE_BLOCK_TYPE_MAP,
  ARTICLE_BLOCK_TYPES,
  BLOCK_ACTION_DESCRIPTORS,
  BLOCK_TURN_INTO_OPTIONS,
  INLINE_MARK_ACTIONS,
  type BlockHandleActionDescriptor,
  type BlockHandleActionId,
  type BlockTypeActionSpec,
  type InlineFormattingActionSpec,
  type InlineFormattingMarkId,
  type ToolbarBlockGroup,
} from "./editor-actions.ts";
export {
  BoundedLruCache,
  deriveExtractedDocTitle,
  findWorkspaceDocByTarget,
  formatCompactTimeHm,
  formatIsoDatePrefix,
  parseTableCellNumber,
  useCopyFeedback,
  type InkadeTranslate,
  type SearchableWorkspaceDocLike,
  type UseCopyFeedbackResult,
} from "./editor-formatters.ts";
export {
  EditorSurfaceContext,
  useEditorSurface,
  type EditorSurfaceContextValue,
} from "./editor-surface-context.tsx";
export type {
  PromoteChecklistToTaskHandler,
  PromotedTaskEmbedResult,
  QuickCreateTaskEmbedHandler,
  TaskEmbedSummary,
} from "./task-embed-types.ts";
export {
  ARTICLE_TYPOGRAPHY_EXTENSION,
  createInkadeBaseExtensions,
  createInkadeSmartPasteExtension,
  InkadeHighlightMark,
  InkadeMarkdownPasteExtension,
  InkadeTaskItem,
  InkadeWikilinkExtension,
  looksLikeBlockMarkdown,
  withWikilinkNodeView,
  type BareUrlPastePayload,
  type CreateInkadeBaseExtensionsOptions,
  type InkadeEditorPreset,
  type InkadeSmartPasteOptions,
  type InkadeWikilinkOptions,
} from "./extensions/index.ts";
export {
  buildMentionDateTriggerItems,
  computeMentionDateCandidates,
  detectEditorTrigger,
  triggersEqual,
  useTriggerNavigation,
  type MentionDateCandidate,
  type MentionDateTriggerCandidate,
  type MentionDocumentCandidate,
  type SlashCommandCategory,
  type SlashCommandItem,
  type TriggerCandidate,
  type TriggerKeyboardState,
  type TriggerMatch,
  type UseTriggerNavigationOptions,
} from "./triggers/index.ts";
export {
  normalizeExternalUrl,
  normalizeImageUrl,
  parseInternalDocumentHref,
} from "./url-utils.ts";
