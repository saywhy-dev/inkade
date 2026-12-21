export { ArticleEditor, type ExtendedArticleEditorProps } from "./ArticleEditor.tsx";
export { EditorMarqueeSelection, type EditorMarqueeSelectionProps } from "./EditorMarqueeSelection.tsx";
export {
  EditorSurfaceContext,
  useEditorSurface,
  type EditorSurfaceContextValue,
} from "../core/editor-surface-context.tsx";
export { ARTICLE_MARKDOWN_EXTENSIONS } from "./extensions/article-markdown-extensions.ts";
export {
  AdeThreadChipExtension,
  type AdeThreadChipExtensionOptions,
} from "./extensions/ade-thread-chip-extension.tsx";
export {
  AgentMentionExtension,
  type AgentMentionExtensionOptions,
  CALLOUT_KINDS,
  createArticleEditorExtensions,
  createInkadeTaskExtension,
  InkadeArtifactExtension,
  InkadeCalloutExtension,
  InkadeCodeBlockExtension,
  InkadeColumnExtension,
  InkadeColumnsExtension,
  InkadeHighlightMark,
  InkadeImageExtension,
  InkadeInlineMathExtension,
  InkadeMathBlockExtension,
  InkadeNodeRangeExtension,
  InkadePendingExtension,
  InkadeSearchReplaceExtension,
  InkadeSpeakerNoteExtension,
  InkadeTaskExtension,
  InkadeToggleExtension,
  InkadeViewExtension,
  InkadeWikilinkExtension,
  searchReplacePluginKey,
  type CreateEditorExtensionsOptions,
  type InkadeTaskExtensionOptions,
  type InkadeWikilinkOptions,
  type SearchMatchRange,
  type SearchReplacePluginState,
} from "./extensions/index.ts";
export { InkadeTableCell, InkadeTableHeader } from "./extensions/create-extensions.ts";
export {
  computeMentionDateCandidates,
  detectEditorTrigger,
  normalizeExternalUrl,
  normalizeImageUrl,
  sanitizeSerializedMarkdown,
  scoreSlashCommand,
  unescapeTemplateMustaches,
  type MentionDateCandidate,
} from "./markdown-utils.ts";
export {
  executeArticleEditorCommand,
  insertTextAtArticleEditorTrigger,
} from "./article-editor/article-commands.ts";
export {
  clearArticleEditorFind,
  createEmptyArticleSelectionState,
  detectArticleEditorTrigger,
  readArticleEditorSelectionRange,
  readArticleEditorSelectionState,
  setArticleEditorFindQuery,
  setArticleEditorImeSuppressed,
  setArticleEditorSelectionRange,
  stepArticleEditorFindMatch,
  subscribeArticleEditorSelection,
} from "./article-editor/article-selection-state.ts";
export type {
  ArticleEditorHandle,
  ArticleEditorProps,
  ArticleFindMatchReport,
  ArticleFindOptions,
  ArticleImeSuppressionOptions,
  ArticleSelectionRange,
  ArticleTriggerInsertInput,
  BlockTurnIntoTarget,
  ExecuteArticleCommandOptions,
  ImageAlignPreset,
  ImageWidthPreset,
  MentionDocumentCandidate,
  SlashCommandCategory,
  SlashCommandItem,
  TriggerCandidate,
  TriggerMatch,
} from "./types.ts";
