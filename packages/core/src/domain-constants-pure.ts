import { defineLiteralSet, defineLiteralSubset } from "./domain-literals.ts";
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

export const EDITABLE_DOCUMENT_KINDS = /*#__PURE__*/ defineLiteralSubset(DOCUMENT_KINDS, [
  "article",
  "outline",
]);
export type EditableDocumentKind = (typeof EDITABLE_DOCUMENT_KINDS.values)[number];

export const LIBRARY_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["list", "grid", "table", "board"]);
export type LibraryViewMode = (typeof LIBRARY_VIEW_MODES.values)[number];

export const LIBRARY_SORT_FIELDS = /*#__PURE__*/ defineLiteralSet([
  "updatedAt",
  "createdAt",
  "title",
  "kind",
]);
export type LibrarySortField = (typeof LIBRARY_SORT_FIELDS.values)[number];

export const ACTOR_TYPES = /*#__PURE__*/ defineLiteralSet(["human", "agent", "system"]);
export type ActorType = (typeof ACTOR_TYPES.values)[number];

export const HUMAN_AGENT_ACTOR_TYPES = /*#__PURE__*/ defineLiteralSubset(ACTOR_TYPES, [
  "human",
  "agent",
]);
export type HumanAgentActorType = (typeof HUMAN_AGENT_ACTOR_TYPES.values)[number];

export const ADE_THREAD_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "queued",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "archived",
  "canceled",
  "expired",
]);
export type AdeThreadStatus = (typeof ADE_THREAD_STATUSES.values)[number];

export const AGENT_STEP_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "pending",
  "running",
  "completed",
  "failed",
]);
export type AgentStepStatus = (typeof AGENT_STEP_STATUSES.values)[number];

export const PATCH_MODES = /*#__PURE__*/ defineLiteralSet(["replace", "append", "prepend"]);
export type SectionPatchMode = (typeof PATCH_MODES.values)[number];

export const HIGHLIGHT_COLORS = /*#__PURE__*/ defineLiteralSet(["amber", "emerald", "blue", "rose"]);
export type HighlightColor = (typeof HIGHLIGHT_COLORS.values)[number];

export const COMMENT_COLORS = /*#__PURE__*/ defineLiteralSet([
  "amber",
  "rose",
  "emerald",
  "sky",
  "violet",
  "slate",
]);
export type CommentColor = (typeof COMMENT_COLORS.values)[number];

export const COMMENT_AUTHOR_TYPES = /*#__PURE__*/ defineLiteralSet([
  "human",
  "agent",
  "collaborator",
]);
export type CommentAuthorType = (typeof COMMENT_AUTHOR_TYPES.values)[number];

export const PROPERTY_FIELD_TYPES = /*#__PURE__*/ defineLiteralSet([
  "text",
  "number",
  "select",
  "multi_select",
  "date",
  "checkbox",
  "url",
  "relation_doc",
]);
export type PropertyFieldType = (typeof PROPERTY_FIELD_TYPES.values)[number];

export const PROPERTY_NUMBER_FORMATS = /*#__PURE__*/ defineLiteralSet([
  "plain",
  "percent",
  "currency",
  "unit",
]);
export type PropertyNumberFormat = (typeof PROPERTY_NUMBER_FORMATS.values)[number];

export const TASK_PRIORITIES = /*#__PURE__*/ defineLiteralSet(["p1", "p2", "p3", "p4", "none"]);
export type TaskPriority = (typeof TASK_PRIORITIES.values)[number];

export const OBJECT_DEFAULT_LAYOUTS = /*#__PURE__*/ defineLiteralSet(["table", "cards", "board"]);
export type ObjectDefaultLayout = (typeof OBJECT_DEFAULT_LAYOUTS.values)[number];

export const SAVED_VIEW_TARGETS = /*#__PURE__*/ defineLiteralSet([
  "documents",
  "tasks",
  "projects",
]);
export type SavedViewTarget = (typeof SAVED_VIEW_TARGETS.values)[number];

export const BRIDGE_SESSION_STATUSES = /*#__PURE__*/ defineLiteralSet(["online", "offline"]);
export type BridgeSessionStatus = (typeof BRIDGE_SESSION_STATUSES.values)[number];

export const ARTIFACT_MIN_HEIGHT_PX = 160;
export const ARTIFACT_MAX_HEIGHT_PX = 1200;
export const ARTIFACT_DEFAULT_HEIGHT_PX = 420;
export const INKADE_ARTIFACT_CHANNEL = "inkade.artifact.v1" as const;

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

export const COMMENT_STATUS_FILTERS = /*#__PURE__*/ defineLiteralSet([
  "all",
  ...COMMENT_STATUSES.values,
]);
export type CommentStatusFilter = (typeof COMMENT_STATUS_FILTERS.values)[number];

