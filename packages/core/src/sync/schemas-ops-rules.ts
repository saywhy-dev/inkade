import { CORE_ENTITY_TYPES, DOCUMENT_KINDS } from "../domain-constants-pure.ts";
import { defineLiteralSubset } from "../domain-literals.ts";
import { isKnownSyncEntityType } from "../entity-registry-pure.ts";
import { ID_PREFIXES, isBrandedId, isValidDailyDate, type IdPrefix } from "../ids-pure.ts";
import { isCustomEntityType } from "../open-objects/custom-entity-type-pure.ts";
import { isValidOrderKey } from "../ordering.ts";
import {
  SYNC_LIFECYCLE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_PATCHABLE_ENTITY_TYPES,
  SYNC_WRITABLE_UPSERT_ENTITY_TYPES,
  type SyncLifecycleTransition,
} from "../types/sync.ts";
import { isPlainRecord } from "../utils/object.ts";
import {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_BATCH_MAX_OPS,
  isValidSyncGroupId,
} from "./budgets.ts";
import { SYNC_OP_NAMES } from "./op-metadata.ts";
import { findProtectedServerFields } from "./protected-fields.ts";
import { encodeUtf8 } from "./utf8.ts";

export { isKnownSyncEntityType };

/**
 * Mirrors `OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH` / `OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH`
 * from `types/outline.ts` without importing Zod (parity locked by unit test).
 */
export const OUTLINE_NODE_MAX_MARKDOWN_LENGTH = 200_000;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SYNC_CVR_MAX_TOTAL_ENTITY_IDS_LIMIT = 50_000;
const SYNC_CVR_MAX_SERIALIZED_BYTES_LIMIT = 4 * 1024 * 1024;
const MAX_REFERENCED_ATTACHMENT_IDS = 500;
const MAX_BOUNDED_ENTITY_ID_LENGTH = 160;
const MAX_ENVELOPE_TOKEN_LENGTH = 128;
const MAX_ENVELOPE_CREATED_AT_LENGTH = 64;
const MAX_ENVELOPE_DEPENDS_ON = 50;

export interface SyncRuleIssue {
  readonly code: "custom" | "too_big";
  readonly origin?: "string" | "array" | undefined;
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export interface RefinementIssueSink {
  addIssue(issue: {
    readonly code: "custom";
    readonly path?: (string | number)[];
    readonly message: string;
  }): void;
}

export type SyncPureValidationResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly issues: readonly SyncRuleIssue[];
      readonly isPayloadTooLarge: boolean;
    };

function isOpenEntityTypePure(value: unknown): boolean {
  return typeof value === "string" && (CORE_ENTITY_TYPES.is(value) || isCustomEntityType(value));
}

function isTrimmedStringInRange(value: unknown, min: number, max: number): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max;
}

function isBoundedEntityId(value: unknown): value is string {
  return isTrimmedStringInRange(value, 1, MAX_BOUNDED_ENTITY_ID_LENGTH);
}

function isTrimmedBrandedId(prefix: IdPrefix, value: unknown): boolean {
  return typeof value === "string" && isBrandedId(prefix, value.trim());
}

function isSha256Hex(value: unknown): boolean {
  return typeof value === "string" && SHA256_HEX_RE.test(value.trim());
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isValidOrderKeyValue(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length >= 2 &&
    value.length <= 256 &&
    isValidOrderKey(value)
  );
}

function pushIssue(
  issues: SyncRuleIssue[],
  path: readonly (string | number)[],
  message: string,
  extra?: { readonly code?: "custom" | "too_big"; readonly origin?: "string" | "array" },
): void {
  const code = extra?.code === "too_big" ? "too_big" : "custom";
  issues.push({
    code,
    ...(extra?.origin !== undefined ? { origin: extra.origin } : {}),
    path,
    message,
  });
}

function makeIssueSink(issues: SyncRuleIssue[], pathPrefix: readonly (string | number)[] = []): RefinementIssueSink {
  return {
    addIssue(issue) {
      const fullPath = issue.path ? [...pathPrefix, ...issue.path] : [...pathPrefix];
      pushIssue(issues, fullPath, issue.message);
    },
  };
}

/**
 * Shared strict-key `.superRefine` predicate used by both `@inkade/core` Zod schemas
 * and zero-Zod pure sync op validation.
 */
export function checkStrictAllowedKeys(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  ctx: RefinementIssueSink,
  pathPrefix: readonly (string | number)[] = [],
): void {
  if (!isPlainRecord(raw)) return;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      ctx.addIssue({
        code: "custom",
        path: [...pathPrefix, key],
        message: `Unrecognized key "${key}" in strict sync payload`,
      });
    }
  }
}

/**
 * Shared mutually-exclusive prose body predicate used by both Document `object.upsert`
 * and `prose.patch` Zod schemas and pure validation.
 */
export function validateExclusiveProseBody(
  val: { readonly contentMarkdown?: unknown; readonly contentBlobSha256?: unknown },
  opLabel: string,
  ctx: RefinementIssueSink,
): void {
  const hasMarkdown = val.contentMarkdown !== undefined;
  const hasBlob = val.contentBlobSha256 !== undefined;
  if (hasMarkdown === hasBlob) {
    ctx.addIssue({
      code: "custom",
      path: [hasMarkdown ? "contentBlobSha256" : "contentMarkdown"],
      message: `${opLabel} requires exactly one of contentMarkdown or contentBlobSha256`,
    });
  }
}

