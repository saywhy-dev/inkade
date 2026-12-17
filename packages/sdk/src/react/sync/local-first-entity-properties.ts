import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  normalizeTagKey,
  type AttachEntityTagInput,
  asObjectId,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type DetachEntityTagInput,
  type EntityAttachmentId,
  type EntityPropertySchema,
  type EntityPropertySchemaId,
  type EntityTagId,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type ObjectBlobRole,
  type SpaceId,
  type UnbindEntityAttachmentInput,
  type UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  applyOptimisticAttachmentBindToReplicaAndCaches,
  removeOptimisticAttachmentBindFromReplicaAndCaches,
} from "../replica/replica-cache-sync.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, toReplicaSyncEntityType } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstAttachTagInput extends AttachEntityTagInput {
  readonly id?: EntityTagId | undefined;
  readonly spaceId?: SpaceId | undefined;
}

export interface LocalFirstDetachTagInput extends DetachEntityTagInput {
  readonly id?: EntityTagId | undefined;
}

export interface LocalFirstBindAttachmentInput {
  readonly id?: EntityAttachmentId | undefined;
  readonly attachmentId: AttachmentId;
  readonly input: BindEntityAttachmentInput;
  readonly attachment?: AttachmentRecord | undefined;
}

export interface LocalFirstUnbindAttachmentInput {
  readonly id?: EntityAttachmentId | undefined;
  readonly attachmentId: AttachmentId;
  readonly input: UnbindEntityAttachmentInput;
}

export interface LocalFirstUpsertPropertySchemaInput {
  readonly schemaId?: EntityPropertySchemaId | undefined;
  readonly input: UpsertEntityPropertySchemaInput;
}

export interface UseLocalFirstEntityPropertyMutationsResult {
  readonly attachTag: UseMutationResult<{ readonly mutationId: string | null }, Error, LocalFirstAttachTagInput>;
  readonly detachTag: UseMutationResult<{ readonly mutationId: string | null }, Error, LocalFirstDetachTagInput>;
  readonly bindAttachment: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstBindAttachmentInput
  >;
  readonly unbindAttachment: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstUnbindAttachmentInput
  >;
  readonly upsertPropertySchema: UseMutationResult<
    { readonly schema: EntityPropertySchema | null; readonly mutationId: string | null },
    Error,
    LocalFirstUpsertPropertySchemaInput
  >;
  readonly deletePropertySchema: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    EntityPropertySchemaId
  >;
}

interface PropertyRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

const DEFAULT_SPACE_ID = asSpaceId("spc_default");

async function runAttachTag(
  deps: PropertyRunnerDeps,
  vars: LocalFirstAttachTagInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).entityTags.attach({
      entityType: vars.entityType,
      entityId: vars.entityId,
      tagKey: vars.tagKey,
    });
    await Promise.all(inkadeInvalidations.tagsChanged(deps.queryClient));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const tagId = vars.id ?? createClientDeterministicId(ID_PREFIXES.entityTag);
  const nowIso = new Date().toISOString();
  const syncRootType = toReplicaSyncEntityType(vars.entityType);
  const target =
    replicaStore && syncRootType ? await replicaStore.getEntity(syncRootType, vars.entityId) : null;
  const spaceId = vars.spaceId ?? target?.spaceId ?? DEFAULT_SPACE_ID;
  const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
  const tagRecord: EntityTagRecord = {
    id: tagId,
    workspaceId,
    spaceId,
    entityType: vars.entityType,
    entityId: vars.entityId,
    tagKey: normalizeTagKey(vars.tagKey),
    createdAt: nowIso,
    deletedAt: null,
  };
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_tag",
    action: "attach",
    entityId: tagId,
    spaceId,
    targetType: vars.entityType,
    targetId: vars.entityId,
    tagKey: tagRecord.tagKey,
  });
  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("entity_tag", tagId, tagRecord, {
        spaceId,
        scopeRootType: syncRootType,
        scopeRootId: vars.entityId,
        version: null,
        updatedAt: nowIso,
      }),
    ]);
  }
  return { mutationId: record.mutationId };
}

