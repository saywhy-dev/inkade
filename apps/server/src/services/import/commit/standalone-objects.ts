import { createHash } from "node:crypto";
import {
  ACTOR_TYPES,
  asObjectId,
  createId,
  createObjectInputSchema,
  entityLinkRelationKindSchema,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  isCustomEntityType,
  resolveEffectivePropertySchema,
  validatePropertiesAgainstSchema,
  type AttachmentId,
  type ExportedObjectEntry,
  type ObjectRecord,
  type Space,
  type SpaceId,
  type StandaloneObjectImportReport,
  type WorkspaceStandaloneObjectManifest,
  CORE_ENTITY_TYPES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { CommandPipeline } from "../../../application/command-pipeline.ts";
import { defineCommand } from "../../../application/command-contract.ts";
import type { ExecutionContext } from "../../../application/execution-context.ts";
import type { Principal } from "../../../types.ts";
import type { ValidatedStandaloneArchive } from "../standalone-object-zip.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  assertScope,
  assertTrustTierAllowedForWrite,
  buildEntityScopePushdown,
} from "../../scope-guard.ts";
import type { AttachmentService } from "../../attachment-service.ts";
import type { ImportRollbackLedger } from "./rollback.ts";
import { createObjectCommands } from "../../object/commands.ts";
import type { ObjectTypeService } from "../../object/object-type-service.ts";
import type { ObjectService } from "../../object/object-service.ts";
import { pickMinimumTrustTier, resolveTaskAuthorTrustTier } from "../../task/types.ts";

export interface StandaloneObjectCommitDeps {
  readonly kernel: InkadeDbKernel;
  readonly attachmentService: AttachmentService;
  readonly objectTypes: ObjectTypeService;
  readonly objects: ObjectService;
  readonly commandPipeline: CommandPipeline;
}

export interface StandaloneObjectCommitInput {
  readonly deps: StandaloneObjectCommitDeps;
  readonly validated: ValidatedStandaloneArchive;
  readonly principal: Principal;
  readonly execCtx: ExecutionContext;
  readonly allSpaces: readonly Space[];
  readonly rootSpace: Space;
  readonly spaceIdBySourceId: ReadonlyMap<string, SpaceId>;
  readonly batchId: string;
  readonly writtenStorageKeys: string[];
  readonly rollback?: ImportRollbackLedger | undefined;
}

interface CreateImportedObjectInput {
  readonly input: {
    readonly id: string;
    readonly typeId: ExportedObjectEntry["typeId"];
    readonly spaceId: SpaceId;
    readonly title: string;
    readonly summary: string;
    readonly icon: string | null;
    readonly coverBlobId: AttachmentId | null;
    readonly trustTier: ExportedObjectEntry["trustTier"];
    readonly visibility: ExportedObjectEntry["visibility"];
    readonly data: Record<string, unknown>;
  };
}

function findImportedSpaceByPath(
  allSpaces: readonly Space[],
  spacePath: string,
): Space | undefined {
  const segments = spacePath.split("/").filter(Boolean);
  if (segments.length === 0) return undefined;
  let parent: Space | undefined;
  for (const segment of segments) {
    const normalized = segment.trim().toLowerCase();
    const parentId = parent?.id ?? null;
    const match = allSpaces.find(
      (space) =>
        space.archivedAt === null &&
        space.parentId === parentId &&
        (space.slug.toLowerCase() === normalized ||
          space.name.trim().toLowerCase() === normalized),
    );
    if (!match) return undefined;
    parent = match;
  }
  return parent;
}

function resolveImportedObjectSpace(
  input: StandaloneObjectCommitInput,
  object: ExportedObjectEntry,
): SpaceId {
  if (object.spaceId) {
    const mappedId = input.spaceIdBySourceId.get(object.spaceId);
    const byMappedId = mappedId
      ? input.allSpaces.find((space) => space.id === mappedId && space.archivedAt === null)
      : undefined;
    if (byMappedId) return byMappedId.id;
  }
  if (object.spaceId) {
    const byId = input.allSpaces.find(
      (space) => space.id === object.spaceId && space.archivedAt === null,
    );
    if (byId) return byId.id;
  }
  const byPath = findImportedSpaceByPath(input.allSpaces, object.spacePath);
  return byPath?.id ?? input.rootSpace.id;
}

