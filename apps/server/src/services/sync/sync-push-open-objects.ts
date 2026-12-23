import {
  ACTOR_TYPES,
  AUDIT_PRINCIPAL_KINDS,
  createObjectTypeInputSchema,
  DOCUMENT_VISIBILITIES,
  InkadeError,
  isCustomEntityType,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  TOKEN_PERMISSIONS,
  updateObjectTypeInputSchema,
  type CustomEntityType,
  type ObjectRecord,
  type ObjectTypeRecord,
  type SCOPE_ACTIONS,
  type Space,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import type { PreparedInlineBlobRefs } from "../inline-blob-refs.ts";
import { pickLeastTrustedTier } from "../../lib/trust.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
  isWorkspaceOwnerPrincipal,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  assertAuthorizedSyncCoverBlob,
  assertCustomObjectWriteAllowed,
  assertNoProtectedSyncFields,
  assertSyncGovernanceMutationAllowed,
  requireRegisteredCustomObjectType,
} from "./protected-fields.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";
import {
  SyncRejectedError,
  type SyncEntityHandlerDeps,
  type SyncOpHandledResult,
  type SyncOpenObjectOp,
} from "./sync-push-entity-types.ts";

function resolveSyncObjectAuthorTrustTier(principal: Principal) {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) return "agent_authored" as const;
  return isWorkspaceOwnerPrincipal(principal)
    ? ("owner_authored" as const)
    : ("collaborator_input" as const);
}

