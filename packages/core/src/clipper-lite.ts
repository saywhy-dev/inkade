/**
 * Zod-free `@inkade/core` subpath for injected/lightweight hosts (Clipper content scripts).
 *
 * Every symbol here is re-exported from a pure shared module — no business logic is duplicated.
 * Importing this entry must never evaluate a `z.*` schema constructor: the Clipper page-UI
 * budget is verified by `verify-bundles.ts` with a hard zod marker ban.
 */
export {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  type DocumentId,
  type EntityCommentId,
  type ProjectId,
  type SpaceId,
  type TaskId,
} from "./ids-pure.ts";
export {
  DEFAULT_HOST_KIND,
  DEFAULT_SERVER_PORT,
  DEFAULT_SERVER_URL,
  formatHostDisplayName,
  getHostBadgeTone,
  getHostInitials,
  isNeutralHostKind,
  normalizeHostKind,
  type AdeKind,
  type HostBadgeTone,
} from "./hosts-pure.ts";
export {
  deduplicateTags,
  emptyStringToUndefined,
  normalizeTagKey,
  parseBooleanLike,
  parseTagListInput,
  stripTagPrefix,
} from "./normalizers-pure.ts";
export {
  ACCENT_PRESETS,
  ICON_PACK_PREFERENCES,
  READER_FONT_FAMILIES,
  READER_MEASURES,
  SHELL_STYLES,
  THEME_PREFERENCES,
  TYPESET_PRESETS,
  UI_SKIN_IDS,
  isEnumValue,
  type AccentPreset,
  type IconPackPreferencePref,
  type ReaderFontFamilyPref,
  type ReaderMeasurePref,
  type ShellStyle,
  type ThemePreference,
  type TypesetPreset,
  type UiSkinIdPref,
} from "./preferences-pure.ts";
export {
  COMMENT_COLOR_SPEC_MAP,
  COMMENT_COLOR_SPECS,
  getCommentColorSpec,
  normalizeCommentColor,
  type CommentColorSpec,
} from "./comment-colors-pure.ts";
export {
  buildHighlightContextFromText,
  DEFAULT_HIGHLIGHT_CONTEXT_CHARS,
  matchHighlightAnchor,
  matchHighlightAnchorContextual,
  matchHighlightAnchorWithIndex,
  MAX_HIGHLIGHT_CONTEXT_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "./clipper/anchor-matcher.ts";
export type { AnchorMatchResult, AnchorSpec, NormalizedTextIndex } from "./clipper/anchor-index.ts";
export { normalizeClipUrl } from "./clipper/url.ts";
export { ignoreExpectedError } from "./errors.ts";
export { safeDecodeUriComponent } from "./url-pure.ts";
export { sha256Hex } from "./sync/hash.ts";
export {
  computeReadingStats,
  stripMarkdownToExcerpt,
  truncateText,
  type ReadingStats,
} from "./text.ts";

export type { EntityRef, EntityType, HighlightColor } from "./types/common.ts";
export { AUDIT_PRINCIPAL_KINDS, type AuditPrincipalKind } from "./types/common-pure.ts";
export { COMMENT_ANCHOR_KINDS, type CommentAnchorKind } from "./types/entity-comment-pure.ts";
export type {
  CommentColor,
  CommentStatus,
  EntityCommentRecord,
} from "./types/entity-comment.ts";
export type { Space } from "./types/space.ts";
export {
  CLIPPER_PROPERTY_TYPES,
  CLIPPER_TEMPLATE_BEHAVIORS,
  CLIPPER_TEMPLATE_MARKER,
  parseClipperTemplateFromDocumentTemplate,
  parseClipperTemplatePure,
  serializeClipperTemplateToDocumentTemplate,
  type ClipperPropertyMapping,
  type ClipperPropertyType,
  type ClipperTemplate,
  type ClipperTemplateBehavior,
  type ClipperTemplateTrigger,
} from "./clipper/templates-pure.ts";
export type { ClipLookupResult } from "./clipper/templates.ts";
export { matchClipperTrigger } from "./clipper/trigger-matcher.ts";
