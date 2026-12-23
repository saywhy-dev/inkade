import type { ContentTrustTier, DocumentVisibility, WorkspaceId } from "@inkade/core";
import {
  ACTOR_TYPES,
  asAttachmentId,
  asObjectId,
  asSpaceId,
  asWorkspaceId,
  compileObjectQueryToSql,
  CONTENT_TRUST_TIERS,
  contentTrustTierSchema,
  createObjectInputSchema,
  decodeObjectQueryCursor,
  DOCUMENT_VISIBILITIES,
  documentVisibilitySchema,
  encodeObjectQueryCursor,
  InkadeError,
  isCustomEntityType,
  jsonRecordSchema,
  matchFieldOption,
  OBJECT_QUERY_SORT_FIELDS,
  openEntityTypeSchema,
  parseJsonWithSchema,
  PROPERTY_FIELD_TYPES,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  queryObjectsInputSchema,
  resolveEffectivePropertySchema,
  sanitizeObjectDataJson,
  updateObjectInputSchema,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
  type ObjectRecord,
  type OpenEntityType,
  type ParsedCreateObjectInput,
  type ParsedQueryObjectsInput,
  type ParsedUpdateObjectInput,
  type PropertyFieldDefinition,
  type ScopeAction,
  type Space,
  QUERY_FILTER_OPERATORS,
  SORT_DIRECTIONS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { entityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  assertTrustTierAllowedForWrite,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  assertAuthorizedCoverBlob,
  prepareInlineBlobRefs,
  prepareRestoreBlobRefs,
  reconcileInlineBlobRefsInTx,
  type PreparedInlineBlobRefs,
} from "../inline-blob-refs.ts";
import { pickMinimumTrustTier, resolveTaskAuthorTrustTier } from "../task/types.ts";

interface RawSqliteObjectRow {
  readonly id: string;
  readonly type_id: string;
  readonly workspace_id: string;
  readonly space_id: string | null;
  readonly parent_id: string | null;
  readonly title: string;
  readonly summary: string;
  readonly icon: string | null;
  readonly cover_blob_id: string | null;
  readonly trust_tier: string;
  readonly visibility: string;
  readonly data_json: string;
  readonly owner_attested_at: string | null;
  readonly owner_attested_by: string | null;
  readonly owner_attested_hash: string | null;
  readonly version: number;
  readonly sync_seq: number;
  readonly trashed_at: string | null;
  readonly deleted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function normalizeObjectListCursor(rawCursor: string): string {
  try {
    const unified = decodeObjectQueryCursor(rawCursor);
    if (unified.sort[0]?.field === OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt) {
      return rawCursor;
    }
  } catch {
    // intentional-fallback: fall back to legacy { updatedAt, id } object cursor payload
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(rawCursor, "base64url").toString("utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "updatedAt" in parsed &&
      "id" in parsed &&
      typeof parsed.updatedAt === "string" &&
      typeof parsed.id === "string"
    ) {
      return encodeObjectQueryCursor({
        v: 1,
        sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }],
        values: [parsed.updatedAt],
        id: parsed.id,
      });
    }
  } catch {
    // intentional-fallback: fall through to explicit validation error
  }
  throw new InkadeError("VALIDATION_ERROR", "Invalid object pagination cursor");
}

