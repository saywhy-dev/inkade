export { ArticleEditor, type ExtendedArticleEditorProps } from "./ArticleEditor.tsx";
export { EditorMarqueeSelection, type EditorMarqueeSelectionProps } from "./EditorMarqueeSelection.tsx";
export {
  EditorSurfaceContext,
  useEditorSurface,
  type EditorSurfaceContextValue,
} from "../core/editor-surface-context.tsx";
export {
  AdeThreadChipExtension,
  type AdeThreadChipExtensionOptions,
} from "./extensions/ade-thread-chip-extension.tsx";
export {
  CALLOUT_KINDS,
  createArticleEditorExtensions,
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
  InkadeToggleExtension,
  InkadeViewExtension,
  InkadeWikilinkExtension,
  searchReplacePluginKey,
  type CreateEditorExtensionsOptions,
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
export type {
  ArticleEditorHandle,
  ArticleEditorProps,
  BlockTurnIntoTarget,
  ImageAlignPreset,
  ImageWidthPreset,
  MentionDocumentCandidate,
  SlashCommandCategory,
  SlashCommandItem,
  TriggerCandidate,
  TriggerMatch,
} from "./types.ts";
