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
  ICON_PACK_PREFERENCES,
  PRIMARY_NAV_ITEM_IDS,
  SIDEBAR_BADGE_STYLES,
  SIDEBAR_SECTION_IDS,
  UI_SKIN_IDS,
  cloneDefaultUserPreferences,
  isEnumValue,
  makeEnumGuard,
  mergeUserPreferences,
  normalizePrimaryNavOrder,
  type IconPackPreferencePref,
  type PrimaryNavItemId,
  type PureUserPreferences,
  type PureUserPreferencesPatch,
  type SidebarBadgeStyle,
  type SidebarSectionId,
  type UiSkinIdPref,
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
  OUTLINE_BATCH_MAX_OPS,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OVERSIZE_ENTITY_BYTES,
  assertValidSyncGroupId,
} from "./sync/budgets.ts";
export { SYNC_PUSH_ERROR_CODES } from "./sync/protocol.ts";
export { SYNC_MAX_PROTOCOL_VERSION } from "./types/sync.ts";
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
  resolveLocalFirstMutationSettlement,
  type AppliedMutationObservation,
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
export { stripMarkdownToExcerpt, stripMarkdownToPlainText } from "./text.ts";
export {
  computeDocumentListFingerprint,
  decodeBoundCursor,
  encodeBoundCursor,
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
  isTaskScheduleSpanValid,
  resolveTaskScheduleSpan,
} from "./task-schedule-span.ts";
export {
  isSystemInternalDocument,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
} from "./document-text.ts";
export { slugifyTitle } from "./markdown/slug.ts";
export {
  isInboxArchivedDocument,
  isInboxEligibleDocument,
  isInboxSnoozeActive,
  resolveInboxSpaceId,
} from "./projections/inbox-rules.ts";
export { tagMatchesHierarchyFilter } from "./projections/library-projection.ts";
export { mergeUnifiedSearchHits } from "./projections/search-merge.ts";
export type { SpaceCollabGroup } from "./projections/space-collab.ts";
export {
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_CHECKSUM_BUCKET_COUNT,
} from "./protocol-lite.ts";