async function runDetachTag(
  deps: PropertyRunnerDeps,
  vars: LocalFirstDetachTagInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).entityTags.detach(vars);
    await Promise.all(inkadeInvalidations.tagsChanged(deps.queryClient));
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const normalized = normalizeTagKey(vars.tagKey);
  let matchedId = vars.id;
  const syncRootType = toReplicaSyncEntityType(vars.entityType);
  if (replicaStore && !matchedId) {
    const candidates = await replicaStore.listEntities<EntityTagRecord>("entity_tag", {
      ...(syncRootType ? { scopeRootType: syncRootType } : {}),
      scopeRootId: vars.entityId,
    });
    const found = candidates.find(
      (c) => isPlainRecord(c.data) && c.data.tagKey === normalized && c.data.deletedAt === null,
    );
    if (found) matchedId = found.entityId as EntityTagId;
  }
  const targetIdForOp = matchedId ?? createClientDeterministicId(ID_PREFIXES.entityTag);
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_tag",
    action: "detach",
    entityId: targetIdForOp,
    targetType: vars.entityType,
    targetId: vars.entityId,
    tagKey: normalized,
  });
  if (replicaStore && matchedId) {
    await replicaStore.deleteEntity("entity_tag", matchedId);
  }
  return { mutationId: record.mutationId };
}

async function runBindAttachment(
  deps: PropertyRunnerDeps,
  vars: LocalFirstBindAttachmentInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).entityAttachments.bind(vars.attachmentId, vars.input);
    await Promise.all(
      inkadeInvalidations.attachmentBound(deps.queryClient, {
        entityType: vars.input.entityType,
        entityId: vars.input.entityId,
      }),
    );
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const bindingId = vars.id ?? createClientDeterministicId(ID_PREFIXES.entityAttachment);
  const nowIso = new Date().toISOString();
  const syncRootType = toReplicaSyncEntityType(vars.input.entityType);
  const target =
    replicaStore && syncRootType
      ? await replicaStore.getEntity(syncRootType, vars.input.entityId)
      : null;
  const spaceId = target?.spaceId ?? DEFAULT_SPACE_ID;
  const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
  const role: ObjectBlobRole = vars.input.role ?? "inline";
  const blobRecord: ObjectBlobRecord = {
    id: bindingId,
    workspaceId,
    spaceId,
    objectType: vars.input.entityType,
    objectId: asObjectId(vars.input.entityId),
    blobId: vars.attachmentId,
    role,
    source: "explicit",
    sourceRefId: "",
    createdAt: nowIso,
    deletedAt: null,
  };
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "object_blob",
    action: "bind",
    entityId: bindingId,
    blobId: vars.attachmentId,
    targetType: vars.input.entityType,
    targetId: vars.input.entityId,
    role,
  });
  if (replicaStore) {
    await applyOptimisticAttachmentBindToReplicaAndCaches({
      queryClient: deps.queryClient,
      replicaStore,
      binding: blobRecord,
      spaceId,
      nowIso,
      attachment: vars.attachment,
    });
  }
  return { mutationId: record.mutationId };
}

async function runUnbindAttachment(
  deps: PropertyRunnerDeps,
  vars: LocalFirstUnbindAttachmentInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).entityAttachments.unbind(vars.attachmentId, vars.input);
    await Promise.all(
      inkadeInvalidations.attachmentBound(deps.queryClient, {
        entityType: vars.input.entityType,
        entityId: vars.input.entityId,
      }),
    );
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  let resolvedMatchedId = vars.id;
  if (replicaStore && !resolvedMatchedId) {
    const syncRootType = toReplicaSyncEntityType(vars.input.entityType);
    const bindings = await replicaStore.listEntities<ObjectBlobRecord>("object_blob", {
      ...(syncRootType ? { scopeRootType: syncRootType } : {}),
      scopeRootId: vars.input.entityId,
    });
    const matched = bindings.find(
      (b) =>
        isPlainRecord(b.data) &&
        b.data.blobId === vars.attachmentId &&
        b.data.objectType === vars.input.entityType &&
        b.data.objectId === vars.input.entityId &&
        b.data.deletedAt === null,
    );
    if (matched) resolvedMatchedId = matched.entityId as EntityAttachmentId;
  }
  const resolvedBindingId =
    resolvedMatchedId ?? createClientDeterministicId(ID_PREFIXES.entityAttachment);
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "object_blob",
    action: "unbind",
    entityId: resolvedBindingId,
    blobId: vars.attachmentId,
    targetType: vars.input.entityType,
    targetId: vars.input.entityId,
  });
  if (replicaStore) {
    await removeOptimisticAttachmentBindFromReplicaAndCaches({
      queryClient: deps.queryClient,
      replicaStore,
      blobId: vars.attachmentId,
      objectType: vars.input.entityType,
      objectId: vars.input.entityId,
      explicitId: resolvedMatchedId,
    });
  }
  return { mutationId: record.mutationId };
}