function deterministicObjectId(batchId: string, sourceId: string, suffix = 0): string {
  const digest = createHash("sha256")
    .update(`${batchId}\u0000${sourceId}\u0000${suffix}`)
    .digest("hex")
    .slice(0, 28);
  return asObjectId(`obj_${digest}`);
}

/** Import creates the `objects` root through the shared pipeline; no document row is ever inserted. */
function importedObjectCommand(deps: StandaloneObjectCommitDeps, allSpaces: readonly Space[]) {
  return defineCommand<CreateImportedObjectInput, undefined, ObjectRecord>({
    kind: "import.object.create",
    mutatesSync: true,
    auditAction: "create_object",
    auditTarget: ({ input }) => ({ resource: `object:${input.input.id}` }),
    commit: async ({ principal, input }) => {
      const value = input.input;
      const type = await deps.kernel.object.getObjectType(principal.workspaceId, value.typeId);
      if (!type || type.deletedAt !== null || type.builtIn) {
        throw new InkadeError("VALIDATION_ERROR", `Object type "${value.typeId}" is not writable`);
      }
      if (!type.allowAgentWrite && principal.actorType === ACTOR_TYPES.byKey.Agent) {
        throw new InkadeError("FORBIDDEN", `Agent writes to "${value.typeId}" are not opted in`);
      }
      const authorTier =
        principal.actorType === ACTOR_TYPES.byKey.Agent
          ? "agent_authored"
          : resolveTaskAuthorTrustTier(principal);
      const effectiveTrustTier = pickMinimumTrustTier(authorTier, value.trustTier);
      const decision = evaluateScopeAccess(
        principal.scope,
        "write",
        {
          entityType: value.typeId,
          spaceId: value.spaceId,
          trustTier: effectiveTrustTier,
        },
        allSpaces,
      );
      if (!decision.allowed) {
        throw new InkadeError("FORBIDDEN", `Import of "${value.id}" is outside the caller's scope`);
      }
      assertTrustTierAllowedForWrite(principal.scope, value.typeId, effectiveTrustTier);
      const parsedObject = createObjectInputSchema.safeParse({
        typeId: value.typeId,
        spaceId: value.spaceId,
        title: value.title,
        summary: value.summary,
        icon: value.icon,
        coverBlobId: value.coverBlobId,
        trustTier: effectiveTrustTier,
        visibility: value.visibility,
        data: value.data,
      });
      if (!parsedObject.success) {
        throw new InkadeError("VALIDATION_ERROR", `Invalid imported object "${value.id}"`, {
          issues: parsedObject.error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.message,
          })),
        });
      }
      const schemas = await deps.kernel.object.listPropertySchemas(
        principal.workspaceId,
        value.typeId,
      );
      const spaceById = new Map(allSpaces.map((space) => [space.id, space]));
      const spaceChain: Array<typeof schemas[number]["fields"]> = [];
      const visited = new Set<string>();
      let cursor = spaceById.get(value.spaceId);
      while (cursor && !visited.has(cursor.id)) {
        visited.add(cursor.id);
        spaceChain.unshift(
          schemas.find(
            (s) =>
              s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space &&
              s.scopeId === cursor!.id,
          )?.fields ?? [],
        );
        cursor = cursor.parentId ? spaceById.get(cursor.parentId) : undefined;
      }
      const effectiveFields = resolveEffectivePropertySchema({
        workspace: schemas.find(
          (s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
        )?.fields,
        spaceChain,
      });
      if (effectiveFields.length > 0) {
        if (principal.actorType === ACTOR_TYPES.byKey.Agent) {
          for (const field of effectiveFields) {
            if (field.requiredByAgent && value.data[field.key] === undefined) {
              throw new InkadeError(
                "VALIDATION_ERROR",
                `Field "${field.key}" is required for agents on object "${value.id}"`,
              );
            }
          }
        }
        const validation = validatePropertiesAgainstSchema(value.data, effectiveFields);
        if (!validation.valid) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            validation.errors.map((err) => err.message).join("; ") ||
              `Invalid imported object data for "${value.id}"`,
            { errors: validation.errors },
          );
        }
      }
      return deps.kernel.object.createObject(principal.workspaceId, {
        id: value.id,
        typeId: value.typeId,
        spaceId: value.spaceId,
        title: value.title,
        summary: value.summary,
        icon: value.icon,
        coverBlobId: value.coverBlobId,
        trustTier: effectiveTrustTier,
        visibility: value.visibility,
        data: value.data,
      });
    },
  });
}

