/**
 * Zod-free, heavy-parser-free `@inkade/core` runtime subpath for `@inkade/sdk`,
 * `@inkade/editor-host`, and lightweight hosts that must not bundle `zod`, `remark`,
 * `unified`, `yaml`, `chrono-node`, `rrule-temporal`, or `gpt-tokenizer`.
 *
 * Every symbol is re-exported from its single-source pure module — zero duplicated logic
 * or domain literal definitions.
 */
export * from "./domain-constants-pure.ts";
export * from "./ids-pure.ts";
export { assertNever, defineLiteralSet } from "./domain-literals.ts";
export {
  ERROR_METADATA,
  INKADE_ERROR_CATEGORIES,
  INKADE_ERROR_CODES,
  InkadeError,
  ignoreExpectedError,
  resolveInkadeErrorCodeFromHttpStatus,
  type InkadeErrorCategory,
  type InkadeErrorCode,
  type InkadeErrorMetadata,
} from "./errors.ts";
export {
  EMBED_SAVE_STATES,
  INKADE_EMBED_PROTOCOL,
  parseInkadeToHostMessage,
  type EmbedSaveState,
  type InkadeToHostMessage,
} from "./embed-bridge-pure.ts";
export {
  decodeUtf8Base64Url,
  encodeUint8ArrayToBase64,
  encodeUtf8Base64Url,
} from "./base64.ts";
export { isPlainRecord } from "./utils/object.ts";
export { createKeyedMutex, type KeyedMutexRunner } from "./utils/keyed-mutex.ts";
export { isSafeExternalUrl, normalizeBaseUrl, tryParseOrigin } from "./utils/url.ts";
export {
  ACCENT_PRESETS,
  AGENDA_SLOT_DENSITIES,
  AGENDA_VIEW_MODES,
  DAILY_VIEW_MODES,
  DEFAULT_HOME_VIEWS,
  DEFAULT_PERSONAL_PROMPT_TEMPLATES,
  EFFECTIVE_THEMES,
  ICON_PACK_PREFERENCES,
  INBOX_TABS,
  MOTION_PROFILES,
  MOBILE_TAB_KEYS,
  PERSONAL_PROMPT_BUILT_IN_KEYS,
  PERSONAL_PROMPT_TEMPLATE_MAX_COUNT,
  PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH,
  PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH,
  PREFERRED_DARK_SURFACES,
  PREFERRED_LIGHT_SURFACES,
  PRIMARY_NAV_ITEM_IDS,
  READER_FONT_FAMILIES,
  READER_FONT_SIZES,
  READER_MEASURES,
  READER_PAPER_MODES,
  SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  SEND_MESSAGE_KEYS,
  SHELL_STYLES,
  SIDEBAR_BADGE_STYLES,
  SIDEBAR_MODES,
  SIDEBAR_SECTION_IDS,
  SURFACE_THEMES,
  TASKS_BOARD_GROUP_BYS,
  TASKS_GROUP_FILTERS,
  TASKS_QUICK_ADD_PRESETS,
  TASKS_STATUS_FILTERS,
  TASKS_VIEW_MODES,
  THEME_PREFERENCES,
  THREADS_VIEW_MODES,
  TYPESET_PRESETS,
  UI_DENSITIES,
  UI_SKIN_IDS,
  WEEK_START_DAYS,
  WORKSPACE_CANVAS_WIDTHS,
  cloneDefaultPersonalPromptTemplates,
  cloneDefaultUserPreferences,
  isEnumValue,
  makeEnumGuard,
  mergeUserPreferences,
  normalizePersonalPromptTemplates,
  normalizePrimaryNavOrder,
  type AccentPreset,
  type AgendaSlotDensity,
  type AgendaViewMode,
  type DailyViewMode,
  type DefaultHomeView,
  type EffectiveTheme,
  type IconPackPreferencePref,
  type InboxTabPref,
  type MotionProfile,
  type MobileTabKey,
  type PersonalPromptBuiltInKey,
  type PersonalPromptTemplate,
  type PreferredDarkSurface,
  type PreferredLightSurface,
  type PrimaryNavItemId,
  type PureUserPreferences,
  type PureUserPreferencesPatch,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type ReaderPaperModePref,
  type SavedViewBoardGroup,
  type SavedViewTaskStatusFilter,
  type SendMessageKey,
  type ShellStyle,
  type SidebarBadgeStyle,
  type SidebarMode,
  type SidebarSectionId,
  type SurfaceTheme,
  type TasksBoardGroupBy,
  type TasksGroupFilter,
  type TasksQuickAddPreset,
  type TasksStatusFilter,
  type TasksViewMode,
  type ThemePreference,
  type ThreadsViewMode,
  type TypesetPreset,
  type UiDensity,
  type UiSkinIdPref,
  type WeekStartDay,
  type WorkspaceCanvasWidth,
} from "./preferences-pure.ts";
export {
  deduplicateTags,
  emptyStringToUndefined,
  normalizeTagKey,
  parseBooleanLike,
  parseTagListInput,
  stripTagPrefix,
} from "./normalizers-pure.ts";
export {
  CUSTOM_ENTITY_TYPE_RE,
  isCustomEntityType,
  type CustomEntityType,
} from "./open-objects/custom-entity-type-pure.ts";
export { INKADE_EXPORT_RECEIPT_HEADERS } from "./types/export-constants.ts";
export {
  SYNC_OP_NAMES,
  formatSyncMutationLabel,
  resolveSyncOpMetadata,
} from "./sync/op-metadata.ts";
export {
  DOCUMENT_WRITE_JSON_MAX_BYTES,
  OUTLINE_BATCH_MAX_OPS,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OVERSIZE_ENTITY_BYTES,
  assertValidSyncGroupId,
  evaluateStagedUploadBudget,
  evaluateSyncPushRequestBudget,
  measureSyncPushHeaderBaseBytes,
  measureSyncPushRequestUtf8Bytes,
  projectSyncOpForWire,
} from "./sync/budgets.ts";
export {
  PROTOCOL_VERSION_MISMATCH,
  SYNC_PUSH_ERROR_CODES,
  checkSyncProtocolVersion,
  isPermanentSyncRejectionCode,
} from "./sync/protocol.ts";
export {
  MARKDOWN_MERGE3_STATUSES,
  SYNC_CHANGELOG_OPS,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_PULL_MODES,
} from "./types/sync.ts";
export { SYNC_WRITABLE_UPSERT_ENTITY_TYPES } from "./types/sync-ops.ts";
export { encodeUtf8, utf8ByteLength } from "./sync/utf8.ts";
export {
  ALL_TAG_REFERENCE_SITES,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_REGISTRY,
  ENTITY_SYNC_CLASSES,
  ENTITY_TYPE_MANIFEST_HASH,
  SPACE_SCOPED_ENTITY_TYPES,
  WORKSPACE_SCOPED_ENTITY_TYPES,
  getEntityDescriptor,
  getEntitySyncMetadata,
  isKnownSyncEntityType,
  type EntityCascadeRule,
  type EntityDependencyTier,
  type EntityModuleDescriptor,
  type EntitySyncClass,
  type EntitySyncMetadata,
  type EntityTagReferenceSite,
} from "./entity-registry-pure.ts";
export {
  TRUST_TIER_ENTITY_TYPES,
  canonicalizeEntityTypePatterns,
  intersectEntityTypePatterns,
  isEntityTypePattern,
  isTrustTierScopedEntityType,
  matchesEntityTypePattern,
} from "./scope-pure.ts";
export {
  buildFtsMatchQuery,
  tokenizeForSearch,
} from "./cjk.ts";
export {
  SYNC_PROTECTED_SERVER_FIELD_SET,
  SYNC_PROTECTED_SERVER_FIELDS,
  findProtectedServerFields,
} from "./sync/protected-fields.ts";
export {
  ALLOWED_LIFECYCLE_TRANSITIONS,
  OUTLINE_NODE_MAX_MARKDOWN_LENGTH,
  checkStrictAllowedKeys,
  isSingleOutlineFieldPayloadTooLarge,
  validateExclusiveProseBody,
  validateLifecycleParams,
  validateRawProtectedFields,
  validateSyncMutationEnvelopePure,
  validateSyncMutationOpPure,
  validateSyncPullCvrRoots,
  type LifecycleValidationInput,
  type RefinementIssueSink,
  type SyncPureValidationResult,
  type SyncRuleIssue,
} from "./sync/schemas-ops-rules.ts";
export { todayLocalDateString } from "./dates.ts";
export { DEFAULT_SERVER_URL } from "./hosts-pure.ts";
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
export {
  computeSyncNamespaceId,
  createClientDeterministicId,
} from "./sync/deterministic-ids.ts";
export { derivePartitionKey } from "./sync/partition-key.ts";
export { extractReferencedAttachmentIds } from "./sync/attachment-url-refs.ts";
export {
  outlineBaselineFromNode,
  withOutlineBatchBaselines,
  type OutlineNodeBaselineSnapshot,
} from "./sync/outline-baseline.ts";
export {
  classifyPushBatchAcks,
  resolveLocalFirstMutationSettlement,
  type AppliedMutationObservation,
  type ClassifiedPushBatchAcks,
  type LocalFirstAppliedOutcome,
  type LocalFirstMutationSettlement,
  type LocalFirstMutationSettlementStatus,
  type LocalFirstSettlementIdentity,
  type ResolveLocalFirstSettlementInput,
} from "./sync/settlement.ts";
export { computeSyncEntityChecksum, sha256Hex, xxhash64 } from "./sync/hash.ts";
export {
  resolveSessionCapabilities,
  type ResolveSessionCapabilitiesInput,
  type SessionCapabilities,
} from "./session-capabilities.ts";
export {
  buildTaskQuerySpec,
  matchesTaskQuerySpec,
  type TaskQueryMatchContext,
  type TaskQuerySpec,
  type TaskQuerySpecInput,
} from "./task-query-spec.ts";
export {
  computeReadingStats,
  stripMarkdownToExcerpt,
  stripMarkdownToPlainText,
  type ReadingStats,
} from "./text.ts";
export {
  BOUND_CURSOR_DOMAINS,
  computeDocumentListFingerprint,
  decodeBoundCursor,
  encodeBoundCursor,
  type BoundCursorDomain,
} from "./query/bound-cursor.ts";
export {
  extractEntityPropertyIndexRows,
  resolveEffectivePropertySchema,
} from "./property-index.ts";
export {
  EMPTY_PROJECT_TASK_STATS,
  computeProjectTaskStats,
} from "./project-task-stats.ts";
export { createOrderKeyBetween, isValidOrderKey } from "./ordering.ts";
export {
  buildClearTaskSchedulePatch,
  dedupeTaskInstances,
  isTaskScheduleSpanValid,
  normalizeTaskScheduleUpdate,
  resolveSafeTaskSourceExcerpt,
  resolveTaskInstanceKey,
  resolveTaskScheduleSpan,
  type ClearTaskSchedulePatch,
  type DedupeTaskInstancesOptions,
  type ResolveSafeTaskSourceExcerptInput,
  type SafeTaskSourceExcerptResult,
  type TaskInstanceIdentity,
  type TaskScheduleFields,
  type TaskScheduleSpan,
  type TaskSourceExcerptDecisionReason,
} from "./task-schedule-span.ts";
export {
  isSystemInternalDocument,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
} from "./document-text.ts";
export { slugifyTitle } from "./markdown/slug.ts";
export { AUDIT_PRINCIPAL_KINDS } from "./types/common-pure.ts";
export {
  computeInboxActionCount,
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  isSelfAuthoredInboxComment,
  resolveInboxSpaceId,
} from "./projections/inbox-rules.ts";
export {
  buildLibraryDocumentCursorKey,
  compareCodePointsAsc,
  foldAsciiLower,
  isLibrarySortPinnedFirst,
  LIBRARY_PROJECTION_SORT_FIELDS,
  normalizeLibrarySortText,
  resolveLibrarySortSpec,
  tagMatchesHierarchyFilter,
} from "./projections/library-projection.ts";
export {
  SEARCH_MATCH_TIERS,
  classifySearchMatchTier,
  compareSearchHitsExactTitleFirst,
  dedupeSearchHits,
  mergeUnifiedSearchHits,
  sortSearchHitsExactTitleFirst,
  type RankableSearchHit,
  type SearchMatchTier,
} from "./projections/search-merge.ts";
export type { SpaceCollabGroup } from "./projections/space-collab.ts";
export {
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_CHECKSUM_BUCKET_COUNT,
} from "./protocol-lite.ts";
export {
  DEFAULT_HOST_KIND,
  formatHostDisplayName,
  normalizeHostKind,
  parseAdeKind,
  type AdeKind,
} from "./hosts-pure.ts";
export { COMMENT_ANCHOR_KINDS, type CommentAnchorKind } from "./types/entity-comment-pure.ts";
export { DOCX_MIME_TYPE } from "./types/docx.ts";
export { safeDecodeUriComponent } from "./url-pure.ts";
export {
  isSafeExportHref,
  isSafeExportSrc,
  isSafeExternalDeepLink,
} from "./utils/url.ts";
export { escapeHtml } from "./utils/html.ts";
export { clamp } from "./utils/math.ts";
export { collectSubtreeIds } from "./utils/tree.ts";
export { formatLocalIsoDate, formatRelativeTime } from "./dates.ts";
export { createOrderKeysBetween } from "./ordering.ts";
export {
  CLIPPER_TRIGGER_TYPES,
  matchClipperTrigger,
  type ClipperTriggerInput,
  type ClipperTriggerType,
} from "./clipper/trigger-matcher.ts";
export {
  createNormalizedTextIndex,
  type AnchorMatchResult,
  type AnchorSpec,
  type NormalizedTextIndex,
} from "./clipper/anchor-index.ts";
export {
  matchHighlightAnchor,
  matchHighlightAnchorContextualWithIndex,
} from "./clipper/anchor-matcher.ts";
export {
  buildOutlineBlockDeepLink,
  parseOutlineBlockDeepLink,
} from "./deep-link-citations.ts";
export { parseInternalDocumentHref } from "./deep-link-format.ts";
export {
  evaluateViewQueryOnDocuments,
  formatPropertyScalar,
} from "./view-query.ts";
export {
  TRIGGER_KINDS,
  detectEditorTrigger,
  triggersEqual,
} from "./triggers/trigger-detection.ts";
export {
  buildOutlineChildrenMap,
  compareOrderKeys,
  cycleTodoState,
  extractSlashTrigger,
  extractWikilinkTrigger,
  getOutlineBreadcrumbs,
  isImeComposing,
  toggleTodoCheckedState,
} from "./outline/outline-helpers.ts";
export { parseIndentedMarkdownToOutlineEntries } from "./markdown/outline-parse.ts";
export {
  COMMENT_COLOR_SPEC_MAP,
  COMMENT_COLOR_SPECS,
  getCommentColorSpec,
  normalizeCommentColor,
  type CommentColorSpec,
} from "./comment-colors-pure.ts";
export {
  CALLOUT_KINDS,
  GFM_CALLOUT_BLOCK_REGEX,
  GFM_CALLOUT_HEADER_ONLY_LINE_REGEX,
  GFM_CALLOUT_HEADER_REGEX,
  GFM_CALLOUT_LINE_START_REGEX,
  GFM_CALLOUT_SPEC_MAP,
  GFM_CALLOUT_SPECS,
  HIGHLIGHT_COLOR_PATTERN,
  HIGHLIGHT_COLOR_SPEC_MAP,
  HIGHLIGHT_COLOR_SPECS,
  normalizeCalloutKind,
  normalizeHighlightColor,
  type CalloutIconId,
  type GfmCalloutKind,
  type GfmCalloutSpec,
  type HighlightColorSpec,
} from "./markdown/block-specs.ts";
export {
  INKADE_BLOCK_REF_REGEX,
  INKADE_CITATION_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  SKIPPED_INLINE_SYNTAX_NODES,
  parseWikilinkInner,
  remarkInkadeHighlights,
  remarkInkadeWikilinks,
} from "./markdown/syntax-wikilink.ts";
export {
  SYNC_CLIENT_ID_MAX_LENGTH,
  SYNC_DEFAULT_REMAP_MAX_DEPTH,
  SYNC_IDEMPOTENCY_KEY_MAX_LENGTH,
  SYNC_LOCAL_INBOX_SPACE_ID,
  SYNC_MUTATION_ID_MAX_LENGTH,
  buildSyncMigrationMutationId,
  buildSyncMutationEnvelope,
  buildSyncPushIdempotencyKey,
  buildSyncPushRequest,
  decodeSyncPushRequest,
  encodeSyncPushRequest,
  packSyncPushBatches,
  remapSyncEntityReferences,
  resolveSyncPushConflictRemap,
  rewriteSyncAttachmentTokens,
  validateSyncPushResponseCompatibility,
  type BuildSyncMigrationMutationIdInput,
  type BuildSyncMutationEnvelopeInput,
  type BuildSyncPushIdempotencyKeyInput,
  type BuildSyncPushRequestInput,
  type PackSyncPushBatchesInput,
  type RemapSyncEntityReferencesOptions,
  type ResolveSyncPushConflictRemapInput,
  type SyncPushConflictRemapReason,
  type SyncPushConflictRemapResult,
  type SyncPushDecodeResult,
  type SyncPushPackedBatch,
  type SyncPushResponseCompatibilityResult,
  type SyncPushWireEnvelope,
} from "./sync/push-protocol-primitives.ts";
export {
  mapMarkdownOutsideCode,
  maskMarkdownCodeBlocksAndSpans,
  maskMarkdownNonCodeLines,
  sanitizeSerializedMarkdown,
  scanMarkdownCodeStructure,
  stabilizeStreamingMarkdown,
  unescapeTemplateMustaches,
  type MarkdownCodeStructure,
  type MarkdownFenceMatch,
  type MarkdownProtectedRange,
  type ScanMarkdownCodeOptions,
} from "./markdown/code-mask.ts";
export {
  findRaggedTableLineIndexes,
  matchRaggedTableBlock,
} from "./markdown/gfm-table.ts";
export {
  createInlineTagRegex,
  createInlineTagTriggerRegex,
  INLINE_TAG_BODY_PATTERN,
  INLINE_TAG_BOUNDARY_BEFORE_CHARS,
  INLINE_TAG_BOUNDARY_BEFORE_RE,
  INLINE_TAG_TRIGGER_BODY_PATTERN,
  isSafeInlineMarkdownHref,
  tokenizeInlineMarkdown,
} from "./markdown/inline-tokenizer.ts";
export {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
} from "./track-changes/diff-model.ts";
export * from "./mobile-bridge-pure.ts";
export type { StorageBucketsResponse, WorkspaceRuntimeTopology } from "./agent-control.ts";
