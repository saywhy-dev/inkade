import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  AttachEntityTagInput,
  AttachmentId,
  AttachmentRecord,
  BindEntityAttachmentInput,
  DetachEntityTagInput,
  EntityAttachmentId,
  EntityPropertySchema,
  EntityPropertySchemaId,
  EntityTagId,
  EntityTagRecord,
  ObjectBlobRecord,
  ObjectBlobRole,
  OpenEntityType,
  SpaceId,
  UnbindEntityAttachmentInput,
  UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import {
  asObjectId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  isCustomEntityType,
  isPlainRecord,
  normalizeTagKey,
  OBJECT_BLOB_SOURCES,
} from "@inkade/core/pure";
import type { InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { syncNonDocCachesFromReplica } from "../replica/replica-cache-sync.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  buildReplicaEntityRecord,
  readReplicaObjectBlobs,
  toReplicaSyncEntityType,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

const BLOB_ATTACHMENT_ENTITY_TYPES: ReadonlySet<OpenEntityType> = new Set<OpenEntityType>([
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
  CORE_ENTITY_TYPES.byKey.AttachmentMeta,
]);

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
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "attach",
      entityId: tagId,
      spaceId,
      targetType: vars.entityType,
      targetId: vars.entityId,
      tagKey: tagRecord.tagKey,
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_tag", tagId, tagRecord, {
                spaceId,
                scopeRootType: syncRootType,
                scopeRootId: vars.entityId,
                version: null,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });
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
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_tag",
      action: "detach",
      entityId: targetIdForOp,
      targetType: vars.entityType,
      targetId: vars.entityId,
      tagKey: normalized,
    },
    ...(replicaStore && matchedId
      ? { projection: { deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.EntityTag, entityId: matchedId }] } }
      : {}),
  });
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
    source: OBJECT_BLOB_SOURCES.byKey.Explicit,
    sourceRefId: "",
    createdAt: nowIso,
    deletedAt: null,
  };
  const scopeRootType =
    syncRootType === CORE_ENTITY_TYPES.byKey.Document ||
    syncRootType === CORE_ENTITY_TYPES.byKey.Task ||
    syncRootType === CORE_ENTITY_TYPES.byKey.Project ||
    (syncRootType !== null && isCustomEntityType(syncRootType))
      ? syncRootType
      : null;
  const hasMeta =
    replicaStore && vars.attachment
      ? Boolean(await replicaStore.getEntity("attachment_meta", vars.attachment.id))
      : true;
  const projectionPuts = replicaStore
    ? [
        buildReplicaEntityRecord("object_blob", bindingId, blobRecord, {
          spaceId,
          scopeRootType,
          scopeRootId: scopeRootType ? blobRecord.objectId : null,
          version: null,
          updatedAt: nowIso,
        }),
        ...(!hasMeta && vars.attachment
          ? [
              buildReplicaEntityRecord("attachment_meta", vars.attachment.id, vars.attachment, {
                spaceId,
                scopeRootType: null,
                scopeRootId: null,
                version: 1,
                updatedAt: nowIso,
              }),
            ]
          : []),
      ]
    : [];
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: bindingId,
      blobId: vars.attachmentId,
      targetType: vars.input.entityType,
      targetId: vars.input.entityId,
      role,
    },
    ...(projectionPuts.length > 0 ? { projection: { puts: projectionPuts } } : {}),
  });
  if (replicaStore) {
    await syncNonDocCachesFromReplica(
      deps.queryClient,
      replicaStore,
      BLOB_ATTACHMENT_ENTITY_TYPES,
    );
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
  if (replicaStore && !resolvedMatchedId) {
    const existingBindings = await readReplicaObjectBlobs(replicaStore, {
      blobId: vars.attachmentId,
      objectType: vars.input.entityType,
      objectId: vars.input.entityId,
    });
    if (existingBindings[0]) {
      resolvedMatchedId = existingBindings[0].id;
    }
  }
  const resolvedBindingId =
    resolvedMatchedId ?? createClientDeterministicId(ID_PREFIXES.entityAttachment);
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "object_blob",
      action: "unbind",
      entityId: resolvedBindingId,
      blobId: vars.attachmentId,
      targetType: vars.input.entityType,
      targetId: vars.input.entityId,
    },
    ...(replicaStore && resolvedMatchedId
      ? { projection: { deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, entityId: resolvedMatchedId }] } }
      : {}),
  });
  if (replicaStore) {
    await syncNonDocCachesFromReplica(
      deps.queryClient,
      replicaStore,
      BLOB_ATTACHMENT_ENTITY_TYPES,
    );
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
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "upsert",
      entityId: schemaId,
      entityType: schema.entityType,
      scopeType: schema.scopeType,
      scopeId: schema.scopeId,
      fields: vars.input.fields,
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_property_schema", schemaId, schema, {
                spaceId: schema.spaceId,
                scopeRootType: toReplicaSyncEntityType(schema.scopeType),
                scopeRootId: schema.scopeId ?? workspaceId,
                version: schema.schemaVersion,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });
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
  const replicaStore = deps.syncCtx.replicaStore;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_property_schema",
      action: "delete",
      entityId: schemaId,
    },
    ...(replicaStore
      ? {
          projection: {
            deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, entityId: schemaId }],
          },
        }
      : {}),
  });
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
