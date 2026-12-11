/**
 * Zero-dependency, Zod-free protocol constants for lightweight hosts (e.g. Clipper content scripts)
 * that cannot afford to evaluate full `@inkade/core` schemas or Zod runtimes.
 */

export const PROTOCOL_LITE_SYNC_PROTOCOL_VERSION = 2 as const;

export const PROTOCOL_LITE_CLASS_A_ENTITY_TYPES = [
  "workspace",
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
  "entity_attachment",
  "entity_property_schema",
  "document_template",
  "saved_view",
  "workspace_tag",
  "user_preferences",
] as const;

export const PROTOCOL_LITE_CLASS_B_ENTITY_TYPES = [
  "attachment_meta",
  "document_asset",
  "document_artifact",
  "thread_binding",
  "calendar_event",
  "context_pack",
  "task_reminder",
  "focus_session",
] as const;

export const PROTOCOL_LITE_ENTITY_TYPES = [
  ...PROTOCOL_LITE_CLASS_A_ENTITY_TYPES,
  ...PROTOCOL_LITE_CLASS_B_ENTITY_TYPES,
] as const;

export type ProtocolLiteClassAEntityType = (typeof PROTOCOL_LITE_CLASS_A_ENTITY_TYPES)[number];
export type ProtocolLiteClassBEntityType = (typeof PROTOCOL_LITE_CLASS_B_ENTITY_TYPES)[number];
export type ProtocolLiteEntityType = (typeof PROTOCOL_LITE_ENTITY_TYPES)[number];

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
  "c6b7d6240cb8142ae2ad1f82119b9a686c5ca5b3f56c7eea9620b8c2e6ffd086" as const;