function assertObjectTypeCreationAuthorized(
  principal: Principal,
  allSpaces: readonly Space[],
): void {
  assertPrincipalGovernanceAllowed(principal, "import_object_type");
  assertScope(
    principal.scope,
    "admin",
    { entityType: CORE_ENTITY_TYPES.byKey.ObjectType, spaceId: null },
    allSpaces,
  );
}

function assertObjectTypeSchemaAuthorized(
  principal: Principal,
  allSpaces: readonly Space[],
): void {
  assertPrincipalGovernanceAllowed(principal, "import_object_type_schema");
  assertAdminPrincipal(principal, allSpaces);
}

/**
 * Read-only authorization pass for every manifest object type before the import commits any
 * spaces, blobs, or documents. New types and workspace-scoped property schema replacements are
 * governance mutations; reusing an existing type without fields stays writable by scoped tokens.
 */
export async function assertStandaloneObjectTypesAuthorized(input: {
  readonly deps: Pick<StandaloneObjectCommitDeps, "kernel">;
  readonly principal: Principal;
  readonly allSpaces: readonly Space[];
  readonly validated: ValidatedStandaloneArchive;
}): Promise<void> {
  const { deps, principal, allSpaces, validated } = input;
  for (const type of validated.manifest.objectTypes) {
    if (!isCustomEntityType(type.typeId)) {
      throw new InkadeError("VALIDATION_ERROR", `Unsupported exported type "${type.typeId}"`);
    }
    const existing = await deps.kernel.object.getObjectType(principal.workspaceId, type.typeId);
    if (existing) {
      if (existing.deletedAt !== null) {
        throw new InkadeError("CONFLICT", `Object type "${type.typeId}" is soft-deleted`);
      }
    } else {
      assertObjectTypeCreationAuthorized(principal, allSpaces);
    }
    if (type.fields.length > 0) {
      assertObjectTypeSchemaAuthorized(principal, allSpaces);
    }
  }
}

async function registerObjectTypes(
  input: StandaloneObjectCommitInput,
  created: string[],
  reused: string[],
): Promise<void> {
  const { deps, principal, execCtx, validated, allSpaces } = input;
  for (const type of validated.manifest.objectTypes) {
    if (!isCustomEntityType(type.typeId)) {
      throw new InkadeError("VALIDATION_ERROR", `Unsupported exported type "${type.typeId}"`);
    }
    const existing = await deps.kernel.object.getObjectType(principal.workspaceId, type.typeId);
    if (existing) {
      if (existing.deletedAt !== null) {
        throw new InkadeError("CONFLICT", `Object type "${type.typeId}" is soft-deleted`);
      }
      reused.push(type.typeId);
    } else {
      assertObjectTypeCreationAuthorized(principal, allSpaces);
      await deps.commandPipeline.run(
        createObjectCommands(deps.objectTypes, deps.objects).createObjectType,
        principal,
        {
          input: {
            typeId: type.typeId,
            name: type.name,
            pluralName: type.pluralName,
            icon: type.icon,
            description: type.description,
            capabilities: type.capabilities,
            defaultLayout: type.defaultLayout,
            allowAgentWrite: type.allowAgentWrite,
          },
        },
        execCtx,
      );
      created.push(type.typeId);
      input.rollback?.createdObjectTypeIds.push(type.typeId);
    }
    if (type.fields.length > 0) {
      assertObjectTypeSchemaAuthorized(principal, allSpaces);
      const priorSchema = await deps.kernel.object.getPropertySchema(principal.workspaceId, {
        entityType: type.typeId,
        scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
        scopeId: null,
      });
      input.rollback?.updatedSchemas.push({
        entityType: type.typeId,
        scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
        scopeId: null,
        priorFields: priorSchema ? [...priorSchema.fields] : [],
      });
      await deps.kernel.object.upsertPropertySchema(principal.workspaceId, {
        id: createId(ID_PREFIXES.entityPropertySchema),
        entityType: type.typeId,
        scopeType: PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace,
        fields: type.fields,
      });
    }
  }
}