export const MOBILE_CAPTURE_MORPH_MODES = /*#__PURE__*/ defineLiteralSet([
  "note",
  "task",
  "article",
  "outline",
]);
export type MobileCaptureMorphMode = (typeof MOBILE_CAPTURE_MORPH_MODES.values)[number];

export const QUICK_CAPTURE_INTENTS = /*#__PURE__*/ defineLiteralSubset(
  MOBILE_CAPTURE_MORPH_MODES,
  ["note", "task"],
);
export type QuickCaptureIntent = (typeof QUICK_CAPTURE_INTENTS.values)[number];

export const QUICK_CAPTURE_DESTINATIONS = /*#__PURE__*/ defineLiteralSet([
  "inbox",
  "space",
  "daily",
]);
export type QuickCaptureDestination = (typeof QUICK_CAPTURE_DESTINATIONS.values)[number];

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

export const AI_REWRITE_MODES = /*#__PURE__*/ defineLiteralSet(["rewrite", "lookup"]);
export type AiRewriteMode = (typeof AI_REWRITE_MODES.values)[number];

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

export const OBJECT_QUERY_SORT_FIELDS = /*#__PURE__*/ defineLiteralSet([
  "updated_at",
  "created_at",
  "title",
  "id",
  "order_key",
  "due_date",
  "scheduled_date",
  "pinned",
  "task_key",
]);
export type ObjectQuerySortField = (typeof OBJECT_QUERY_SORT_FIELDS.values)[number];

export const OBJECT_QUERY_MAX_LIMIT = 500;
export const OBJECT_QUERY_MAX_FILTERS = 48;

/** Single source of truth for the archive compression-ratio exemption threshold (256 KiB). */
export const IMPORT_ARCHIVE_RATIO_EXEMPT_BYTES = 256 * 1024;

export const DOCUMENT_AUTOSAVE_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "idle",
  "saving",
  "saved",
  "unsaved",
]);
export type DocumentAutosaveStatus = (typeof DOCUMENT_AUTOSAVE_STATUSES.values)[number];

export const MOBILE_TASKS_VIEW_MODES = /*#__PURE__*/ defineLiteralSet([
  "list",
  "agenda",
  "unscheduled",
]);
export type MobileTasksViewMode = (typeof MOBILE_TASKS_VIEW_MODES.values)[number];

export const SPACE_HUB_TABS = /*#__PURE__*/ defineLiteralSet([
  "docs",
  "tasks",
  "projects",
  "collab",
]);
export type SpaceHubTab = (typeof SPACE_HUB_TABS.values)[number];

export const AI_REWRITE_ACTIONS = /*#__PURE__*/ defineLiteralSet([
  "polish",
  "concise",
  "expand",
  "translate",
  "summarize",
  "custom",
]);
export type AiRewriteAction = (typeof AI_REWRITE_ACTIONS.values)[number];

export const ENTITY_LINK_REANCHOR_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "anchored",
  "reanchored",
  "orphaned",
]);
export type EntityLinkReanchorStatus = (typeof ENTITY_LINK_REANCHOR_STATUSES.values)[number];

export const OBJECT_BLOB_SOURCES = /*#__PURE__*/ defineLiteralSet(["explicit", "inline_ref"]);
export type ObjectBlobSource = (typeof OBJECT_BLOB_SOURCES.values)[number];

export const SUPPORTED_LOCALES = /*#__PURE__*/ defineLiteralSet(["zh-CN", "en-US"]);
export type SupportedLocale = (typeof SUPPORTED_LOCALES.values)[number];

export const QUERY_FILTER_OPERATORS = /*#__PURE__*/ defineLiteralSet([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "contains",
]);
export type QueryFilterOperator = (typeof QUERY_FILTER_OPERATORS.values)[number];

export const TASK_BUCKETS = /*#__PURE__*/ defineLiteralSet([
  "overdue",
  "today",
  "tomorrow",
  "week",
  "upcoming",
  "anytime",
  "completed",
]);
export type TaskBucket = (typeof TASK_BUCKETS.values)[number];

export const DOCUMENT_STATUSES = /*#__PURE__*/ defineLiteralSet(["draft", "active", "evergreen", "archived"]);
export type DocumentStatus = (typeof DOCUMENT_STATUSES.values)[number];

export const PROJECT_STATUSES = /*#__PURE__*/ defineLiteralSet(["backlog", "planned", "in_progress", "paused", "completed", "canceled"]);
export type ProjectStatus = (typeof PROJECT_STATUSES.values)[number];