/**
 * Shared protected server-managed field validator checking root and nested payload objects.
 */
export function validateRawProtectedFields(
  raw: Record<string, unknown>,
  ctx: RefinementIssueSink,
): boolean {
  let valid = true;
  const emit = (target: unknown, pathPrefix: readonly (string | number)[]): void => {
    for (const field of findProtectedServerFields(target)) {
      valid = false;
      ctx.addIssue({
        code: "custom",
        path: [...pathPrefix, field],
        message: `Protected server-managed field "${field}" cannot be set by sync clients`,
      });
    }
  };
  emit(raw, []);
  for (const nestedKey of ["payload", "patch", "input", "transitionParams"] as const) {
    if (nestedKey in raw) {
      emit(raw[nestedKey], [nestedKey]);
    }
  }
  return valid;
}

const ENTITY_ID_PREFIX_BY_TYPE: Readonly<Record<string, IdPrefix>> = {
  space: ID_PREFIXES.space,
  workflow_state: ID_PREFIXES.workflowState,
  project: ID_PREFIXES.project,
  project_milestone: ID_PREFIXES.projectMilestone,
  document: ID_PREFIXES.document,
  task: ID_PREFIXES.task,
  document_template: ID_PREFIXES.template,
  saved_view: ID_PREFIXES.savedView,
  document_asset: ID_PREFIXES.documentAsset,
};

const LIFECYCLE_DELETE_ONLY = /*#__PURE__*/ defineLiteralSubset(SYNC_LIFECYCLE_TRANSITIONS, [
  "delete",
]).set;
const LIFECYCLE_ARCHIVE_DELETE_HARD = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["archive", "delete", "hard_delete"],
).set;
const LIFECYCLE_PROJECT_TRANSITIONS = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["archive", "restore", "delete", "hard_delete"],
).set;
const LIFECYCLE_TRASH_RESTORE_HARD = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["trash", "restore", "hard_delete"],
).set;
const LIFECYCLE_TASK_TRANSITIONS = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["trash", "restore", "delete", "hard_delete"],
).set;

export const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<Record<string, ReadonlySet<SyncLifecycleTransition>>> = {
  object_type: LIFECYCLE_DELETE_ONLY,
  space: LIFECYCLE_ARCHIVE_DELETE_HARD,
  workflow_state: LIFECYCLE_DELETE_ONLY,
  project: LIFECYCLE_PROJECT_TRANSITIONS,
  project_milestone: LIFECYCLE_DELETE_ONLY,
  document: LIFECYCLE_TRASH_RESTORE_HARD,
  task: LIFECYCLE_TASK_TRANSITIONS,
  document_template: LIFECYCLE_DELETE_ONLY,
  saved_view: LIFECYCLE_DELETE_ONLY,
  document_asset: LIFECYCLE_DELETE_ONLY,
  custom: LIFECYCLE_TRASH_RESTORE_HARD,
};

function isValidEntityIdForType(entityType: string, entityId: unknown, allowBoundedPrefs = false): boolean {
  if (allowBoundedPrefs && entityType === CORE_ENTITY_TYPES.byKey.UserPreferences) {
    return isBoundedEntityId(entityId);
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.ObjectType) {
    return isOpenEntityTypePure(entityId);
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.WorkspaceTag) {
    return isTrimmedStringInRange(entityId, 1, 120);
  }
  if (isCustomEntityType(entityType)) {
    return isTrimmedBrandedId(ID_PREFIXES.object, entityId);
  }
  const prefix = ENTITY_ID_PREFIX_BY_TYPE[entityType];
  return prefix !== undefined && isTrimmedBrandedId(prefix, entityId);
}

export interface LifecycleValidationInput {
  readonly entityType: string;
  readonly entityId: string;
  readonly transition: SyncLifecycleTransition;
  readonly transitionParams?: {
    readonly fallbackStateId?: unknown;
    readonly projectId?: unknown;
    readonly annotationId?: unknown;
    readonly documentId?: unknown;
    readonly expectedTrashGeneration?: unknown;
  } | undefined;
}

/**
 * Shared `object.lifecycle` `.superRefine` predicate enforcing entity ID prefixes,
 * allowed transition matrix, required transition params, and document `expectedTrashGeneration`.
 */
