import {
  asProjectId,
  asSpaceId,
  attachEntityTagInputSchema,
  bindEntityAttachmentInputSchema,
  detachEntityTagInputSchema,
  ID_PREFIXES,
  InkadeError,
  normalizeTagKey,
  tagMatchesHierarchyFilter,
  upsertEntityPropertySchemaInputSchema,
  type PropertySchemaScopeType,
  type Space,
  type SpaceId,
  type SyncMutationOp,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertCanBindExistingAttachment,
  purgeDocumentAttachmentFts,
} from "../attachment-service.ts";
import { authorizePolymorphicEntity } from "../entity-target-auth.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { handleCommentLinkSyncOp } from "./sync-push-comments-links.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import type { SyncEntityHandlerDeps, SyncOpHandledResult } from "./sync-push-entity-types.ts";

export type SyncEntityKernelOp = Extract<
  SyncMutationOp,
  {
    readonly kind:
      | "entity_comment.create"
      | "entity_comment.update"
      | "entity_comment.delete"
      | "entity_link.create"
      | "entity_link.update"
      | "entity_link.delete"
      | "tag.attach"
      | "tag.detach"
      | "attachment.bind_entity"
      | "attachment.unbind_entity"
      | "entity_property_schema.upsert"
      | "entity_property_schema.delete";
  }
>;

function assertTagAllowedForPrincipal(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  if (!allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern))) {
    throw new InkadeError("FORBIDDEN", `Token tagAllowlist does not allow tag "${tagKey}"`);
  }
}

async function authorizeSchemaWriteScope(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  scopeType: PropertySchemaScopeType,
  scopeId: string | null | undefined,
  allSpaces: readonly Space[],
  notFoundMessage = "Property schema not found",
): Promise<SpaceId | null> {
  assertNonEmptyWritePrincipal(principal, "mutate property schema");
  if (scopeType === "workspace" || scopeType === "template") {
    assertAdminPrincipal(principal, allSpaces);
    assertScope(
      principal.scope,
      "write",
      { entityType: "entity_property_schema", spaceId: null },
      allSpaces,
    );
    return null;
  }
  if (scopeType === "space") {
    if (
      !scopeId ||
      !allSpaces.some((s) => s.id === scopeId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: asSpaceId(scopeId) }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    const spaceId = asSpaceId(scopeId);
    assertVisibleThenScope(
      principal,
      "write",
      { entityType: "entity_property_schema", spaceId },
      allSpaces,
      notFoundMessage,
    );
    return spaceId;
  }
  if (!scopeId) throw new InkadeError("VALIDATION_ERROR", "project property schema requires scopeId");
  let projectSpaceId: SpaceId;
  try {
    const { project } = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      asProjectId(scopeId),
      "write",
      { allSpaces },
    );
    projectSpaceId = project.spaceId;
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    "write",
    { entityType: "entity_property_schema", spaceId: projectSpaceId },
    allSpaces,
    notFoundMessage,
  );
  return projectSpaceId;
}

async function handleTagAttachOrDetach(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityKernelOp, { kind: "tag.attach" | "tag.detach" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, op.kind);
  const tagKey = normalizeTagKey(op.tagKey);
  assertTagAllowedForPrincipal(principal, tagKey);

  if (op.kind === "tag.attach") {
    assertSyncDeterministicId(ID_PREFIXES.entityTag, op.entityId, "tag.attach");
    attachEntityTagInputSchema.parse({ entityType: op.targetType, entityId: op.targetId, tagKey });
    const target = await authorizePolymorphicEntity(deps, principal, op.targetType, op.targetId, "write", "tags");
    assertScope(
      principal.scope,
      "write",
      { entityType: "entity_tag", spaceId: target.spaceId, tags: [...target.tags, tagKey] },
      target.allSpaces,
    );
    const attached = await deps.entityTagRepo.attachTag(
      wsId,
      target.spaceId,
      { entityType: op.targetType, entityId: op.targetId },
      tagKey,
      { id: op.entityId },
    );
    return { status: "applied", canonicalEntityId: attached.id, entity: attached, mutated: true };
  }

  detachEntityTagInputSchema.parse({ entityType: op.targetType, entityId: op.targetId, tagKey });
  const target = await authorizePolymorphicEntity(deps, principal, op.targetType, op.targetId, "write", "tags");
  assertVisibleThenScope(
    principal,
    "write",
    { entityType: "entity_tag", spaceId: target.spaceId, tags: target.tags },
    target.allSpaces,
    `Tag binding not found on ${op.targetId}`,
  );
  const detached = await deps.entityTagRepo.detachTag(
    wsId,
    { entityType: op.targetType, entityId: op.targetId },
    tagKey,
  );
  return {
    status: "applied",
    canonicalEntityId: detached?.id ?? op.entityId,
    entity: detached ?? undefined,
    mutated: detached !== null,
  };
}