async function runUpsertPropertySchema(
  deps: PropertyRunnerDeps,
  vars: LocalFirstUpsertPropertySchemaInput,
): Promise<{ readonly schema: EntityPropertySchema | null; readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    const schema = await requireInkadeClient(deps.client).propertySchemas.upsert(vars.input);
    await Promise.all(inkadeInvalidations.propertySchemaChanged(deps.queryClient));
    return { schema, mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const schemaId = vars.schemaId ?? createClientDeterministicId(ID_PREFIXES.entityPropertySchema);
  const nowIso = new Date().toISOString();
  const workspaceId = await resolveWorkspaceId(replicaStore, deps.queryClient);
  const schema: EntityPropertySchema = {
    id: schemaId,
    workspaceId,
    spaceId: vars.input.spaceId ?? null,
    entityType: vars.input.entityType ?? "document",
    scopeType: vars.input.scopeType ?? "workspace",
    scopeId: vars.input.scopeId ?? null,
    fields: vars.input.fields.map((field) => ({
      ...field,
      options: field.options ?? [],
      showInTable: field.showInTable ?? true,
      showInCard: field.showInCard ?? true,
      requiredByAgent: field.requiredByAgent ?? false,
    })),
    schemaVersion: 1,
    updatedAt: nowIso,
  };
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_property_schema",
    action: "upsert",
    entityId: schemaId,
    entityType: schema.entityType,
    scopeType: schema.scopeType,
    scopeId: schema.scopeId,
    fields: vars.input.fields,
  });
  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("entity_property_schema", schemaId, schema, {
        spaceId: schema.spaceId,
        scopeRootType: toReplicaSyncEntityType(schema.scopeType),
        scopeRootId: schema.scopeId ?? workspaceId,
        version: schema.schemaVersion,
        updatedAt: nowIso,
      }),
    ]);
  }
  return { schema, mutationId: record.mutationId };
}

async function runDeletePropertySchema(
  deps: PropertyRunnerDeps,
  schemaId: EntityPropertySchemaId,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).propertySchemas.delete(schemaId);
    await Promise.all(inkadeInvalidations.propertySchemaChanged(deps.queryClient));
    return { mutationId: null };
  }
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_property_schema",
    action: "delete",
    entityId: schemaId,
  });
  await deps.syncCtx.replicaStore?.deleteEntity("entity_property_schema", schemaId);
  return { mutationId: record.mutationId };
}

/** Local-first Sync V3 entity tags, object blobs, and property schema mutations. */
export function useLocalFirstEntityPropertyMutations(): UseLocalFirstEntityPropertyMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: PropertyRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const attachTag = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstAttachTagInput) => runAttachTag(deps, vars),
  });
  const detachTag = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDetachTagInput) => runDetachTag(deps, vars),
  });
  const bindAttachment = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstBindAttachmentInput) => runBindAttachment(deps, vars),
  });
  const unbindAttachment = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUnbindAttachmentInput) => runUnbindAttachment(deps, vars),
  });
  const upsertPropertySchema = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpsertPropertySchemaInput) => runUpsertPropertySchema(deps, vars),
  });
  const deletePropertySchema = useMutation({
    networkMode: "always",
    mutationFn: (schemaId: EntityPropertySchemaId) => runDeletePropertySchema(deps, schemaId),
  });

  return {
    attachTag,
    detachTag,
    bindAttachment,
    unbindAttachment,
    upsertPropertySchema,
    deletePropertySchema,
  };
}