export function validateLifecycleParams(
  val: LifecycleValidationInput,
  ctx: RefinementIssueSink,
): void {
  const isCustom = isCustomEntityType(val.entityType);
  const validId = isCustom
    ? isTrimmedBrandedId(ID_PREFIXES.object, val.entityId)
    : isValidEntityIdForType(val.entityType, val.entityId);
  if (!validId) {
    ctx.addIssue({
      code: "custom",
      path: ["entityId"],
      message: `Invalid entityId "${val.entityId}" for lifecycle entityType "${val.entityType}"`,
    });
  }
  const allowed = ALLOWED_LIFECYCLE_TRANSITIONS[isCustom ? "custom" : val.entityType];
  if (!allowed?.has(val.transition)) {
    ctx.addIssue({
      code: "custom",
      path: ["transition"],
      message: `Lifecycle transition "${val.transition}" is not supported for "${val.entityType}"`,
    });
  }
  if (val.entityType === CORE_ENTITY_TYPES.byKey.WorkflowState && !val.transitionParams?.fallbackStateId) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "fallbackStateId"],
      message: "workflow_state delete requires transitionParams.fallbackStateId",
    });
  }
  if (val.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone && !val.transitionParams?.projectId) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "projectId"],
      message: "project_milestone delete requires transitionParams.projectId",
    });
  }
  if (
    val.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset &&
    (!val.transitionParams?.annotationId || !val.transitionParams?.documentId)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams"],
      message: "document_asset annotation delete requires transitionParams.annotationId and documentId",
    });
  }
  const hasExpectedTrashGeneration = val.transitionParams?.expectedTrashGeneration !== undefined;
  if (
    val.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    val.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete
  ) {
    if (!val.transitionParams?.expectedTrashGeneration) {
      ctx.addIssue({
        code: "custom",
        path: ["transitionParams", "expectedTrashGeneration"],
        message: "document hard_delete requires transitionParams.expectedTrashGeneration",
      });
    }
  } else if (hasExpectedTrashGeneration) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "expectedTrashGeneration"],
      message: "transitionParams.expectedTrashGeneration is only allowed for document hard_delete",
    });
  }
}

/**
 * Shared `syncPullCvrRootsSchema` `.superRefine` predicate enforcing total entity ID count
 * and serialized UTF-8 byte limits.
 */
export function validateSyncPullCvrRoots(
  val: { readonly roots: readonly { readonly entityIds: readonly unknown[] }[] },
  ctx: RefinementIssueSink,
): void {
  let totalIds = 0;
  for (const slice of val.roots) {
    totalIds += slice.entityIds.length;
    if (totalIds > SYNC_CVR_MAX_TOTAL_ENTITY_IDS_LIMIT) {
      ctx.addIssue({
        code: "custom",
        path: ["roots"],
        message: `CVR roots exceed total entity ID cap (${SYNC_CVR_MAX_TOTAL_ENTITY_IDS_LIMIT})`,
      });
      return;
    }
  }
  const bytes = encodeUtf8(JSON.stringify(val)).byteLength;
  if (bytes > SYNC_CVR_MAX_SERIALIZED_BYTES_LIMIT) {
    ctx.addIssue({
      code: "custom",
      path: ["roots"],
      message: `CVR roots payload (${bytes} bytes) exceeds ${SYNC_CVR_MAX_SERIALIZED_BYTES_LIMIT} byte limit`,
    });
  }
}

/**
 * Single source classifier determining whether a validation failure represents an oversized
 * inline `outline.batch` string field that should surface as `PAYLOAD_TOO_LARGE`.
 */
export function isSingleOutlineFieldPayloadTooLarge(
  opName: string | undefined,
  issue: { readonly code?: string | undefined; readonly origin?: string | undefined } | undefined,
): boolean {
  return (
    opName === SYNC_OP_NAMES.byKey.OutlineBatch &&
    issue?.code === "too_big" &&
    issue.origin === "string"
  );
}

const UPSERT_OP_KEYS = new Set(["op", "entityType", "entityId", "payload"]);
const PATCH_OP_KEYS = new Set(["op", "entityType", "entityId", "expectedVersion", "patch"]);
const LIFECYCLE_OP_KEYS = new Set([
  "op", "entityType", "entityId", "transition", "expectedVersion", "transitionParams",
]);
const LIFECYCLE_PARAMS_KEYS = new Set([
  "fallbackStateId", "projectId", "annotationId", "documentId", "archived", "expectedTrashGeneration",
]);
const PROSE_PATCH_KEYS = new Set([
  "op", "documentId", "baseVersion", "baseContentSha256",
  "contentSha256", "referencedAttachmentIds", "contentMarkdown", "contentBlobSha256",
]);
const OUTLINE_BATCH_KEYS = new Set(["op", "entityId", "dailyDate", "baseVersion", "operations"]);
const DAILY_APPEND_KEYS = new Set(["op", "entityId", "date", "nodeId", "input"]);
const DAILY_APPEND_INPUT_KEYS = new Set([
  "contentMarkdown", "noteMarkdown", "checked", "collapsed", "parentNodeId", "orderKey", "embeddedEntity",
]);

