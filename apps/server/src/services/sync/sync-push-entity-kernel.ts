import {
  asProjectId,
  asSpaceId,
  attachEntityTagInputSchema,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  createThreadBindingInputSchema,
  DEFAULT_HOST_KIND,
  detachEntityTagInputSchema,
  ID_PREFIXES,
  InkadeError,
  normalizeTagKey,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  updateThreadBindingInputSchema,
  upsertEntityPropertySchemaInputSchema,
  type PropertySchemaScopeType,
  type Space,
  type SpaceId,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  assertCanBindExistingAttachment,
  purgeDocumentAttachmentFts,
} from "../attachment-service.ts";
import { authorizeTargetEntity } from "../entity-target-auth.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import { promoteDelegatedTaskOnRunningBindingInTx } from "../task/delegation.ts";
import { assertNoProtectedSyncFields } from "./protected-fields.ts";
import {
  handleCommentLinkSyncOp,
  type SyncCommentLinkOp,
} from "./sync-push-comments-links.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import type {
  SyncEntityHandlerDeps,
  SyncKernelEntityOp,
  SyncOpHandledResult,
} from "./sync-push-entity-types.ts";

export type SyncEntityKernelOp = SyncCommentLinkOp | SyncKernelEntityOp;

function assertTagAllowedForPrincipal(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  const normalizedKey = normalizeTagKey(tagKey);
  if (!allowlist.some((pattern) => normalizeTagKey(pattern) === normalizedKey)) {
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
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace || scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template) {
    assertAdminPrincipal(principal, allSpaces);
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, spaceId: null },
      allSpaces,
    );
    return null;
  }
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space) {
    if (
      !scopeId ||
      !allSpaces.some((s) => s.id === scopeId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: asSpaceId(scopeId) }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    const spaceId = asSpaceId(scopeId);
    assertVisibleThenScope(
      principal,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, spaceId },
      allSpaces,
      notFoundMessage,
    );
    return spaceId;
  }
  if (!scopeId) throw new InkadeError("VALIDATION_ERROR", "project property schema requires scopeId");
  let projectSpaceId: SpaceId;
  try {
    const { project } = await loadAuthorizedProject(
      deps.kernel,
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
    { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, spaceId: projectSpaceId },
    allSpaces,
    notFoundMessage,
  );
  return projectSpaceId;
}

async function handleTagAttachOrDetach(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncKernelEntityOp, { relation: "entity_tag" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, `entity_tag.${op.action}`);
  const tagKey = normalizeTagKey(op.tagKey);
  assertTagAllowedForPrincipal(principal, tagKey);

  if (op.action === "attach") {
    assertSyncDeterministicId(ID_PREFIXES.entityTag, op.entityId, "entity_tag.attach");
    attachEntityTagInputSchema.parse({ entityType: op.targetType, entityId: op.targetId, tagKey });
    const { loaded: target, allSpaces } = await authorizeTargetEntity(
      deps.kernel,
      principal,
      { entityType: op.targetType, entityId: op.targetId },
      "write",
      { unsupportedContext: "tags" },
    );
    const resolvedSpaceId = target.spaceId ?? op.spaceId ?? null;
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.EntityTag, spaceId: resolvedSpaceId, tags: [...target.tags, tagKey] },
      allSpaces,
    );
    if (!resolvedSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Tag binding requires a target with spaceId");
    }
    const attached = await deps.kernel.object.attachTag(
      wsId,
      resolvedSpaceId,
      { entityType: op.targetType, entityId: op.targetId },
      tagKey,
      { id: op.entityId },
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: attached.id, entity: attached, mutated: true };
  }

  detachEntityTagInputSchema.parse({ entityType: op.targetType, entityId: op.targetId, tagKey });
  const { loaded: target, allSpaces } = await authorizeTargetEntity(
    deps.kernel,
    principal,
    { entityType: op.targetType, entityId: op.targetId },
    "write",
    { unsupportedContext: "tags" },
  );
  assertVisibleThenScope(
    principal,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.EntityTag, spaceId: target.spaceId, tags: target.tags },
    allSpaces,
    `Tag binding not found on ${op.targetId}`,
  );
  const detached = await deps.kernel.object.detachTag(
    wsId,
    { entityType: op.targetType, entityId: op.targetId },
    tagKey,
  );
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: detached?.id ?? op.entityId,
    entity: detached ?? undefined,
    mutated: detached !== null,
  };
}