async function uploadDeclaredFiles(
  input: StandaloneObjectCommitInput,
): Promise<{
  readonly byArchivePath: Map<string, AttachmentId>;
  readonly bySourceBlobId: Map<string, AttachmentId>;
}> {
  const { deps, principal, validated, writtenStorageKeys } = input;
  const byArchivePath = new Map<string, AttachmentId>();
  const bySourceBlobId = new Map<string, AttachmentId>();
  for (const object of validated.manifest.objects) {
    for (const file of object.files) {
      const existingId = byArchivePath.get(file.archivePath);
      const bytes = validated.bytesByArchivePath.get(file.archivePath);
      if (!bytes) {
        throw new InkadeError("VALIDATION_ERROR", `Missing bytes for "${file.archivePath}"`);
      }
      if (!existingId) {
        const uploaded = await deps.attachmentService.uploadAttachment(principal, {
          filename: file.filename,
          mimeType: file.mimeType,
          bytes,
          sha256: file.sha256,
        });
        writtenStorageKeys.push(uploaded.attachment.storageKey);
        byArchivePath.set(file.archivePath, uploaded.attachment.id);
      }
      const uploadedId = byArchivePath.get(file.archivePath);
      if (!uploadedId) {
        throw new InkadeError("INTERNAL_ERROR", `Upload did not yield an id for "${file.archivePath}"`);
      }
      bySourceBlobId.set(file.blobId, uploadedId);
    }
  }
  return { byArchivePath, bySourceBlobId };
}

async function buildObjectIdMap(input: StandaloneObjectCommitInput): Promise<Map<string, string>> {
  const { validated, deps, batchId } = input;
  const idMap = new Map<string, string>();
  for (const object of validated.manifest.objects) {
    let candidate: string = object.objectId;
    const collision = await deps.kernel.object.objectIdExists(candidate);
    if (collision) {
      let suffix = 0;
      candidate = deterministicObjectId(batchId, object.objectId, suffix);
      while (await deps.kernel.object.objectIdExists(candidate)) {
        suffix += 1;
        candidate = deterministicObjectId(batchId, object.objectId, suffix);
      }
    }
    idMap.set(object.objectId, candidate);
  }
  return idMap;
}

async function createObjects(
  input: StandaloneObjectCommitInput,
  idMap: ReadonlyMap<string, string>,
  uploaded: { readonly bySourceBlobId: ReadonlyMap<string, AttachmentId> },
): Promise<void> {
  const { deps, principal, execCtx, validated, allSpaces } = input;
  const command = importedObjectCommand(deps, allSpaces);
  const bound = new Set<string>();
  for (const object of validated.manifest.objects) {
    const objectId = idMap.get(object.objectId);
    if (!objectId) throw new InkadeError("INTERNAL_ERROR", `Missing id map for "${object.objectId}"`);
    const targetSpaceId = resolveImportedObjectSpace(input, object);
    const coverBlobId =
      object.coverBlobId === null ? null : (uploaded.bySourceBlobId.get(object.coverBlobId) ?? null);
    await deps.commandPipeline.run(
      command,
      principal,
      {
        input: {
          id: objectId,
          typeId: object.typeId,
          spaceId: targetSpaceId,
          title: object.title,
          summary: object.summary,
          icon: object.icon,
          coverBlobId,
          trustTier: object.trustTier,
          visibility: object.visibility,
          data: object.data,
        },
      },
      execCtx,
    );
    input.rollback?.createdObjectIds.push(objectId);
    if (object.createdAt && object.updatedAt) {
      await deps.kernel.object.restoreImportedObjectTimestamps(
        principal.workspaceId,
        objectId,
        object.typeId,
        object.createdAt,
        object.updatedAt,
      );
    }
    await deps.kernel.object.replaceTagsForEntity(
      principal.workspaceId,
      targetSpaceId,
      { entityType: object.typeId, entityId: objectId },
      object.tags,
    );
    for (const file of object.files) {
      const blobId = uploaded.bySourceBlobId.get(file.blobId);
      if (!blobId) throw new InkadeError("INTERNAL_ERROR", `Missing uploaded blob "${file.blobId}"`);
      const key = `${objectId}\u0000${blobId}\u0000${file.role}\u0000${file.source}\u0000${file.sourceRefId}`;
      if (bound.has(key)) continue;
      bound.add(key);
      await deps.kernel.blob.bindObjectBlob(principal.workspaceId, {
        spaceId: targetSpaceId,
        objectType: object.typeId,
        objectId,
        blobId,
        role: file.role,
        source: file.source,
        sourceRefId: file.sourceRefId,
      });
    }
  }
}