const RELATION_KEY_SPECS: Readonly<Record<string, { readonly idPrefix: IdPrefix; readonly keys: ReadonlySet<string> }>> = {
  "entity_tag:attach": {
    idPrefix: ID_PREFIXES.entityTag,
    keys: new Set(["op", "relation", "action", "entityId", "spaceId", "targetType", "targetId", "tagKey"]),
  },
  "entity_tag:detach": {
    idPrefix: ID_PREFIXES.entityTag,
    keys: new Set(["op", "relation", "action", "entityId", "targetType", "targetId", "tagKey"]),
  },
  "entity_link:create": {
    idPrefix: ID_PREFIXES.link,
    keys: new Set(["op", "relation", "action", "entityId", "input"]),
  },
  "entity_link:update": {
    idPrefix: ID_PREFIXES.link,
    keys: new Set(["op", "relation", "action", "entityId", "expectedVersion", "patch"]),
  },
  "entity_link:delete": {
    idPrefix: ID_PREFIXES.link,
    keys: new Set(["op", "relation", "action", "entityId"]),
  },
  "entity_comment:create": {
    idPrefix: ID_PREFIXES.entityComment,
    keys: new Set(["op", "relation", "action", "entityId", "targetType", "targetId", "spaceId", "input"]),
  },
  "entity_comment:update": {
    idPrefix: ID_PREFIXES.entityComment,
    keys: new Set(["op", "relation", "action", "entityId", "expectedVersion", "patch"]),
  },
  "entity_comment:delete": {
    idPrefix: ID_PREFIXES.entityComment,
    keys: new Set(["op", "relation", "action", "entityId"]),
  },
  "object_blob:bind": {
    idPrefix: ID_PREFIXES.entityAttachment,
    keys: new Set(["op", "relation", "action", "entityId", "blobId", "targetType", "targetId", "role", "source", "sourceRefId"]),
  },
  "object_blob:unbind": {
    idPrefix: ID_PREFIXES.entityAttachment,
    keys: new Set(["op", "relation", "action", "entityId", "blobId", "targetType", "targetId", "role", "sourceRefId"]),
  },
  "entity_property_schema:upsert": {
    idPrefix: ID_PREFIXES.entityPropertySchema,
    keys: new Set(["op", "relation", "action", "entityId", "entityType", "scopeType", "scopeId", "fields"]),
  },
  "entity_property_schema:delete": {
    idPrefix: ID_PREFIXES.entityPropertySchema,
    keys: new Set(["op", "relation", "action", "entityId"]),
  },
  "thread_binding:upsert": {
    idPrefix: ID_PREFIXES.threadBinding,
    keys: new Set(["op", "relation", "action", "entityId", "targetType", "targetId", "spaceId", "input"]),
  },
  "thread_binding:delete": {
    idPrefix: ID_PREFIXES.threadBinding,
    keys: new Set(["op", "relation", "action", "entityId", "targetType", "targetId"]),
  },
};

function validateAttachmentIdArray(raw: unknown, path: readonly (string | number)[], issues: SyncRuleIssue[]): void {
  if (!Array.isArray(raw)) {
    pushIssue(issues, path, "referencedAttachmentIds must be an array");
    return;
  }
  if (raw.length > MAX_REFERENCED_ATTACHMENT_IDS) {
    pushIssue(issues, path, `referencedAttachmentIds exceeds max ${MAX_REFERENCED_ATTACHMENT_IDS}`, {
      code: "too_big",
      origin: "array",
    });
    return;
  }
  for (let i = 0; i < raw.length; i += 1) {
    if (!isTrimmedBrandedId(ID_PREFIXES.attachment, raw[i])) {
      pushIssue(issues, [...path, i], "Expected valid attachment ID");
    }
  }
}

function validateDocumentUpsertPayload(payload: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  if (!isTrimmedBrandedId(ID_PREFIXES.space, payload.spaceId)) {
    pushIssue(issues, ["payload", "spaceId"], "Document upsert requires a valid spaceId");
  }
  if (typeof payload.kind !== "string" || !DOCUMENT_KINDS.is(payload.kind)) {
    pushIssue(issues, ["payload", "kind"], "Document upsert requires a valid document kind");
  }
  if (payload.contentMarkdown !== undefined) {
    if (typeof payload.contentMarkdown !== "string") {
      pushIssue(issues, ["payload", "contentMarkdown"], "contentMarkdown must be a string");
    } else if (payload.contentMarkdown.length > DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH) {
      pushIssue(issues, ["payload", "contentMarkdown"], `contentMarkdown exceeds max ${DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH}`, {
        code: "too_big",
        origin: "string",
      });
    }
  }
  if (payload.contentBlobSha256 !== undefined && !isSha256Hex(payload.contentBlobSha256)) {
    pushIssue(issues, ["payload", "contentBlobSha256"], "Expected 64-character hex SHA-256");
  }
  if (payload.referencedAttachmentIds !== undefined) {
    validateAttachmentIdArray(payload.referencedAttachmentIds, ["payload", "referencedAttachmentIds"], issues);
  }
  validateExclusiveProseBody(payload, "Document upsert", makeIssueSink(issues, ["payload"]));
}

function validateObjectUpsertOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  checkStrictAllowedKeys(raw, UPSERT_OP_KEYS, makeIssueSink(issues));
  const entityType = raw.entityType;
  if (typeof entityType !== "string" || (!SYNC_WRITABLE_UPSERT_ENTITY_TYPES.is(entityType) && !isCustomEntityType(entityType))) {
    pushIssue(issues, ["entityType"], "Unsupported object.upsert entityType");
    return;
  }
  if (!isValidEntityIdForType(entityType, raw.entityId)) {
    pushIssue(issues, ["entityId"], `Invalid entityId for object.upsert(${entityType})`);
  }
  if (!isPlainRecord(raw.payload)) {
    pushIssue(issues, ["payload"], "object.upsert payload must be a plain object");
    return;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    validateDocumentUpsertPayload(raw.payload, issues);
  }
}

function validateObjectPatchOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  checkStrictAllowedKeys(raw, PATCH_OP_KEYS, makeIssueSink(issues));
  const entityType = raw.entityType;
  if (typeof entityType !== "string" || (!SYNC_PATCHABLE_ENTITY_TYPES.is(entityType) && !isCustomEntityType(entityType))) {
    pushIssue(issues, ["entityType"], "Unsupported object.patch entityType");
    return;
  }
  if (!isValidEntityIdForType(entityType, raw.entityId, true)) {
    pushIssue(issues, ["entityId"], `Invalid entityId for object.patch(${entityType})`);
  }
  if (raw.expectedVersion !== undefined && !isPositiveInt(raw.expectedVersion)) {
    pushIssue(issues, ["expectedVersion"], "expectedVersion must be a positive integer");
  }
  if (!isPlainRecord(raw.patch)) {
    pushIssue(issues, ["patch"], "object.patch patch must be a plain object");
  }
}

function validateLifecycleTransitionParamsShape(
  params: Record<string, unknown>,
  issues: SyncRuleIssue[],
): void {
  checkStrictAllowedKeys(params, LIFECYCLE_PARAMS_KEYS, makeIssueSink(issues, ["transitionParams"]));
  if (params.fallbackStateId !== undefined && !isTrimmedBrandedId(ID_PREFIXES.workflowState, params.fallbackStateId)) {
    pushIssue(issues, ["transitionParams", "fallbackStateId"], "Invalid fallbackStateId");
  }
  if (params.projectId !== undefined && !isTrimmedBrandedId(ID_PREFIXES.project, params.projectId)) {
    pushIssue(issues, ["transitionParams", "projectId"], "Invalid projectId");
  }
  if (params.annotationId !== undefined && !isTrimmedBrandedId(ID_PREFIXES.pdfAnnotation, params.annotationId)) {
    pushIssue(issues, ["transitionParams", "annotationId"], "Invalid annotationId");
  }
  if (params.documentId !== undefined && !isTrimmedBrandedId(ID_PREFIXES.document, params.documentId)) {
    pushIssue(issues, ["transitionParams", "documentId"], "Invalid documentId");
  }
  if (params.archived !== undefined && typeof params.archived !== "boolean") {
    pushIssue(issues, ["transitionParams", "archived"], "archived must be a boolean");
  }
  if (
    params.expectedTrashGeneration !== undefined &&
    (typeof params.expectedTrashGeneration !== "string" || !UUID_RE.test(params.expectedTrashGeneration))
  ) {
    pushIssue(issues, ["transitionParams", "expectedTrashGeneration"], "expectedTrashGeneration must be a UUID");
  }
}

function validateObjectLifecycleOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  const sink = makeIssueSink(issues);
  checkStrictAllowedKeys(raw, LIFECYCLE_OP_KEYS, sink);
  const entityType = raw.entityType;
  if (typeof entityType !== "string" || (!SYNC_LIFECYCLE_ENTITY_TYPES.is(entityType) && !isCustomEntityType(entityType))) {
    pushIssue(issues, ["entityType"], "Unsupported object.lifecycle entityType");
    return;
  }
  if (!isBoundedEntityId(raw.entityId)) {
    pushIssue(issues, ["entityId"], "entityId must be a non-empty bounded string");
    return;
  }
  if (typeof raw.transition !== "string" || !SYNC_LIFECYCLE_TRANSITIONS.is(raw.transition)) {
    pushIssue(issues, ["transition"], "Unsupported lifecycle transition");
    return;
  }
  if (raw.expectedVersion !== undefined && !isPositiveInt(raw.expectedVersion)) {
    pushIssue(issues, ["expectedVersion"], "expectedVersion must be a positive integer");
  }
  let transitionParams: Record<string, unknown> | undefined;
  if (raw.transitionParams !== undefined) {
    if (!isPlainRecord(raw.transitionParams)) {
      pushIssue(issues, ["transitionParams"], "transitionParams must be a plain object");
      return;
    }
    transitionParams = raw.transitionParams;
    validateLifecycleTransitionParamsShape(transitionParams, issues);
  }
  validateLifecycleParams(
    {
      entityType,
      entityId: raw.entityId.trim(),
      transition: raw.transition,
      ...(transitionParams !== undefined ? { transitionParams } : {}),
    },
    sink,
  );
}

function validateRelationMutateOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  if (typeof raw.relation !== "string" || typeof raw.action !== "string") {
    pushIssue(issues, ["relation"], "relation.mutate requires string relation and action");
    return;
  }
  const spec = RELATION_KEY_SPECS[`${raw.relation}:${raw.action}`];
  if (!spec) {
    pushIssue(issues, ["action"], `Unsupported relation.mutate "${raw.relation}:${raw.action}"`);
    return;
  }
  checkStrictAllowedKeys(raw, spec.keys, makeIssueSink(issues));
  if (!isTrimmedBrandedId(spec.idPrefix, raw.entityId)) {
    pushIssue(issues, ["entityId"], `Invalid entityId for relation.mutate(${raw.relation}:${raw.action})`);
  }
  if (raw.expectedVersion !== undefined && !isPositiveInt(raw.expectedVersion)) {
    pushIssue(issues, ["expectedVersion"], "expectedVersion must be a positive integer");
  }
  if (raw.spaceId !== undefined && !isTrimmedBrandedId(ID_PREFIXES.space, raw.spaceId)) {
    pushIssue(issues, ["spaceId"], "Invalid spaceId");
  }
  if (raw.targetType !== undefined && !isOpenEntityTypePure(raw.targetType)) {
    pushIssue(issues, ["targetType"], "Invalid targetType");
  }
  if (raw.targetId !== undefined && !isBoundedEntityId(raw.targetId)) {
    pushIssue(issues, ["targetId"], "Invalid targetId");
  }
  if (spec.keys.has("targetType") && raw.relation !== CORE_ENTITY_TYPES.byKey.ThreadBinding && raw.targetType === undefined) {
    pushIssue(issues, ["targetType"], "Missing targetType");
  }
  if (spec.keys.has("targetId") && raw.relation !== CORE_ENTITY_TYPES.byKey.ThreadBinding && raw.targetId === undefined) {
    pushIssue(issues, ["targetId"], "Missing targetId");
  }
  if (spec.keys.has("input") && !isPlainRecord(raw.input)) {
    pushIssue(issues, ["input"], "relation.mutate input must be a plain object");
  }
  if (spec.keys.has("patch") && !isPlainRecord(raw.patch)) {
    pushIssue(issues, ["patch"], "relation.mutate patch must be a plain object");
  }
  if (spec.keys.has("blobId") && !isTrimmedBrandedId(ID_PREFIXES.attachment, raw.blobId)) {
    pushIssue(issues, ["blobId"], "Invalid blobId");
  }
  if (spec.keys.has("tagKey") && !isTrimmedStringInRange(raw.tagKey, 1, 120)) {
    pushIssue(issues, ["tagKey"], "Invalid tagKey");
  }
  if (spec.keys.has("fields") && !Array.isArray(raw.fields)) {
    pushIssue(issues, ["fields"], "fields must be an array");
  }
}

function validateProsePatchOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  const sink = makeIssueSink(issues);
  checkStrictAllowedKeys(raw, PROSE_PATCH_KEYS, sink);
  if (!isTrimmedBrandedId(ID_PREFIXES.document, raw.documentId)) {
    pushIssue(issues, ["documentId"], "prose.patch requires a valid documentId");
  }
  if (!isNonNegativeInt(raw.baseVersion)) {
    pushIssue(issues, ["baseVersion"], "baseVersion must be a non-negative integer");
  }
  if (!isSha256Hex(raw.baseContentSha256)) {
    pushIssue(issues, ["baseContentSha256"], "Expected 64-character hex SHA-256");
  }
  if (raw.contentSha256 !== undefined && !isSha256Hex(raw.contentSha256)) {
    pushIssue(issues, ["contentSha256"], "Expected 64-character hex SHA-256");
  }
  validateAttachmentIdArray(raw.referencedAttachmentIds, ["referencedAttachmentIds"], issues);
  if (raw.contentMarkdown !== undefined) {
    if (typeof raw.contentMarkdown !== "string") {
      pushIssue(issues, ["contentMarkdown"], "contentMarkdown must be a string");
    } else if (raw.contentMarkdown.length > DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH) {
      pushIssue(issues, ["contentMarkdown"], `contentMarkdown exceeds max ${DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH}`, {
        code: "too_big",
        origin: "string",
      });
    }
  }
  if (raw.contentBlobSha256 !== undefined && !isSha256Hex(raw.contentBlobSha256)) {
    pushIssue(issues, ["contentBlobSha256"], "Expected 64-character hex SHA-256");
  }
  validateExclusiveProseBody(raw, "prose.patch", sink);
}

function validateOutlineMarkdownBound(
  value: unknown,
  path: readonly (string | number)[],
  required: boolean,
  issues: SyncRuleIssue[],
): void {
  if (value === undefined) {
    if (required) pushIssue(issues, path, "contentMarkdown is required");
    return;
  }
  if (typeof value !== "string") {
    pushIssue(issues, path, "Expected string markdown");
    return;
  }
  if (value.length > OUTLINE_NODE_MAX_MARKDOWN_LENGTH) {
    pushIssue(issues, path, `Too big: expected string to have <=${OUTLINE_NODE_MAX_MARKDOWN_LENGTH} characters`, {
      code: "too_big",
      origin: "string",
    });
  }
}

type OutlineBatchItemValidator = (
  item: Record<string, unknown>,
  pathPrefix: readonly (string | number)[],
  issues: SyncRuleIssue[],
) => void;

