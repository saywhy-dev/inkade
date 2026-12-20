import { and, eq, inArray, sql } from "drizzle-orm";
import {
  CORE_ENTITY_TYPES,
  ENTITY_REGISTRY,
  type EntityType,
  type ObjectCapability,
} from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { objectTypes } from "../../../schema/sqlite.ts";

/**
 * Idempotent seed for all built-in `CORE_ENTITY_TYPES` derived directly from the registry.
 *
 * `object_types` is the governance authority for the `objects(type_id, id)` composite FK, so
 * EVERY workspace creation path (production and test) must seed these rows before inserting an
 * `objects` header. Capabilities are derived from `ENTITY_REGISTRY` (never from a second registry)
 * plus the three specialized engine traits.
 */
const ENGINE_TRAITS: Readonly<Record<string, readonly ObjectCapability[]>> = {
  document: ["ProseBody"],
  outline_node: ["TreeBody"],
  task: ["WorkItem"],
};

const TYPE_ICONS: Readonly<Record<EntityType, string>> = {
  workspace: "layout-grid",
  object_type: "package",
  space: "folder",
  workflow_state: "flag",
  project: "briefcase",
  project_milestone: "flag",
  document: "file-text",
  outline_node: "list",
  task: "task",
  entity_tag: "tag",
  entity_comment: "pen",
  entity_link: "link",
  object_blob: "paperclip",
  entity_property_schema: "database",
  document_template: "clipboard",
  saved_view: "search",
  workspace_tag: "tag",
  user_preferences: "user",
  attachment_meta: "paperclip",
  document_asset: "image",
  document_artifact: "layers",
  thread_binding: "zap",
  calendar_event: "calendar",
  context_pack: "box",
  task_reminder: "bell",
  focus_session: "clock",
  entity_property_index: "hash",
};

function capabilitiesFor(entityType: EntityType): readonly ObjectCapability[] {
  const reg = ENTITY_REGISTRY[entityType];
  const caps: ObjectCapability[] = [];
  if (reg.cvrRoot) caps.push("cvrRoot");
  if (reg.spaceScoped) caps.push("spaceScoped");
  if (reg.supportsScope) caps.push("scope");
  if (reg.supportsTags) caps.push("tags");
  if (reg.supportsTagScope) caps.push("tagScope");
  if (reg.supportsLinks) caps.push("links");
  if (reg.supportsAttachments) caps.push("attachments");
  if (reg.supportsComments) caps.push("comments");
  if (reg.supportsCustomProperties) caps.push("customProperties");
  if (reg.supportsThreads) caps.push("threads");
  if (reg.supportsSearch) caps.push("search");
  if (reg.supportsTrustTier) caps.push("trustTier");
  if (reg.supportsReversibleUndo) caps.push("reversibleUndo");
  caps.push(...(ENGINE_TRAITS[entityType] ?? []));
  return caps;
}

function displayNameFor(entityType: string): string {
  return entityType
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Inserts all built-in `CORE_ENTITY_TYPES` in one `INSERT ... ON CONFLICT DO NOTHING` statement:
 * re-seeding never overwrites governance edits, and no workspace can host an `objects` row
 * without a valid type registry. Deliberately NO in-memory memoization: a workspace seeded
 * inside a transaction that later rolls back must be re-seeded on the next attempt.
 * Returns the number of rows the statement reported as inserted.
 */
export function seedBuiltInObjectTypesSync(
  db: InkadeSqliteDb,
  workspaceId: string,
  nowIso: string,
): number {
  const values = CORE_ENTITY_TYPES.values.map((entityType) => {
    const name = displayNameFor(entityType);
    return {
      workspaceId,
      typeId: entityType,
      name,
      pluralName: `${name}s`,
      icon: TYPE_ICONS[entityType],
      description: `Built-in ${entityType} object type`,
      capabilitiesJson: JSON.stringify(capabilitiesFor(entityType)),
      defaultLayout: "table" as const,
      builtIn: true,
      allowAgentWrite: false,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
  });
  if (values.length === 0) return 0;
  const existing = db
    .select({ count: sql<number>`count(*)` })
    .from(objectTypes)
    .where(
      and(
        eq(objectTypes.workspaceId, workspaceId),
        eq(objectTypes.builtIn, true),
        inArray(objectTypes.typeId, [...CORE_ENTITY_TYPES.values]),
      ),
    )
    .get();
  if ((Number(existing?.count ?? 0)) >= CORE_ENTITY_TYPES.values.length) return 0;
  db.insert(objectTypes).values(values).onConflictDoNothing().run();
  return values.length;
}
