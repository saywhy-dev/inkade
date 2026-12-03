export {
  ADE_STATUS_META,
  AdeThreadChip,
  formatAdeKindLabel,
  type AdeThreadChipProps,
} from "./AdeThreadChip.tsx";
export { DocumentFindBar, type DocumentFindBarProps } from "./DocumentFindBar.tsx";
export {
  FloatingTriggerMenu,
  toDomRect,
  type FloatingTriggerMenuProps,
  type RectLike,
} from "./FloatingTriggerMenu.tsx";
export {
  estimateMarginaliaCardHeight,
  filterMarginaliaHighlights,
  formatThreadReceiptInfo,
  HIGHLIGHT_COLOR_SWATCHES,
  MarginaliaOverlay,
  matchHighlightAnchor,
  resolveHighlightBinding,
  resolveMarginaliaCollisions,
  type AnchorMatchResult,
  type AnchorSpec,
  type EstimateMarginaliaHeightOptions,
  type MarginaliaAnchorPosition,
  type MarginaliaDeliveryReceipt,
  type MarginaliaLayoutItem,
  type MarginaliaOverlayProps,
  type MarginaliaPositionedItem,
  type MarginaliaReceiptSummary,
  type MarginaliaStatusFilter,
} from "./MarginaliaOverlay.tsx";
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
  buildMermaidCacheKey,
  getCachedMermaidSvg,
  renderMermaidDiagram,
  sanitizeMermaidSvg,
  setCachedMermaidSvg,
} from "./mermaid-theme.ts";
export {
  getPropertyOptionColorStyle,
  PROPERTY_OPTION_COLOR_STYLES,
  PropertyOptionPill,
} from "./property-option-badge.tsx";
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
  buildSplitRows,
  buildUnifiedRows,
  DiffViewer,
  type DiffViewerProps,
  type SplitDiffRow,
  type UnifiedDiffRow,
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
} from "./track-changes/SuggestionHunkCard.tsx";
export {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
  type InlineReviewSegment,
  type InlineTokenDiff,
  type SuggestionDecision,
  type SuggestionHunk,
} from "./track-changes/diff-model.ts";
export {
  applyHunkDecisionWithHistory,
  findNextReviewHunkIndex,
  isReviewShortcutEditableTarget,
  undoLastHunkDecision,
  type ReviewHistoryEntry,
  type ReviewSessionState,
} from "./track-changes/review-session.ts";
export {
  createInkadeYjsProseMirrorPlugins,
  InkadeYjsCollaborationExtension,
  prosemirrorToYXmlFragment,
  yjsRedoCommand,
  yjsUndoCommand,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
  type InkadeYjsCollaborationOptions,
} from "./yjs-prosemirror.ts";