const OUTLINE_BATCH_ITEM_VALIDATORS: Readonly<Record<string, OutlineBatchItemValidator>> = {
  create: (item, pathPrefix, issues) => {
    validateOutlineMarkdownBound(item.contentMarkdown, [...pathPrefix, "contentMarkdown"], true, issues);
    validateOutlineMarkdownBound(item.noteMarkdown, [...pathPrefix, "noteMarkdown"], false, issues);
    if (item.id !== undefined && !isTrimmedBrandedId(ID_PREFIXES.outlineNode, item.id)) {
      pushIssue(issues, [...pathPrefix, "id"], "Invalid outline node id");
    }
    if (item.parentNodeId !== undefined && item.parentNodeId !== null && !isTrimmedBrandedId(ID_PREFIXES.outlineNode, item.parentNodeId)) {
      pushIssue(issues, [...pathPrefix, "parentNodeId"], "Invalid parentNodeId");
    }
    if (item.explicitOrderKey !== undefined && !isValidOrderKeyValue(item.explicitOrderKey)) {
      pushIssue(issues, [...pathPrefix, "explicitOrderKey"], "Invalid explicitOrderKey");
    }
  },
  update: (item, pathPrefix, issues) => {
    if (!isTrimmedStringInRange(item.nodeId, 1, MAX_BOUNDED_ENTITY_ID_LENGTH)) {
      pushIssue(issues, [...pathPrefix, "nodeId"], "Missing or invalid nodeId");
    }
    validateOutlineMarkdownBound(item.contentMarkdown, [...pathPrefix, "contentMarkdown"], false, issues);
    validateOutlineMarkdownBound(item.noteMarkdown, [...pathPrefix, "noteMarkdown"], false, issues);
  },
  move: (item, pathPrefix, issues) => {
    if (!isTrimmedStringInRange(item.nodeId, 1, MAX_BOUNDED_ENTITY_ID_LENGTH)) {
      pushIssue(issues, [...pathPrefix, "nodeId"], "Missing or invalid nodeId");
    }
    if (item.parentNodeId !== undefined && item.parentNodeId !== null && !isTrimmedBrandedId(ID_PREFIXES.outlineNode, item.parentNodeId)) {
      pushIssue(issues, [...pathPrefix, "parentNodeId"], "Invalid parentNodeId");
    }
    if (item.explicitOrderKey !== undefined && !isValidOrderKeyValue(item.explicitOrderKey)) {
      pushIssue(issues, [...pathPrefix, "explicitOrderKey"], "Invalid explicitOrderKey");
    }
  },
  delete: (item, pathPrefix, issues) => {
    if (!isTrimmedStringInRange(item.nodeId, 1, MAX_BOUNDED_ENTITY_ID_LENGTH)) {
      pushIssue(issues, [...pathPrefix, "nodeId"], "Missing or invalid nodeId");
    }
  },
};

function validateOutlineBatchItem(item: unknown, index: number, issues: SyncRuleIssue[]): void {
  const pathPrefix = ["operations", index] as const;
  if (!isPlainRecord(item)) {
    pushIssue(issues, pathPrefix, "Outline batch operation must be a plain object");
    return;
  }
  if (typeof item.op !== "string") {
    pushIssue(issues, [...pathPrefix, "op"], "Unsupported outline batch operation");
    return;
  }
  const validator = Object.prototype.hasOwnProperty.call(OUTLINE_BATCH_ITEM_VALIDATORS, item.op)
    ? OUTLINE_BATCH_ITEM_VALIDATORS[item.op]
    : undefined;
  if (!validator) {
    pushIssue(issues, [...pathPrefix, "op"], "Unsupported outline batch operation");
    return;
  }
  validator(item, pathPrefix, issues);
}

function validateOutlineBatchOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  checkStrictAllowedKeys(raw, OUTLINE_BATCH_KEYS, makeIssueSink(issues));
  if (!isTrimmedBrandedId(ID_PREFIXES.document, raw.entityId)) {
    pushIssue(issues, ["entityId"], "outline.batch requires a valid document entityId");
  }
  if (raw.dailyDate !== undefined && (typeof raw.dailyDate !== "string" || !isValidDailyDate(raw.dailyDate))) {
    pushIssue(issues, ["dailyDate"], "dailyDate must be a valid YYYY-MM-DD calendar date");
  }
  if (raw.baseVersion !== undefined && !isNonNegativeInt(raw.baseVersion)) {
    pushIssue(issues, ["baseVersion"], "baseVersion must be a non-negative integer");
  }
  if (!Array.isArray(raw.operations) || raw.operations.length < 1 || raw.operations.length > OUTLINE_BATCH_MAX_OPS) {
    pushIssue(issues, ["operations"], `operations must contain 1..${OUTLINE_BATCH_MAX_OPS} items`);
    return;
  }
  for (let i = 0; i < raw.operations.length; i += 1) {
    validateOutlineBatchItem(raw.operations[i], i, issues);
  }
}

function validateDailyAppendOp(raw: Record<string, unknown>, issues: SyncRuleIssue[]): void {
  const sink = makeIssueSink(issues);
  checkStrictAllowedKeys(raw, DAILY_APPEND_KEYS, sink);
  if (!isBoundedEntityId(raw.entityId)) {
    pushIssue(issues, ["entityId"], "Invalid daily.append entityId");
  }
  if (typeof raw.date !== "string" || !isValidDailyDate(raw.date)) {
    pushIssue(issues, ["date"], "date must be a valid YYYY-MM-DD calendar date");
  }
  if (!isTrimmedBrandedId(ID_PREFIXES.outlineNode, raw.nodeId)) {
    pushIssue(issues, ["nodeId"], "Invalid daily.append nodeId");
  }
  if (!isPlainRecord(raw.input)) {
    pushIssue(issues, ["input"], "daily.append input must be a plain object");
    return;
  }
  checkStrictAllowedKeys(raw.input, DAILY_APPEND_INPUT_KEYS, sink, ["input"]);
  validateOutlineMarkdownBound(raw.input.contentMarkdown, ["input", "contentMarkdown"], true, issues);
  validateOutlineMarkdownBound(raw.input.noteMarkdown, ["input", "noteMarkdown"], false, issues);
  if (raw.input.orderKey !== undefined && !isValidOrderKeyValue(raw.input.orderKey)) {
    pushIssue(issues, ["input", "orderKey"], "Invalid orderKey");
  }
}