async function handleObjectTypeOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncOpenObjectOp, { entityType: "object_type" }>,
): Promise<SyncOpHandledResult> {
  await assertSyncGovernanceMutationAllowed(principal, deps.kernel, `sync:${op.op}:object_type`);
  if (!isCustomEntityType(op.entityId)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Object type "${op.entityId}" is built-in and immutable`,
    );
  }
  const existing = await deps.kernel.object.getObjectType(principal.workspaceId, op.entityId);

  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    if (!existing || existing.deletedAt !== null) {
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
    }
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      throw new SyncRejectedError(
        "VERSION_CONFLICT",
        `Object type "${op.entityId}" version mismatch: expected ${op.expectedVersion}, got ${existing.version}`,
      );
    }
    const liveCount = await deps.kernel.object.countLiveObjectsByType(
      principal.workspaceId,
      op.entityId,
    );
    if (liveCount > 0) {
      throw new SyncRejectedError(
        "CONFLICT",
        `Cannot delete object type "${op.entityId}" while ${liveCount} live objects reference it`,
      );
    }
    const deleted = await deps.kernel.object.softDeleteObjectType(
      principal.workspaceId,
      op.entityId,
      op.expectedVersion,
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: deleted };
  }

  if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    if (!existing || existing.deletedAt !== null) {
      throw new SyncRejectedError("NOT_FOUND", `Object type "${op.entityId}" not found`);
    }
    const expectedVersion = op.expectedVersion ?? op.patch.expectedVersion;
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new SyncRejectedError(
        "VERSION_CONFLICT",
        `Object type "${op.entityId}" version mismatch: expected ${expectedVersion}, got ${existing.version}`,
      );
    }
    const parsed = updateObjectTypeInputSchema.parse({
      ...op.patch,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    });
    const updated = await deps.kernel.object.updateObjectType(principal.workspaceId, op.entityId, {
      name: parsed.name,
      pluralName: parsed.pluralName,
      icon: parsed.icon,
      description: parsed.description,
      capabilities: parsed.capabilities,
      defaultLayout: parsed.defaultLayout,
      allowAgentWrite: parsed.allowAgentWrite,
      expectedVersion: parsed.expectedVersion,
    });
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: updated.typeId,
      newVersion: updated.version,
      entity: updated,
      mutated: true,
    };
  }

  // object.upsert on object_type
  if (!existing) {
    const { expectedVersion, ...createFields } = op.payload;
    if (expectedVersion !== undefined) {
      throw new SyncRejectedError(
        "VERSION_CONFLICT",
        `Object type "${op.entityId}" does not exist for expectedVersion ${expectedVersion}`,
      );
    }
    const parsed = createObjectTypeInputSchema.parse({
      typeId: op.entityId,
      ...createFields,
    });
    const created = await deps.kernel.object.createObjectType(principal.workspaceId, {
      typeId: parsed.typeId,
      name: parsed.name,
      pluralName: parsed.pluralName,
      icon: parsed.icon,
      description: parsed.description,
      capabilities: parsed.capabilities,
      defaultLayout: parsed.defaultLayout,
      allowAgentWrite: parsed.allowAgentWrite,
    });
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: created.typeId,
      newVersion: created.version,
      entity: created,
      mutated: true,
    };
  }

  if (existing.deletedAt !== null) {
    throw new SyncRejectedError("CONFLICT", `Object type "${op.entityId}" was previously deleted`);
  }
  if (op.payload.expectedVersion !== undefined && existing.version !== op.payload.expectedVersion) {
    throw new SyncRejectedError(
      "VERSION_CONFLICT",
      `Object type "${op.entityId}" version mismatch: expected ${op.payload.expectedVersion}, got ${existing.version}`,
    );
  }
  const parsed = updateObjectTypeInputSchema.parse(op.payload);
  const updated = await deps.kernel.object.updateObjectType(principal.workspaceId, op.entityId, {
    name: parsed.name,
    pluralName: parsed.pluralName,
    icon: parsed.icon,
    description: parsed.description,
    capabilities: parsed.capabilities,
    defaultLayout: parsed.defaultLayout,
    allowAgentWrite: parsed.allowAgentWrite,
    expectedVersion: parsed.expectedVersion,
  });
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: updated.typeId,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

function assertCustomSpaceExists(allSpaces: readonly Space[], spaceId: string | null | undefined): void {
  if (!spaceId) return;
  if (!allSpaces.some((s) => s.id === spaceId)) {
    throw new SyncRejectedError("NOT_FOUND", `Space "${spaceId}" not found`);
  }
}

async function authorizeExistingCustomObject(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  objectId: string,
  expectedTypeId: CustomEntityType,
  action: typeof SCOPE_ACTIONS.byKey.Write | typeof SCOPE_ACTIONS.byKey.Admin,
  allSpaces: readonly Space[],
): Promise<{ readonly existing: ObjectRecord; readonly tags: readonly string[] }> {
  const existing = await deps.kernel.object.getObjectById(principal.workspaceId, objectId, {
    scope: { includeTrashed: true, includeSystem: true },
  });
  if (!existing || existing.deletedAt !== null || existing.typeId !== expectedTypeId) {
    throw new SyncRejectedError("NOT_FOUND", `Object "${objectId}" not found`);
  }
  if (existing.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
    throw new SyncRejectedError("NOT_FOUND", `Object "${objectId}" not found`);
  }
  const tags = await deps.kernel.object.listTagsForEntity(
    principal.workspaceId,
    existing.typeId,
    existing.id,
  );
  const target = {
    entityType: existing.typeId,
    spaceId: existing.spaceId,
    tags,
    trustTier: existing.trustTier,
  };
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new SyncRejectedError("NOT_FOUND", `Object "${objectId}" not found`);
  }
  assertScope(principal.scope, action, target, allSpaces, { hideUnseen: true });
  return { existing, tags };
}

function reconcileCustomObjectInlineRefs(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  saved: ObjectRecord,
  preparedRefs: PreparedInlineBlobRefs | undefined,
): void {
  if (!preparedRefs) return;
  deps.kernel.blob.reconcileInlineBlobRefs({
    workspaceId: principal.workspaceId,
    objectType: saved.typeId,
    objectId: saved.id,
    authorizedBlobIds: preparedRefs.authorizedBlobIds,
    spaceId: saved.spaceId,
    callerActorKey: resolvePrincipalActorKey(principal),
    hasBlobMarker: preparedRefs.hasBlobMarker,
    occurredAt: saved.updatedAt,
  });
}

async function handleCustomObjectUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  typeRow: ObjectTypeRecord,
  allSpaces: readonly Space[],
  op: Extract<SyncOpenObjectOp, { op: "object.upsert"; entityType: CustomEntityType }>,
): Promise<SyncOpHandledResult> {
  const preparedRefs = deps.preparedInlineRefs?.get(syncInlineRefsKey(op.entityType, op.entityId));
  const existing = await deps.kernel.object.getObjectById(principal.workspaceId, op.entityId, {
    scope: { includeTrashed: true, includeSystem: true },
  });
  if (existing) {
    if (existing.deletedAt !== null || existing.typeId !== op.entityType || existing.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
      throw new SyncRejectedError("CONFLICT", `Object "${op.entityId}" cannot be overwritten`);
    }
    const tags = await deps.kernel.object.listTagsForEntity(
      principal.workspaceId,
      existing.typeId,
      existing.id,
    );
    const nextSpaceId = op.payload.spaceId !== undefined ? op.payload.spaceId : existing.spaceId;
    assertCustomSpaceExists(allSpaces, nextSpaceId);
    const authorTier = resolveSyncObjectAuthorTrustTier(principal);
    const nextTrustTier = pickLeastTrustedTier([existing.trustTier, authorTier]);
    assertScope(
      principal.scope,
      "write",
      { entityType: existing.typeId, spaceId: existing.spaceId, tags, trustTier: existing.trustTier },
      allSpaces,
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: op.entityType, spaceId: nextSpaceId, tags, trustTier: nextTrustTier },
      allSpaces,
    );
    const nextData = op.payload.data ?? existing.data;
    await assertCustomObjectWriteAllowed(
      principal,
      deps.kernel,
      typeRow,
      nextData,
      nextSpaceId,
      allSpaces,
    );
    await assertAuthorizedSyncCoverBlob(deps.kernel, principal, op.payload.coverBlobId, allSpaces);
    const updated = await deps.kernel.object.updateObject(principal.workspaceId, existing.id, {
      spaceId: op.payload.spaceId,
      parentId: op.payload.parentId,
      title: op.payload.title,
      summary: op.payload.summary,
      icon: op.payload.icon,
      coverBlobId: op.payload.coverBlobId,
      trustTier: nextTrustTier,
      data: op.payload.data,
    });
    reconcileCustomObjectInlineRefs(deps, principal, updated, preparedRefs);
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: updated.id,
      newVersion: updated.version,
      entity: updated,
      mutated: true,
    };
  }

  const targetSpaceId = op.payload.spaceId ?? null;
  assertCustomSpaceExists(allSpaces, targetSpaceId);
  const trustTier = resolveSyncObjectAuthorTrustTier(principal);
  assertScope(
    principal.scope,
    "write",
    { entityType: op.entityType, spaceId: targetSpaceId, tags: [], trustTier },
    allSpaces,
  );
  const data = op.payload.data ?? {};
  await assertCustomObjectWriteAllowed(
    principal,
    deps.kernel,
    typeRow,
    data,
    targetSpaceId,
    allSpaces,
  );
  await assertAuthorizedSyncCoverBlob(deps.kernel, principal, op.payload.coverBlobId, allSpaces);
  const created = await deps.kernel.object.createObject(principal.workspaceId, {
    id: op.entityId,
    typeId: op.entityType,
    spaceId: targetSpaceId,
    parentId: op.payload.parentId ?? null,
    title: op.payload.title,
    summary: op.payload.summary,
    icon: op.payload.icon ?? null,
    coverBlobId: op.payload.coverBlobId ?? null,
    trustTier,
    data,
  });
  reconcileCustomObjectInlineRefs(deps, principal, created, preparedRefs);
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: created.id,
    newVersion: created.version,
    entity: created,
    mutated: true,
  };
}

async function handleCustomObjectPatch(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  typeRow: ObjectTypeRecord,
  allSpaces: readonly Space[],
  op: Extract<SyncOpenObjectOp, { op: "object.patch"; entityType: CustomEntityType }>,
): Promise<SyncOpHandledResult> {
  const preparedRefs = deps.preparedInlineRefs?.get(syncInlineRefsKey(op.entityType, op.entityId));
  const { existing, tags } = await authorizeExistingCustomObject(
    deps,
    principal,
    op.entityId,
    op.entityType,
    "write",
    allSpaces,
  );
  const expectedVersion = op.expectedVersion ?? op.patch.expectedVersion;
  if (expectedVersion !== undefined && existing.version !== expectedVersion) {
    throw new SyncRejectedError(
      "VERSION_CONFLICT",
      `Object "${op.entityId}" version mismatch: expected ${expectedVersion}, got ${existing.version}`,
    );
  }
  const nextSpaceId = op.patch.spaceId !== undefined ? op.patch.spaceId : existing.spaceId;
  assertCustomSpaceExists(allSpaces, nextSpaceId);
  const authorTier = resolveSyncObjectAuthorTrustTier(principal);
  const nextTrustTier = pickLeastTrustedTier([existing.trustTier, authorTier]);
  assertScope(
    principal.scope,
    "write",
    { entityType: op.entityType, spaceId: nextSpaceId, tags, trustTier: nextTrustTier },
    allSpaces,
  );
  await assertCustomObjectWriteAllowed(
    principal,
    deps.kernel,
    typeRow,
    op.patch.data ?? existing.data,
    nextSpaceId,
    allSpaces,
  );
  await assertAuthorizedSyncCoverBlob(deps.kernel, principal, op.patch.coverBlobId, allSpaces);
  const updated = await deps.kernel.object.updateObject(principal.workspaceId, existing.id, {
    spaceId: op.patch.spaceId,
    parentId: op.patch.parentId,
    title: op.patch.title,
    summary: op.patch.summary,
    icon: op.patch.icon,
    coverBlobId: op.patch.coverBlobId,
    trustTier: nextTrustTier,
    data: op.patch.data,
    expectedVersion,
  });
  reconcileCustomObjectInlineRefs(deps, principal, updated, preparedRefs);
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: updated.id,
    newVersion: updated.version,
    entity: updated,
    mutated: true,
  };
}

async function handleCustomObjectLifecycle(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  op: Extract<SyncOpenObjectOp, { op: "object.lifecycle"; entityType: CustomEntityType }>,
): Promise<SyncOpHandledResult> {
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete) {
    const existing = await deps.kernel.object.getObjectById(principal.workspaceId, op.entityId, {
      scope: { includeTrashed: true, includeSystem: true },
    });
    if (!existing || existing.deletedAt !== null) {
      if (!hasUnrestrictedEntityReadScope(principal)) {
        throw new SyncRejectedError("NOT_FOUND", `Object "${op.entityId}" not found`);
      }
      if (principal.scope.denyHardDelete !== false) {
        throw new SyncRejectedError(
          "HARD_DELETE_BLOCKED",
          "hard_delete is blocked by token policy (denyHardDelete)",
        );
      }
      if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
        throw new SyncRejectedError("FORBIDDEN", "Hard delete requires admin permission");
      }
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
    }
    if (existing.typeId !== op.entityType || existing.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
      throw new SyncRejectedError("NOT_FOUND", `Object "${op.entityId}" not found`);
    }
    const tags = await deps.kernel.object.listTagsForEntity(
      principal.workspaceId,
      existing.typeId,
      existing.id,
    );
    const target = {
      entityType: existing.typeId,
      spaceId: existing.spaceId,
      tags,
      trustTier: existing.trustTier,
    };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
      throw new SyncRejectedError("NOT_FOUND", `Object "${op.entityId}" not found`);
    }
    assertScope(principal.scope, "hard_delete", target, allSpaces, { hideUnseen: true });
    const typeRow = await requireRegisteredCustomObjectType(
      deps.kernel,
      principal.workspaceId,
      op.entityType,
    );
    if (!typeRow.allowAgentWrite && principal.actorType === ACTOR_TYPES.byKey.Agent) {
      throw new SyncRejectedError(
        "FORBIDDEN",
        `External agents cannot write unmanaged object type "${typeRow.typeId}" without opt-in`,
      );
    }
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      throw new SyncRejectedError(
        "VERSION_CONFLICT",
        `Object "${op.entityId}" version mismatch: expected ${op.expectedVersion}, got ${existing.version}`,
      );
    }
    const deleted = await deps.kernel.object.hardDeleteObject(principal.workspaceId, op.entityId);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: deleted };
  }

  const typeRow = await requireRegisteredCustomObjectType(
    deps.kernel,
    principal.workspaceId,
    op.entityType,
  );
  if (!typeRow.allowAgentWrite && principal.actorType === ACTOR_TYPES.byKey.Agent) {
    throw new SyncRejectedError(
      "FORBIDDEN",
      `External agents cannot write unmanaged object type "${typeRow.typeId}" without opt-in`,
    );
  }
  const { existing } = await authorizeExistingCustomObject(
    deps,
    principal,
    op.entityId,
    op.entityType,
    "write",
    allSpaces,
  );
  if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
    throw new SyncRejectedError(
      "VERSION_CONFLICT",
      `Object "${op.entityId}" version mismatch: expected ${op.expectedVersion}, got ${existing.version}`,
    );
  }
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash) {
    if (existing.trashedAt !== null) {
      return {
        status: SYNC_MUTATION_STATUSES.byKey.Applied,
        canonicalEntityId: existing.id,
        newVersion: existing.version,
        entity: existing,
        mutated: false,
      };
    }
    const trashed = await deps.kernel.object.trashObject(principal.workspaceId, existing.id);
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: trashed.id,
      newVersion: trashed.version,
      entity: trashed,
      mutated: true,
    };
  }
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
    if (existing.trashedAt === null) {
      return {
        status: SYNC_MUTATION_STATUSES.byKey.Applied,
        canonicalEntityId: existing.id,
        newVersion: existing.version,
        entity: existing,
        mutated: false,
      };
    }
    const restored = await deps.kernel.object.restoreObject(principal.workspaceId, existing.id);
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: restored.id,
      newVersion: restored.version,
      entity: restored,
      mutated: true,
    };
  }
  throw new InkadeError(
    "VALIDATION_ERROR",
    `Unsupported lifecycle transition "${op.transition}" for custom object`,
  );
}

/** Handles Sync V3 `object_type` and `custom:*` mutations through `CommandPipeline`. */
export async function handleOpenObjectSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncOpenObjectOp,
): Promise<SyncOpHandledResult> {
  assertNoProtectedSyncFields(op);
  if (op.entityType === "object_type") {
    return handleObjectTypeOp(deps, principal, op);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    return handleCustomObjectLifecycle(deps, principal, allSpaces, op);
  }
  const typeRow = await requireRegisteredCustomObjectType(
    deps.kernel,
    principal.workspaceId,
    op.entityType,
  );
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    return handleCustomObjectUpsert(deps, principal, typeRow, allSpaces, op);
  }
  return handleCustomObjectPatch(deps, principal, typeRow, allSpaces, op);
}