function mapRawSqliteObjectRow(raw: RawSqliteObjectRow): ObjectRecord {
  const typeId = openEntityTypeSchema.parse(raw.type_id);
  const trustTier: ContentTrustTier = contentTrustTierSchema.parse(raw.trust_tier);
  const visibility: DocumentVisibility = documentVisibilitySchema.parse(raw.visibility);
  return {
    id: asObjectId(raw.id),
    typeId,
    workspaceId: asWorkspaceId(raw.workspace_id),
    spaceId: raw.space_id ? asSpaceId(raw.space_id) : null,
    parentId: raw.parent_id ? asObjectId(raw.parent_id) : null,
    title: raw.title,
    summary: raw.summary,
    icon: raw.icon,
    coverBlobId: raw.cover_blob_id ? asAttachmentId(raw.cover_blob_id) : null,
    trustTier,
    visibility,
    data: parseJsonWithSchema(raw.data_json, jsonRecordSchema, {}),
    ownerAttestedAt: raw.owner_attested_at,
    ownerAttestedBy: raw.owner_attested_by,
    ownerAttestedHash: raw.owner_attested_hash,
    version: raw.version,
    syncSeq: raw.sync_seq,
    trashedAt: raw.trashed_at,
    deletedAt: raw.deleted_at,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

export interface ObjectServiceDeps {
  readonly kernel: InkadeDbKernel;
}

interface AuthorizedObjectContext {
  readonly object: ObjectRecord;
  readonly tags: readonly string[];
  readonly allSpaces: readonly Space[];
  readonly action: ScopeAction;
}

interface PreparedCreateObject {
  readonly input: ParsedCreateObjectInput;
  readonly data: Record<string, unknown>;
  readonly trustTier: ContentTrustTier;
  readonly preparedRefs: PreparedInlineBlobRefs;
}

interface PreparedUpdateObject {
  readonly objectId: string;
  readonly existing: ObjectRecord;
  readonly input: ParsedUpdateObjectInput;
  readonly data: Record<string, unknown> | undefined;
  readonly trustTier: ContentTrustTier;
  readonly preparedRefs: PreparedInlineBlobRefs;
}

interface PreparedTrashObject {
  readonly objectId: string;
}

interface PreparedRestoreObject {
  readonly objectId: string;
  readonly typeId: OpenEntityType;
  readonly preparedRefs: PreparedInlineBlobRefs;
}

interface PreparedHardDeleteObject {
  readonly existing: ObjectRecord;
}

function resolveObjectAuthorTrustTier(principal: Principal): ContentTrustTier {
  if (principal.actorType === ACTOR_TYPES.byKey.Agent) return CONTENT_TRUST_TIERS.byKey.AgentAuthored;
  return resolveTaskAuthorTrustTier(principal);
}

function buildAncestorSpaceChain(allSpaces: readonly Space[], spaceId: Space["id"]): Space[] {
  const byId = new Map(allSpaces.map((space) => [space.id, space]));
  const chain: Space[] = [];
  const visited = new Set<Space["id"]>();
  let currentId: Space["id"] | null = spaceId;
  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId);
    const space = byId.get(currentId);
    if (!space) break;
    chain.push(space);
    currentId = space.parentId;
  }
  return chain.reverse();
}

function dataTexts(data: Record<string, unknown>, summary: string): readonly string[] {
  return [summary, JSON.stringify(data)];
}

function matchesSchemaOption(field: PropertyFieldDefinition, value: string): boolean {
  return field.options.length === 0 || matchFieldOption(field, value.trim()) !== undefined;
}

export function validateFieldValue(field: PropertyFieldDefinition, value: unknown): boolean {
  switch (field.type) {
    case PROPERTY_FIELD_TYPES.byKey.Text:
    case PROPERTY_FIELD_TYPES.byKey.Date:
    case PROPERTY_FIELD_TYPES.byKey.Url:
    case PROPERTY_FIELD_TYPES.byKey.RelationDoc:
      return typeof value === "string";
    case PROPERTY_FIELD_TYPES.byKey.Select:
      return typeof value === "string" && matchesSchemaOption(field, value);
    case PROPERTY_FIELD_TYPES.byKey.Number:
      return typeof value === "number" && Number.isFinite(value);
    case PROPERTY_FIELD_TYPES.byKey.Checkbox:
      return typeof value === "boolean";
    case PROPERTY_FIELD_TYPES.byKey.MultiSelect:
      return (
        Array.isArray(value) &&
        value.every(
          (item) => typeof item === "string" && matchesSchemaOption(field, item),
        )
      );
    default:
      return false;
  }
}

/** D0: generic object writes exclusively own `custom:*` rows, never built-in specialized tables. */
export class ObjectService {
  constructor(private readonly deps: ObjectServiceDeps) {}