/**
 * Pure zero-Zod structural and invariant validator for a single `SyncMutationOp`.
 * Reuses the exact shared predicates consumed by `syncMutationOpSchema`.
 */
export function validateSyncMutationOpPure(raw: unknown): SyncPureValidationResult {
  const issues: SyncRuleIssue[] = [];
  if (!isPlainRecord(raw)) {
    pushIssue(issues, [], "Sync mutation op must be a plain object");
    return { ok: false, issues, isPayloadTooLarge: false };
  }
  if (!validateRawProtectedFields(raw, makeIssueSink(issues))) {
    return { ok: false, issues, isPayloadTooLarge: false };
  }
  const opName = typeof raw.op === "string" ? raw.op : undefined;
  switch (opName) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      validateObjectUpsertOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      validateObjectPatchOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      validateObjectLifecycleOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.RelationMutate:
      validateRelationMutateOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.ProsePatch:
      validateProsePatchOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      validateOutlineBatchOp(raw, issues);
      break;
    case SYNC_OP_NAMES.byKey.DailyAppend:
      validateDailyAppendOp(raw, issues);
      break;
    default: {
      const rawOpValue = raw.op === undefined ? null : raw.op;
      const opLabel = opName === undefined ? JSON.stringify(rawOpValue) : opName;
      pushIssue(issues, ["op"], `Unsupported or malformed Sync mutation op "${opLabel}"`);
    }
  }
  if (issues.length > 0) {
    return {
      ok: false,
      issues,
      isPayloadTooLarge: isSingleOutlineFieldPayloadTooLarge(opName, issues[0]),
    };
  }
  return { ok: true };
}

/**
 * Pure zero-Zod validator for a wire `SyncMutationEnvelope`, reusing `validateSyncMutationOpPure`
 * and `isValidSyncGroupId` from `@inkade/core/pure`.
 */
export function validateSyncMutationEnvelopePure(raw: unknown): SyncPureValidationResult {
  const issues: SyncRuleIssue[] = [];
  if (!isPlainRecord(raw)) {
    pushIssue(issues, [], "Sync mutation envelope must be a plain object");
    return { ok: false, issues, isPayloadTooLarge: false };
  }
  if (!isTrimmedStringInRange(raw.mutationId, 1, MAX_ENVELOPE_TOKEN_LENGTH)) {
    pushIssue(issues, ["mutationId"], "Invalid mutationId");
  }
  if (!isTrimmedStringInRange(raw.clientId, 1, MAX_ENVELOPE_TOKEN_LENGTH)) {
    pushIssue(issues, ["clientId"], "Invalid clientId");
  }
  if (!isPositiveInt(raw.clientSeq)) {
    pushIssue(issues, ["clientSeq"], "clientSeq must be a positive integer");
  }
  if (!isBoundedEntityId(raw.partitionKey)) {
    pushIssue(issues, ["partitionKey"], "Invalid partitionKey");
  }
  if (raw.groupId !== undefined && !isValidSyncGroupId(raw.groupId)) {
    pushIssue(issues, ["groupId"], "Invalid groupId");
  }
  if (
    raw.derivedFromMutationId !== undefined &&
    !isTrimmedStringInRange(raw.derivedFromMutationId, 1, MAX_ENVELOPE_TOKEN_LENGTH)
  ) {
    pushIssue(issues, ["derivedFromMutationId"], "Invalid derivedFromMutationId");
  }
  if (raw.dependsOn !== undefined) {
    if (!Array.isArray(raw.dependsOn) || raw.dependsOn.length > MAX_ENVELOPE_DEPENDS_ON) {
      pushIssue(issues, ["dependsOn"], `dependsOn must be an array of at most ${MAX_ENVELOPE_DEPENDS_ON} IDs`);
    } else {
      for (let i = 0; i < raw.dependsOn.length; i += 1) {
        if (!isTrimmedStringInRange(raw.dependsOn[i], 1, MAX_ENVELOPE_TOKEN_LENGTH)) {
          pushIssue(issues, ["dependsOn", i], "Invalid dependsOn mutation ID");
        }
      }
    }
  }
  if (!isTrimmedStringInRange(raw.createdAt, 1, MAX_ENVELOPE_CREATED_AT_LENGTH)) {
    pushIssue(issues, ["createdAt"], "Invalid createdAt");
  }
  const opResult = validateSyncMutationOpPure(raw.op);
  if (!opResult.ok) {
    for (const issue of opResult.issues) {
      issues.push({ ...issue, path: ["op", ...issue.path] });
    }
    return {
      ok: false,
      issues,
      isPayloadTooLarge: opResult.isPayloadTooLarge,
    };
  }
  if (issues.length > 0) {
    return { ok: false, issues, isPayloadTooLarge: false };
  }
  return { ok: true };
}