async function resolveLinkEndpoint(
  input: StandaloneObjectCommitInput,
  typeId: WorkspaceStandaloneObjectManifest["objectLinks"][number]["srcType"],
  rawId: string,
  idMap: ReadonlyMap<string, string>,
): Promise<{ readonly typeId: typeof typeId; readonly id: string; readonly spaceId: SpaceId } | null> {
  const { deps, principal, allSpaces } = input;
  const mappedId = idMap.get(rawId) ?? rawId;
  const pushdown = buildEntityScopePushdown(principal, allSpaces, typeId);
  if (pushdown.isEmpty) return null;
  const record = await deps.kernel.object.getObjectById(principal.workspaceId, mappedId, {
    scope: pushdown.filter,
  });
  if (!record || record.typeId !== typeId) return null;
  const tags = await deps.kernel.object.listTagsForEntity(
    principal.workspaceId,
    record.typeId,
    record.id,
  );
  const decision = evaluateScopeAccess(
    principal.scope,
    "read",
    { entityType: record.typeId, spaceId: record.spaceId, tags, trustTier: record.trustTier },
    allSpaces,
  );
  if (!decision.allowed || record.spaceId === null) return null;
  return { typeId, id: record.id, spaceId: record.spaceId };
}

async function restoreLinks(
  input: StandaloneObjectCommitInput,
  idMap: ReadonlyMap<string, string>,
  deniedLinks: Array<{ readonly srcId: string; readonly dstId: string; readonly reason: string }>,
): Promise<number> {
  const { deps, principal, validated } = input;
  let restored = 0;
  for (const link of validated.manifest.objectLinks) {
    const relation = entityLinkRelationKindSchema.safeParse(link.relationKind);
    const src = await resolveLinkEndpoint(input, link.srcType, link.srcId, idMap);
    const dst = await resolveLinkEndpoint(input, link.dstType, link.dstId, idMap);
    if (!relation.success || !src || !dst) {
      deniedLinks.push({
        srcId: link.srcId,
        dstId: link.dstId,
        reason: !relation.success
          ? "unknown relation kind"
          : "endpoint is missing or outside the caller's scope",
      });
      continue;
    }
    const createdLink = await deps.kernel.object.createLink(principal.workspaceId, {
      srcType: src.typeId,
      srcId: src.id,
      srcSpaceId: src.spaceId,
      dstType: dst.typeId,
      dstId: dst.id,
      dstSpaceId: dst.spaceId,
      relationKind: relation.data,
      ...(link.label ? { anchor: { anchorText: link.label } } : {}),
    });
    input.rollback?.createdLinkIds.push(createdLink.id);
    restored += 1;
  }
  return restored;
}

/** Restores the documentPath-independent object section after the document passes committed. */
export async function commitStandaloneObjects(
  input: StandaloneObjectCommitInput,
): Promise<StandaloneObjectImportReport> {
  const { manifest } = input.validated;
  const objectTypesCreated: string[] = [];
  const objectTypesReused: string[] = [];
  const deniedLinks: Array<{ readonly srcId: string; readonly dstId: string; readonly reason: string }> = [];
  await registerObjectTypes(input, objectTypesCreated, objectTypesReused);
  const uploaded = await uploadDeclaredFiles(input);
  const idMap = await buildObjectIdMap(input);
  await createObjects(input, idMap, uploaded);
  const restoredLinks = await restoreLinks(input, idMap, deniedLinks);
  return {
    objectTypesCreated,
    objectTypesReused,
    createdObjectIds: manifest.objects.map((object) => idMap.get(object.objectId) ?? object.objectId),
    objectIdMap: Object.fromEntries(idMap),
    blobIds: [...uploaded.byArchivePath.values()],
    restoredTags: manifest.objects.reduce((sum, object) => sum + object.tags.length, 0),
    restoredLinks,
    deniedLinks,
  };
}