async function handleAttachmentEntityBinding(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncKernelEntityOp, { relation: "object_blob" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, `object_blob.${op.action}`);

  if (op.action === "bind") {
    assertSyncDeterministicId(ID_PREFIXES.entityAttachment, op.entityId, "object_blob.bind");
    const { loaded: target, allSpaces } = await authorizeTargetEntity(
      deps.kernel,
      principal,
      { entityType: op.targetType, entityId: op.targetId },
      "write",
      { unsupportedContext: "attachments" },
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: target.spaceId, tags: target.tags },
      allSpaces,
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, spaceId: target.spaceId, tags: target.tags },
      allSpaces,
    );
    const attachment = await deps.kernel.blob.getAttachmentById(wsId, op.blobId);
    if (!attachment) throw new InkadeError("NOT_FOUND", `Attachment "${op.blobId}" not found`);
    await assertCanBindExistingAttachment(deps.kernel, principal, attachment, allSpaces);

    const existingBindings = await deps.kernel.blob.listObjectBlobs(
      wsId,
      op.targetType,
      op.targetId,
    );
    const source = op.source ?? "explicit";
    const sourceRefId = op.sourceRefId ?? "";
    const duplicate = existingBindings.find(
      (b) =>
        b.id === op.entityId ||
        (b.blobId === op.blobId &&
          b.role === op.role &&
          b.source === source &&
          b.sourceRefId === sourceRefId),
    );
    if (duplicate) {
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: duplicate.id, entity: duplicate, mutated: false };
    }
    const bound = await deps.kernel.blob.bindObjectBlob(wsId, {
      id: op.entityId,
      spaceId: target.spaceId,
      objectType: op.targetType,
      objectId: op.targetId,
      blobId: op.blobId,
      role: op.role,
      source,
      sourceRefId,
    });
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: bound.id, entity: bound, mutated: true };
  }

  const { loaded: target, allSpaces } = await authorizeTargetEntity(
    deps.kernel,
    principal,
    { entityType: op.targetType, entityId: op.targetId },
    "write",
    { unsupportedContext: "attachments" },
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId: target.spaceId, tags: target.tags },
    allSpaces,
  );
  assertScope(
    principal.scope,
    "soft_delete",
    { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, spaceId: target.spaceId, tags: target.tags },
    allSpaces,
  );
  const removed = await deps.kernel.blob.unbindObjectBlobs(wsId, op.targetType, op.targetId, {
    blobId: op.blobId,
    ...(op.role !== undefined ? { role: op.role } : {}),
    ...(op.sourceRefId !== undefined ? { sourceRefId: op.sourceRefId } : {}),
  });
  if (op.targetType === CORE_ENTITY_TYPES.byKey.Document) {
    await purgeDocumentAttachmentFts(deps.kernel, wsId, op.blobId, op.targetType, op.targetId);
  }
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: removed[0]?.id ?? op.entityId, mutated: removed.length > 0 };
}

async function handleEntityPropertySchemaSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncKernelEntityOp, { relation: "entity_property_schema" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, wsId);

  if (op.action === "upsert") {
    assertSyncDeterministicId(ID_PREFIXES.entityPropertySchema, op.entityId, "entity_property_schema.upsert");
    const parsed = upsertEntityPropertySchemaInputSchema.parse({
      entityType: op.entityType,
      scopeType: op.scopeType,
      scopeId: op.scopeId ?? null,
      fields: op.fields,
    });
    const spaceId = await authorizeSchemaWriteScope(deps, principal, parsed.scopeType, parsed.scopeId, spaces);
    const saved = await deps.kernel.object.upsertPropertySchema(wsId, {
      id: op.entityId,
      entityType: parsed.entityType,
      scopeType: parsed.scopeType,
      scopeId: parsed.scopeId ?? null,
      spaceId,
      fields: parsed.fields,
    });
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: saved.id, newVersion: saved.schemaVersion, entity: saved, mutated: true };
  }

  assertNonEmptyWritePrincipal(principal, "delete property schema");
  const schemas = await deps.kernel.object.listPropertySchemas(wsId);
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
  await deps.kernel.object.upsertPropertySchema(wsId, {
    entityType: existing.entityType,
    scopeType: existing.scopeType,
    scopeId: existing.scopeId,
    spaceId: existing.spaceId,
    fields: [],
  });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

