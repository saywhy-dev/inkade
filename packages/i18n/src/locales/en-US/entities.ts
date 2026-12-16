import type { zhCNEntities } from "../zh-CN/entities.ts";

export const enUSEntities: typeof zhCNEntities extends infer T
  ? { readonly [K in keyof T]: { readonly [P in keyof T[K]]: string } }
  : never = {
  entities: {
    workspace: "Workspace",
    object_type: "Object Type",
    space: "Space",
    workflow_state: "Workflow State",
    project: "Project",
    project_milestone: "Project Milestone",
    document: "Document",
    outline_node: "Outline Node",
    task: "Task",
    entity_tag: "Entity Tag",
    entity_comment: "Comment & Highlight",
    entity_link: "Entity Link",
    object_blob: "Object Blob",
    entity_property_schema: "Property Schema",
    document_template: "Document Template",
    saved_view: "Saved View",
    workspace_tag: "Workspace Tag",
    user_preferences: "User Preferences",
    attachment_meta: "Attachment Metadata",
    document_asset: "Document Asset",
    document_artifact: "Document Artifact",
    thread_binding: "AI Thread Binding",
    calendar_event: "Calendar Event",
    context_pack: "Context Pack",
    task_reminder: "Task Reminder",
    focus_session: "Focus Session",
    entity_property_index: "Property Index",
  },
};
