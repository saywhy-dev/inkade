import { defineLiteralSet } from "./domain-literals.ts";
import {
  PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
} from "./protocol-lite.ts";

/**
 * Single source of truth for Zod-free domain literal sets and query limits shared across
 * `@inkade/core`, `@inkade/core/pure`, and Zod boundary schemas in `types/*.ts`.
 *
 * Every `defineLiteralSet(...)` here is defined once; `types/*.ts` imports and re-exports it
 * and derives `z.enum(...)` from `.values` without duplicating literals.
 */

export const CORE_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  ...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values,
  ...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values,
  "entity_property_index",
]);
export type EntityType = (typeof CORE_ENTITY_TYPES.values)[number];

export const DOCUMENT_VISIBILITIES = /*#__PURE__*/ defineLiteralSet(["user", "system_hidden"]);
export type DocumentVisibility = (typeof DOCUMENT_VISIBILITIES.values)[number];

export const DOCUMENT_KINDS = /*#__PURE__*/ defineLiteralSet(["outline", "article", "clip"]);
export type DocumentKind = (typeof DOCUMENT_KINDS.values)[number];

export const ACTOR_TYPES = /*#__PURE__*/ defineLiteralSet(["human", "agent", "system"]);
export type ActorType = (typeof ACTOR_TYPES.values)[number];

export const SEMANTIC_SEARCH_MODES = /*#__PURE__*/ defineLiteralSet([
  "hybrid",
  "semantic",
  "keyword",
]);
export type SemanticSearchMode = (typeof SEMANTIC_SEARCH_MODES.values)[number];

export const ATTACHMENT_EXTRACTION_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "none",
  "pending",
  "ready",
  "failed",
]);
export type AttachmentExtractionStatus = (typeof ATTACHMENT_EXTRACTION_STATUSES.values)[number];

export const COMMENT_STATUSES = /*#__PURE__*/ defineLiteralSet(["open", "resolved"]);
export type CommentStatus = (typeof COMMENT_STATUSES.values)[number];

export const INBOX_FEED_KINDS = /*#__PURE__*/ defineLiteralSet([
  "triage",
  "agent_update",
  "thread_waiting",
  "comment_reply",
]);
export type InboxFeedKind = (typeof INBOX_FEED_KINDS.values)[number];

export const OUTLINE_CONCURRENT_FIELDS = [
  "contentMarkdown",
  "noteMarkdown",
  "checked",
  "collapsed",
  "embeddedEntity",
  "mirrorOfNodeId",
  "rolledOverToDocId",
] as const;
export type OutlineConcurrentField = (typeof OUTLINE_CONCURRENT_FIELDS)[number];

export const PROPERTY_SCHEMA_SCOPE_TYPES = /*#__PURE__*/ defineLiteralSet([
  "workspace",
  "space",
  "project",
  "template",
]);
export type PropertySchemaScopeType = (typeof PROPERTY_SCHEMA_SCOPE_TYPES.values)[number];

/** Server-side scheduling filter matching Mobile's `scheduledDate === null` semantics. */
export const TASK_SCHEDULED_STATES = /*#__PURE__*/ defineLiteralSet([
  "all",
  "scheduled",
  "unscheduled",
]);
export type TaskScheduledState = (typeof TASK_SCHEDULED_STATES.values)[number];

export const CONTENT_TRUST_TIERS = /*#__PURE__*/ defineLiteralSet([
  "owner_authored",
  "agent_authored",
  "external_clip",
  "external_ingest",
  "collaborator_input",
]);
export type ContentTrustTier = (typeof CONTENT_TRUST_TIERS.values)[number];

export const WORKFLOW_STATE_CATEGORIES = /*#__PURE__*/ defineLiteralSet([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);
export type WorkflowStateCategory = (typeof WORKFLOW_STATE_CATEGORIES.values)[number];

export const WORKFLOW_SCOPE_TYPES = /*#__PURE__*/ defineLiteralSet([
  "workspace",
  "space",
  "project",
]);
export type WorkflowScopeType = (typeof WORKFLOW_SCOPE_TYPES.values)[number];

export const FILTER_RULE_OPERATORS = /*#__PURE__*/ defineLiteralSet([
  "is",
  "is_any_of",
  "is_not",
]);
export type FilterRuleOperator = (typeof FILTER_RULE_OPERATORS.values)[number];

export const SORT_DIRECTIONS = /*#__PURE__*/ defineLiteralSet(["asc", "desc"]);
export type SortDirection = (typeof SORT_DIRECTIONS.values)[number];

export const TOKEN_PERMISSIONS = /*#__PURE__*/ defineLiteralSet(["read", "append", "write", "admin"]);
export type TokenPermission = (typeof TOKEN_PERMISSIONS.values)[number];

export const WORKSPACE_ROLES = /*#__PURE__*/ defineLiteralSet(["owner", "admin", "editor", "viewer"]);
export type WorkspaceRole = (typeof WORKSPACE_ROLES.values)[number];

export const SYNC_MUTATION_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "applied",
  "merged",
  "redirected",
  "conflict",
  "rejected",
]);
export type SyncMutationStatus = (typeof SYNC_MUTATION_STATUSES.values)[number];

export const SYNC_LIFECYCLE_TRANSITIONS = /*#__PURE__*/ defineLiteralSet([
  "trash",
  "restore",
  "archive",
  "delete",
  "hard_delete",
]);
export type SyncLifecycleTransition = (typeof SYNC_LIFECYCLE_TRANSITIONS.values)[number];

/** Date bucket filter values accepted by the task center query spec (excludes `completed`). */
export const TASK_FILTER_DATE_BUCKETS = /*#__PURE__*/ defineLiteralSet([
  "today",
  "overdue",
  "anytime",
  "tomorrow",
  "week",
  "upcoming",
]);
export type TaskFilterDateBucket = (typeof TASK_FILTER_DATE_BUCKETS.values)[number];

export const OBJECT_QUERY_MAX_LIMIT = 500;
export const OBJECT_QUERY_MAX_FILTERS = 48;