export const TASK_SCHEDULE_SLOTS = /*#__PURE__*/ defineLiteralSet(["morning", "afternoon", "evening"]);
export type TaskScheduleSlot = (typeof TASK_SCHEDULE_SLOTS.values)[number];

export const TASK_RECURRENCE_MODES = /*#__PURE__*/ defineLiteralSet(["schedule", "completion"]);
export type TaskRecurrenceMode = (typeof TASK_RECURRENCE_MODES.values)[number];

export const TASK_SOURCE_KINDS = /*#__PURE__*/ defineLiteralSet(["native", "markdown_mirror"]);
export type TaskSourceKind = (typeof TASK_SOURCE_KINDS.values)[number];

export const TASK_RECURRENCE_RULES = /*#__PURE__*/ defineLiteralSet(["daily", "weekdays", "weekly", "monthly"]);
export type TaskRecurrencePreset = (typeof TASK_RECURRENCE_RULES.values)[number];

export const OBJECT_ENGINE_TRAITS = /*#__PURE__*/ defineLiteralSet(["ProseBody", "TreeBody", "WorkItem"]);
export type ObjectEngineTrait = (typeof OBJECT_ENGINE_TRAITS.values)[number];

export const OBJECT_CAPABILITIES = /*#__PURE__*/ defineLiteralSet([
  "cvrRoot", "spaceScoped", "scope", "tags", "tagScope", "links", "attachments", "comments",
  "customProperties", "threads", "search", "trustTier", "reversibleUndo", ...OBJECT_ENGINE_TRAITS.values,
]);
export type ObjectCapability = (typeof OBJECT_CAPABILITIES.values)[number];

export const OBJECT_BLOB_ROLES = /*#__PURE__*/ defineLiteralSet(["primary", "inline", "cover", "source", "attachment", "source_pdf", "companion"]);
export type ObjectBlobRole = (typeof OBJECT_BLOB_ROLES.values)[number];

export const SAVED_VIEW_DISPLAY_MODES = /*#__PURE__*/ defineLiteralSet(["grid", "table", "board"]);
export type SavedViewDisplayMode = (typeof SAVED_VIEW_DISPLAY_MODES.values)[number];

export const ENTITY_LINK_RELATION_KINDS = /*#__PURE__*/ defineLiteralSet(["wikilink", "embeds", "derived_from", "blocks", "duplicate", "relates_to", "mirrors_block", "governs"]);
export type EntityLinkRelationKind = (typeof ENTITY_LINK_RELATION_KINDS.values)[number];

export const PROPERTY_OPTION_COLORS = /*#__PURE__*/ defineLiteralSet(["indigo", "blue", "teal", "emerald", "amber", "orange", "rose", "pink", "violet", "slate"]);
export type PropertyOptionColor = (typeof PROPERTY_OPTION_COLORS.values)[number];

export const AGENT_ACTIVITY_KINDS = /*#__PURE__*/ defineLiteralSet(["thought", "action", "plan", "elicitation", "response", "error"]);
export type AgentActivityKind = (typeof AGENT_ACTIVITY_KINDS.values)[number];

export const AGENT_APPROVAL_RISKS = /*#__PURE__*/ defineLiteralSet(["low", "medium", "high"]);
export type AgentApprovalRisk = (typeof AGENT_APPROVAL_RISKS.values)[number];

export const AGENT_APPROVAL_DECISIONS = /*#__PURE__*/ defineLiteralSet(["approved", "denied", "adjusted"]);
export type AgentApprovalDecision = (typeof AGENT_APPROVAL_DECISIONS.values)[number];

export const HUMAN_DECISION_URGENCIES = /*#__PURE__*/ defineLiteralSet(["normal", "high"]);
export type HumanDecisionUrgency = (typeof HUMAN_DECISION_URGENCIES.values)[number];

export const AGENT_PENDING_REQUEST_KINDS = /*#__PURE__*/ defineLiteralSet(["approval", "blocking_question"]);
export type AgentPendingRequestKind = (typeof AGENT_PENDING_REQUEST_KINDS.values)[number];

export const AGENT_STEERING_MODES = /*#__PURE__*/ defineLiteralSet(["queued", "interrupt"]);
export type AgentSteeringMode = (typeof AGENT_STEERING_MODES.values)[number];

export const BLOB_EXTRACTION_ERROR_CODES = /*#__PURE__*/ defineLiteralSet([
  "EXTRACTION_TIMEOUT",
  "EXTRACTION_LIMIT_EXCEEDED",
  "EXTRACTION_UNSUPPORTED",
  "EXTRACTION_FAILED",
]);
export type BlobExtractionErrorCode = (typeof BLOB_EXTRACTION_ERROR_CODES.values)[number];