  private async resolveType(workspaceId: WorkspaceId, typeId: OpenEntityType): Promise<{
    readonly builtIn: boolean;
    readonly allowAgentWrite: boolean;
    readonly capabilities: readonly string[];
  }> {
    const type = await this.deps.kernel.object.getObjectType(workspaceId, typeId);
    if (!type || type.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Object type "${typeId}" not found`);
    }
    return {
      builtIn: type.builtIn,
      allowAgentWrite: type.allowAgentWrite,
      capabilities: type.capabilities,
    };
  }

  private async assertWritableType(principal: Principal, typeId: OpenEntityType): Promise<void> {
    if (!isCustomEntityType(typeId)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Generic object writes are not allowed for built-in type "${typeId}"; use its dedicated service`,
      );
    }
    const type = await this.resolveType(principal.workspaceId, typeId);
    if (type.builtIn) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Generic object writes are not allowed for built-in type "${typeId}"`,
      );
    }
    if (!type.allowAgentWrite && principal.actorType === ACTOR_TYPES.byKey.Agent) {
      throw new InkadeError(
        "FORBIDDEN",
        `External agents cannot write unmanaged object type "${typeId}" without opt-in`,
      );
    }
  }

  private async validateData(
    principal: Principal,
    typeId: OpenEntityType,
    data: Record<string, unknown>,
    spaceId: Space["id"] | null,
    allSpaces: readonly Space[],
  ): Promise<void> {
    const schemas = await this.deps.kernel.object.listPropertySchemas(principal.workspaceId, typeId);
    const spaceChain = spaceId
      ? buildAncestorSpaceChain(allSpaces, spaceId).map(
          (space) =>
            schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === space.id)?.fields ?? [],
        )
      : [];
    const fields: readonly PropertyFieldDefinition[] = resolveEffectivePropertySchema({
      workspace: schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace)?.fields,
      spaceChain,
    });
    for (const field of fields) {
      const value = data[field.key];
      if (value === undefined) {
        if (field.requiredByAgent && principal.actorType === ACTOR_TYPES.byKey.Agent) {
          throw new InkadeError("VALIDATION_ERROR", `Field "${field.key}" is required for agents`);
        }
        continue;
      }
      if (!validateFieldValue(field, value)) {
        throw new InkadeError("VALIDATION_ERROR", `Field "${field.key}" has an invalid value`);
      }
    }
  }

  private async authorizeObject(
    principal: Principal,
    objectId: string,
    action: ScopeAction,
  ): Promise<AuthorizedObjectContext> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const object = await this.deps.kernel.object.getObjectById(principal.workspaceId, objectId, {
      scope: { includeTrashed: true },
    });
    if (!object || object.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Object "${objectId}" not found`);
    }
    const tags = await this.deps.kernel.object.listTagsForEntity(
      principal.workspaceId,
      object.typeId,
      object.id,
    );
    const target = {
      entityType: object.typeId,
      spaceId: object.spaceId,
      tags,
      trustTier: object.trustTier,
    };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Object "${objectId}" not found`);
    }
    assertScope(principal.scope, action, target, allSpaces);
    return { object, tags, allSpaces, action };
  }

  private assertVersion(object: ObjectRecord, expectedVersion?: number): void {
    if (expectedVersion !== undefined && object.version !== expectedVersion) {
      throw new InkadeError(
        "VERSION_CONFLICT",
        `Object "${object.id}" version mismatch: expected ${expectedVersion}, got ${object.version}`,
      );
    }
  }

  private publish(
    principal: Principal,
    object: ObjectRecord,
    action: "created" | "updated" | "deleted" | "trashed" | "restored",
    execCtx?: ExecutionContext,
  ): void {
    if (!isCustomEntityType(object.typeId)) return;
    execCtx?.postCommit?.enqueueEntityEvent(
      entityChanged(
        { workspaceId: principal.workspaceId, actorType: principal.actorType },
        { entityType: object.typeId, id: object.id, spaceId: object.spaceId },
        { entity: object.typeId, action, entityId: object.id },
      ),
    );
  }

  /**
   * Lists authorized objects matching `ObjectsListQuery` (omitted/`undefined` means unfiltered).
   * Accepts `unknown` at runtime and validates fail-closed via strict `queryObjectsInputSchema`,
   * rejecting unknown keys and literal `null` filter values.
   */
  async listObjects(
    principal: Principal,
    rawQuery: unknown,
  ): Promise<{ readonly objects: readonly ObjectRecord[]; readonly nextCursor: string | null }> {
    const query: ParsedQueryObjectsInput = queryObjectsInputSchema.parse(rawQuery);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const pushdown = buildEntityScopePushdown(
      principal,
      allSpaces,
      query.typeId ?? "custom:*",
      {
        ...(query.spaceId !== undefined ? { spaceId: query.spaceId } : {}),
        includeTrashed: query.includeTrashed,
      },
    );
    if (pushdown.isEmpty) return { objects: [], nextCursor: null };
    if (
      query.spaceId !== undefined &&
      pushdown.filter.spaceIds !== undefined &&
      !pushdown.filter.spaceIds.includes(query.spaceId)
    ) {
      return { objects: [], nextCursor: null };
    }
    if (
      query.trustTier !== undefined &&
      pushdown.filter.allowedTrustTiers !== undefined &&
      !pushdown.filter.allowedTrustTiers.includes(query.trustTier)
    ) {
      return { objects: [], nextCursor: null };
    }
    const scopeFilter: ObjectQueryScopeFilter = {
      workspaceId: principal.workspaceId,
      ...(pushdown.filter.spaceIds !== undefined ? { spaceIds: pushdown.filter.spaceIds } : {}),
      ...(pushdown.filter.allowedEntityTypes !== undefined
        ? { allowedEntityTypes: pushdown.filter.allowedEntityTypes }
        : {}),
      ...(pushdown.filter.tagAllowlist !== undefined
        ? { tagAllowlist: pushdown.filter.tagAllowlist }
        : {}),
      ...(query.trustTier !== undefined
        ? { allowedTrustTiers: [query.trustTier] }
        : pushdown.filter.allowedTrustTiers !== undefined
          ? { allowedTrustTiers: pushdown.filter.allowedTrustTiers }
          : {}),
      allowedVisibilities:
        query.visibility !== undefined ? [query.visibility] : ["user"],
    };

    const trimmedQ = query.q?.trim();
    const ast: ObjectQueryAST = {
      entityTypes: [query.typeId ?? "custom:*"],
      ...(query.spaceId !== undefined ? { spaceIds: [query.spaceId] } : {}),
      ...(query.parentId !== undefined ? { parentId: query.parentId } : {}),
      ...(query.tags !== undefined ? { tags: query.tags, tagMode: "all" } : {}),
      includeTrashed: query.includeTrashed,
      includeSystem: query.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden,
      ...(trimmedQ
        ? {
            filters: [
              {
                or: [
                  { field: "title", op: QUERY_FILTER_OPERATORS.byKey.Contains, value: trimmedQ },
                  { field: "summary", op: QUERY_FILTER_OPERATORS.byKey.Contains, value: trimmedQ },
                ],
              },
            ],
          }
        : {}),
      sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }],
      limit: query.limit,
      ...(query.cursor !== undefined
        ? { cursor: normalizeObjectListCursor(query.cursor) }
        : {}),
    };

    const compiled = compileObjectQueryToSql(ast, scopeFilter, "server", {
      overfetchOne: true,
    });
    if (compiled.isEmpty) return { objects: [], nextCursor: null };

    const rawRows = this.deps.kernel.sqlite
      .query<RawSqliteObjectRow, (string | number)[]>(compiled.sql)
      .all(...compiled.params);
    const hasMore = rawRows.length > query.limit;
    if (hasMore) rawRows.pop();

    const objects = rawRows.map(mapRawSqliteObjectRow);
    const last = objects[objects.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeObjectQueryCursor({
            v: 1,
            sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }],
            values: [last.updatedAt],
            id: last.id,
          })
        : null;
    return { objects, nextCursor };
  }

  async getObject(principal: Principal, objectId: string): Promise<ObjectRecord> {
    const context = await this.authorizeObject(principal, objectId, "read");
    return context.object;
  }

  async prepareCreateObject(
    principal: Principal,
    rawInput: unknown,
  ): Promise<PreparedCreateObject> {
    const input: ParsedCreateObjectInput = createObjectInputSchema.parse(rawInput);
    await this.assertWritableType(principal, input.typeId);
    const data = sanitizeObjectDataJson(input.data ?? {});
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (input.spaceId && !allSpaces.some((space) => space.id === input.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
    }
    await this.validateData(principal, input.typeId, data, input.spaceId ?? null, allSpaces);
    await assertAuthorizedCoverBlob(
      this.deps.kernel,
      principal,
      input.coverBlobId,
      allSpaces,
    );
    const authorTier = resolveObjectAuthorTrustTier(principal);
    const trustTier =
      input.trustTier !== undefined ? pickMinimumTrustTier(authorTier, input.trustTier) : authorTier;
    assertScope(
      principal.scope,
      "write",
      {
        entityType: input.typeId,
        spaceId: input.spaceId ?? null,
        trustTier,
      },
      allSpaces,
    );
    assertTrustTierAllowedForWrite(principal.scope, input.typeId, trustTier);
    const preparedRefs: PreparedInlineBlobRefs = await prepareInlineBlobRefs(
      this.deps.kernel,
      principal,
      dataTexts(data, input.summary ?? ""),
      allSpaces,
    );
    return { input, data, trustTier, preparedRefs };
  }

  async commitCreateObject(
    principal: Principal,
    prepared: PreparedCreateObject,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const { input, data, trustTier, preparedRefs } = prepared;
    const created = await this.deps.kernel.tx.runInTx(async () => {
      const next = await this.deps.kernel.object.createObject(principal.workspaceId, {
        typeId: input.typeId,
        spaceId: input.spaceId,
        parentId: input.parentId,
        title: input.title,
        summary: input.summary,
        icon: input.icon,
        coverBlobId: input.coverBlobId,
        trustTier,
        visibility: input.visibility,
        data,
      });
      await reconcileInlineBlobRefsInTx(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        objectType: input.typeId,
        objectId: next.id,
        prepared: preparedRefs,
        spaceId: next.spaceId,
        callerActorKey: resolvePrincipalActorKey(principal),
      });
      return next;
    });
    this.publish(principal, created, "created", execCtx);
    return created;
  }

  async createObject(
    principal: Principal,
    rawInput: unknown,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const prepared = await this.prepareCreateObject(principal, rawInput);
    return this.commitCreateObject(principal, prepared, execCtx);
  }

  async prepareUpdateObject(
    principal: Principal,
    objectId: string,
    rawInput: unknown,
  ): Promise<PreparedUpdateObject> {
    const input: ParsedUpdateObjectInput = updateObjectInputSchema.parse(rawInput);
    const context = await this.authorizeObject(principal, objectId, "write");
    await this.assertWritableType(principal, context.object.typeId);
    const allSpaces = context.allSpaces;
    const nextSpaceId = input.spaceId !== undefined ? input.spaceId : context.object.spaceId;
    if (nextSpaceId !== null && !allSpaces.some((space) => space.id === nextSpaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${nextSpaceId}" not found`);
    }
    const authorTier = resolveObjectAuthorTrustTier(principal);
    const baseTier = pickMinimumTrustTier(context.object.trustTier, authorTier);
    const trustTier =
      input.trustTier !== undefined ? pickMinimumTrustTier(baseTier, input.trustTier) : baseTier;
    assertScope(
      principal.scope,
      "write",
      {
        entityType: context.object.typeId,
        spaceId: nextSpaceId,
        tags: context.tags,
        trustTier,
      },
      allSpaces,
    );
    assertTrustTierAllowedForWrite(principal.scope, context.object.typeId, trustTier);
    this.assertVersion(context.object, input.expectedVersion);
    const data =
      input.data === undefined ? undefined : sanitizeObjectDataJson(input.data);
    if (data !== undefined || nextSpaceId !== context.object.spaceId) {
      await this.validateData(
        principal,
        context.object.typeId,
        data ?? context.object.data,
        nextSpaceId,
        allSpaces,
      );
    }
    await assertAuthorizedCoverBlob(
      this.deps.kernel,
      principal,
      input.coverBlobId,
      allSpaces,
    );
    const preparedRefs = await prepareInlineBlobRefs(
      this.deps.kernel,
      principal,
      dataTexts(data ?? context.object.data, input.summary ?? context.object.summary),
      allSpaces,
      [],
      dataTexts(context.object.data, context.object.summary),
    );
    return {
      objectId,
      existing: context.object,
      input,
      data,
      trustTier,
      preparedRefs,
    };
  }

  async commitUpdateObject(
    principal: Principal,
    prepared: PreparedUpdateObject,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const { objectId, existing, input, data, trustTier, preparedRefs } = prepared;
    const updated = await this.deps.kernel.tx.runInTx(async () => {
      const next = await this.deps.kernel.object.updateObject(
        principal.workspaceId,
        objectId,
        {
          spaceId: input.spaceId,
          parentId: input.parentId,
          title: input.title,
          summary: input.summary,
          icon: input.icon,
          coverBlobId: input.coverBlobId,
          trustTier,
          visibility: input.visibility,
          data,
          expectedVersion: input.expectedVersion,
        },
      );
      await reconcileInlineBlobRefsInTx(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        objectType: existing.typeId,
        objectId,
        prepared: preparedRefs,
        spaceId: next.spaceId,
        callerActorKey: resolvePrincipalActorKey(principal),
      });
      return next;
    });
    this.publish(principal, updated, "updated", execCtx);
    return updated;
  }

  async updateObject(
    principal: Principal,
    objectId: string,
    rawInput: unknown,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const prepared = await this.prepareUpdateObject(principal, objectId, rawInput);
    return this.commitUpdateObject(principal, prepared, execCtx);
  }

  async prepareTrashObject(
    principal: Principal,
    objectId: string,
  ): Promise<PreparedTrashObject> {
    const context = await this.authorizeObject(principal, objectId, "soft_delete");
    await this.assertWritableType(principal, context.object.typeId);
    return { objectId };
  }

  async commitTrashObject(
    principal: Principal,
    prepared: PreparedTrashObject,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const trashed = await this.deps.kernel.object.trashObject(
      principal.workspaceId,
      prepared.objectId,
    );
    this.publish(principal, trashed, "trashed", execCtx);
    return trashed;
  }

  async trashObject(
    principal: Principal,
    objectId: string,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const prepared = await this.prepareTrashObject(principal, objectId);
    return this.commitTrashObject(principal, prepared, execCtx);
  }

  async prepareRestoreObject(
    principal: Principal,
    objectId: string,
  ): Promise<PreparedRestoreObject> {
    const context = await this.authorizeObject(principal, objectId, "write");
    await this.assertWritableType(principal, context.object.typeId);
    const restoreRefs = await prepareRestoreBlobRefs(
      this.deps.kernel,
      principal,
      objectId,
      dataTexts(context.object.data, context.object.summary),
      { deferTombstoneClear: true },
    );
    return {
      objectId,
      typeId: context.object.typeId,
      preparedRefs: restoreRefs.prepared,
    };
  }

  async commitRestoreObject(
    principal: Principal,
    prepared: PreparedRestoreObject,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const restored = await this.deps.kernel.tx.runInTx(async () => {
      const next = await this.deps.kernel.object.restoreObject(
        principal.workspaceId,
        prepared.objectId,
      );
      await reconcileInlineBlobRefsInTx(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        objectType: prepared.typeId,
        objectId: prepared.objectId,
        prepared: prepared.preparedRefs,
        spaceId: next.spaceId,
        callerActorKey: resolvePrincipalActorKey(principal),
      });
      return next;
    });
    this.publish(principal, restored, "restored", execCtx);
    return restored;
  }

  async restoreObject(
    principal: Principal,
    objectId: string,
    execCtx?: ExecutionContext,
  ): Promise<ObjectRecord> {
    const prepared = await this.prepareRestoreObject(principal, objectId);
    return this.commitRestoreObject(principal, prepared, execCtx);
  }

  async prepareHardDeleteObject(
    principal: Principal,
    objectId: string,
  ): Promise<PreparedHardDeleteObject> {
    const context = await this.authorizeObject(principal, objectId, "hard_delete");
    await this.assertWritableType(principal, context.object.typeId);
    return { existing: context.object };
  }

  async commitHardDeleteObject(
    principal: Principal,
    prepared: PreparedHardDeleteObject,
    execCtx?: ExecutionContext,
  ): Promise<boolean> {
    const deleted = await this.deps.kernel.object.hardDeleteObject(
      principal.workspaceId,
      prepared.existing.id,
    );
    if (deleted) this.publish(principal, prepared.existing, "deleted", execCtx);
    return deleted;
  }

  async hardDeleteObject(
    principal: Principal,
    objectId: string,
    execCtx?: ExecutionContext,
  ): Promise<boolean> {
    const prepared = await this.prepareHardDeleteObject(principal, objectId);
    return this.commitHardDeleteObject(principal, prepared, execCtx);
  }
}