async function handleThreadBindingSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncKernelEntityOp, { relation: "thread_binding" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  if (op.action === "delete") {
    assertNonEmptyWritePrincipal(principal, "thread_binding.delete");
    const existing = await deps.kernel.object.getThreadBindingById(wsId, op.entityId);
    if (!existing) {
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
    }
    if (
      (op.targetType && existing.target.entityType !== op.targetType) ||
      (op.targetId && existing.target.entityId !== op.targetId)
    ) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${op.entityId}" not found`);
    }
    const { loaded: target, allSpaces } = await authorizeTargetEntity(
      deps.kernel,
      principal,
      existing.target,
      "soft_delete",
    );
    assertScope(
      principal.scope,
      "soft_delete",
      { entityType: CORE_ENTITY_TYPES.byKey.ThreadBinding, spaceId: target.spaceId, tags: target.tags },
      allSpaces,
    );
    await deps.kernel.object.deleteThreadBinding(wsId, existing.id);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
  }

  assertNonEmptyWritePrincipal(principal, "thread_binding.upsert");
  assertSyncDeterministicId(ID_PREFIXES.threadBinding, op.entityId, "thread_binding.upsert");
  const { loaded: target, allSpaces } = await authorizeTargetEntity(
    deps.kernel,
    principal,
    { entityType: op.targetType, entityId: op.targetId },
    "append",
  );
  const spaceId = op.spaceId ?? target.spaceId;
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.ThreadBinding, spaceId, tags: target.tags },
    allSpaces,
  );
  const rawExternalThreadId =
    "externalThreadId" in op.input && typeof op.input.externalThreadId === "string"
      ? op.input.externalThreadId
      : undefined;
  if (rawExternalThreadId) {
    const rawAdeKind =
      "adeKind" in op.input && typeof op.input.adeKind === "string"
        ? op.input.adeKind
        : DEFAULT_HOST_KIND;
    const byExternal = await deps.kernel.object.getThreadBindingByExternal(
      wsId,
      rawAdeKind,
      rawExternalThreadId,
    );
    if (byExternal && byExternal.id !== op.entityId) {
      throw new InkadeError(
        "CONFLICT",
        `External thread "${rawExternalThreadId}" is already bound to "${byExternal.id}"`,
      );
    }
  }
  const existing = await deps.kernel.object.getThreadBindingById(wsId, op.entityId);
  if (existing) {
    if (
      existing.target.entityType !== target.target.entityType ||
      existing.target.entityId !== target.target.entityId
    ) {
      await authorizeTargetEntity(deps.kernel, principal, existing.target, "append", {
        allowTrashed: true,
        allSpaces,
      });
    }
    if ("externalThreadId" in op.input && typeof op.input.externalThreadId === "string" && op.input.title) {
      const parsed = createThreadBindingInputSchema.parse({
        ...op.input,
        target: target.target,
        spaceId: spaceId ?? undefined,
      });
      const updated = await deps.kernel.withTx(async () => {
        const row = await deps.kernel.object.upsertThreadBinding(wsId, parsed, { id: existing.id });
        await promoteDelegatedTaskOnRunningBindingInTx(deps.kernel, wsId, row);
        return row;
      });
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
    }
    const parsedPatch = updateThreadBindingInputSchema.parse(op.input);
    const updated = await deps.kernel.withTx(async () => {
      const row = await deps.kernel.object.updateThreadBinding(wsId, existing.id, parsedPatch);
      await promoteDelegatedTaskOnRunningBindingInTx(deps.kernel, wsId, row);
      return row;
    });
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
  }

  const parsedCreate = createThreadBindingInputSchema.parse({
    ...op.input,
    target: target.target,
    spaceId: spaceId ?? undefined,
  });
  const created = await deps.kernel.withTx(async () => {
    const row = await deps.kernel.object.upsertThreadBinding(wsId, parsedCreate, {
      id: op.entityId,
      createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
    });
    await promoteDelegatedTaskOnRunningBindingInTx(deps.kernel, wsId, row);
    return row;
  });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleEntityKernelSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityKernelOp,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  assertNoProtectedSyncFields(op);
  switch (op.relation) {
    case CORE_ENTITY_TYPES.byKey.EntityComment:
    case CORE_ENTITY_TYPES.byKey.EntityLink:
      return handleCommentLinkSyncOp(deps, principal, op, execCtx);
    case CORE_ENTITY_TYPES.byKey.EntityTag:
      return handleTagAttachOrDetach(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.ObjectBlob:
      return handleAttachmentEntityBinding(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.EntityPropertySchema:
      return handleEntityPropertySchemaSyncOp(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.ThreadBinding:
      return handleThreadBindingSyncOp(deps, principal, op);
  }
}
