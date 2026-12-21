import { defineLiteralSet } from "./domain-literals.ts";

/**
 * Zero-dependency, Zod-free protocol constants for lightweight hosts (e.g. Clipper content scripts)
 * that cannot afford to evaluate full `@inkade/core` schemas or Zod runtimes.
 */

/**
 * Wire-only sync protocol version mirror for lightweight hosts (bumped with `SYNC_MAX_PROTOCOL_VERSION`).
 * Local storage, namespace hashing, replica metadata, and D5 storage guards MUST use
 * `LOCAL_SYNC_STORAGE_VERSION` instead.
 */
export const PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 4 as const;

/**
 * Local client storage schema version (namespace hash, replica meta default, Mobile contract, D5 guard).
 * Decoupled from wire `SYNC_*_PROTOCOL_VERSION` so bumping the wire protocol never orphans or wipes local data.
 */
export const LOCAL_SYNC_STORAGE_VERSION = 4 as const;

/**
 * Frozen legacy local storage schema version used by future one-way storage migration code.
 */
export const LEGACY_LOCAL_SYNC_STORAGE_VERSION = 3 as const;

export const PROTOCOL_LITE_CLASS_A_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  "workspace",
  "object_type",
  "space",
  "workflow_state",
  "project",
  "project_milestone",
  "document",
  "outline_node",
  "task",
  "entity_tag",
  "entity_comment",
  "entity_link",
  "object_blob",
  "entity_property_schema",
  "document_template",
  "saved_view",
  "workspace_tag",
  "user_preferences",
]);

export const PROTOCOL_LITE_CLASS_B_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  "attachment_meta",
  "document_asset",
  "document_artifact",
  "thread_binding",
  "calendar_event",
  "context_pack",
  "task_reminder",
  "focus_session",
]);

export const PROTOCOL_LITE_ENTITY_TYPES = /*#__PURE__*/ defineLiteralSet([
  ...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values,
  ...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values,
]);

export type ProtocolLiteClassAEntityType = (typeof PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.values)[number];
export type ProtocolLiteClassBEntityType = (typeof PROTOCOL_LITE_CLASS_B_ENTITY_TYPES.values)[number];
export type ProtocolLiteEntityType = (typeof PROTOCOL_LITE_ENTITY_TYPES.values)[number];

export const PROTOCOL_LITE_ID_PREFIXES = {
  workspace: "ws",
  space: "spc",
  document: "doc",
  outlineNode: "nod",
  link: "lnk",
  threadBinding: "bnd",
  attachment: "att",
  template: "tpl",
  savedView: "view",
  calendarEvent: "cevt",
  contextPack: "pack",
  documentAsset: "ast",
  documentArtifact: "art",
  task: "tsk",
  project: "prj",
  projectMilestone: "mls",
  workflowState: "wst",
  taskReminder: "rem",
  focusSession: "foc",
  taskAssignment: "tas",
  entityTag: "etg",
  entityAttachment: "eat",
  entityComment: "cmt",
  entityPropertySchema: "eps",
  entityChunk: "chk",
} as const;

export const PROTOCOL_LITE_MANIFEST_HASH =
  "e4ed58923b0918a0531c36ad815d7bfaa7fd373a8d1436e0f56c82bdc50164b4" as const;

export const SYNC_CHECKSUM_BUCKET_COUNT = 64 as const;