async function handleAttachmentEntityBinding(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityKernelOp, { kind: "attachment.bind_entity" | "attachment.unbind_entity" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, op.kind);

  if (op.kind === "attachment.bind_entity") {
    assertSyncDeterministicId(ID_PREFIXES.entityAttachment, op.entityId, "attachment.bind_entity");
    const parsed = bindEntityAttachmentInputSchema.parse({
      entityType: op.targetType,
      entityId: op.targetId,
      role: op.role,
    });
    const target = await authorizePolymorphicEntity(deps, principal, parsed.entityType, parsed.entityId, "write", "attachments");
    assertScope(
      principal.scope,
      "write",
      { entityType: "attachment_meta", spaceId: target.spaceId, tags: target.tags },
      target.allSpaces,
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: "entity_attachment", spaceId: target.spaceId, tags: target.tags },
      target.allSpaces,
    );
    const attachment = await deps.attachmentRepo.getAttachmentById(wsId, op.attachmentId);
    if (!attachment) throw new InkadeError("NOT_FOUND", `Attachment "${op.attachmentId}" not found`);
    await assertCanBindExistingAttachment(deps, principal, attachment, target.allSpaces);
    const bound = await deps.entityAttachmentRepo.bindEntityAttachment(wsId, {
      id: op.entityId,
      spaceId: target.spaceId,
      entityType: parsed.entityType,
      entityId: parsed.entityId,
      attachmentId: op.attachmentId,
      role: parsed.role,
    });
    return { status: "applied", canonicalEntityId: bound.id, entity: bound, mutated: true };
  }

  const target = await authorizePolymorphicEntity(deps, principal, op.targetType, op.targetId, "write", "attachments");
  assertScope(
    principal.scope,
    "write",
    { entityType: "attachment_meta", spaceId: target.spaceId, tags: target.tags },
    target.allSpaces,
  );
  assertScope(
    principal.scope,
    "soft_delete",
    { entityType: "entity_attachment", spaceId: target.spaceId, tags: target.tags },
    target.allSpaces,
  );
  const removed = await deps.entityAttachmentRepo.unbindEntityAttachment(
    wsId,
    op.attachmentId,
    { entityType: op.targetType, entityId: op.targetId },
  );
  if (op.targetType === "document") {
    await purgeDocumentAttachmentFts(deps, wsId, op.attachmentId, op.targetType, op.targetId);
  }
  return { status: "applied", canonicalEntityId: removed[0]?.id ?? op.entityId, mutated: removed.length > 0 };
}

async function handleEntityPropertySchemaSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityKernelOp, { kind: "entity_property_schema.upsert" | "entity_property_schema.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);

  if (op.kind === "entity_property_schema.upsert") {
    assertSyncDeterministicId(ID_PREFIXES.entityPropertySchema, op.entityId, "entity_property_schema.upsert");
    const parsed = upsertEntityPropertySchemaInputSchema.parse({
      entityType: op.entityType,
      scopeType: op.scopeType,
      scopeId: op.scopeId ?? null,
      fields: op.fields,
    });
    const spaceId = await authorizeSchemaWriteScope(deps, principal, parsed.scopeType, parsed.scopeId, spaces);
    const saved = await deps.entityPropertyRepo.upsertPropertySchema(wsId, {
      id: op.entityId,
      entityType: parsed.entityType,
      scopeType: parsed.scopeType,
      scopeId: parsed.scopeId ?? null,
      spaceId,
      fields: parsed.fields,
    });
    return { status: "applied", canonicalEntityId: saved.id, newVersion: saved.schemaVersion, entity: saved, mutated: true };
  }

  assertNonEmptyWritePrincipal(principal, "delete property schema");
  const schemas = await deps.entityPropertyRepo.listPropertySchemas(wsId);
  const existing = schemas.find((s) => s.id === op.entityId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Property schema "${op.entityId}" not found`);
  }
  await authorizeSchemaWriteScope(
    deps,
    principal,
    existing.scopeType,
    existing.scopeId,
    spaces,
    `Property schema "${op.entityId}" not found`,
  );
  await deps.entityPropertyRepo.upsertPropertySchema(wsId, {
    entityType: existing.entityType,
    scopeType: existing.scopeType,
    scopeId: existing.scopeId,
    spaceId: existing.spaceId,
    fields: [],
  });
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
}

export async function handleEntityKernelSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityKernelOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "entity_comment.create":
    case "entity_comment.update":
    case "entity_comment.delete":
    case "entity_link.create":
    case "entity_link.update":
    case "entity_link.delete":
      return handleCommentLinkSyncOp(deps, principal, op);
    case "tag.attach":
    case "tag.detach":
      return handleTagAttachOrDetach(deps, principal, op);
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return handleAttachmentEntityBinding(deps, principal, op);
    case "entity_property_schema.upsert":
    case "entity_property_schema.delete":
      return handleEntityPropertySchemaSyncOp(deps, principal, op);
  }
}
