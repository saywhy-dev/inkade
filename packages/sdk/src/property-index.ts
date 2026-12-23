import {
  asSpaceId,
  asWorkspaceId,
  extractEntityPropertyIndexRows,
  isPlainRecord,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveEffectivePropertySchema,
} from "@inkade/core/pure";
import type {
  EntityPropertyIndexRow,
  EntityPropertySchema,
  OpenEntityType,
  PropertySchemaScopeType,
  ResolveEffectivePropertySchemaLayers,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";

/**
 * Structural subset of a replicated sync entity consumed by `derivePropertyIndex`.
 * Declared locally so `@inkade/sdk` stays free of `@inkade/sync-engine` imports while
 * remaining 100% structurally compatible with `StoredSyncEntity`.
 */
export interface PropertyIndexStoredEntity {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId | null;
  readonly updatedAt: string;
  readonly data: unknown;
}

export type DerivePropertyIndexEntityInput =
  | PropertyIndexStoredEntity
  | {
      readonly id: string;
      readonly entityType?: OpenEntityType | undefined;
      readonly workspaceId?: WorkspaceId | undefined;
      readonly spaceId?: SpaceId | null | undefined;
      readonly projectId?: string | null | undefined;
      readonly properties?: Readonly<Record<string, unknown>> | null | undefined;
      readonly updatedAt?: string | undefined;
    };

export type DerivePropertyIndexSchemasInput =
  | readonly EntityPropertySchema[]
  | ResolveEffectivePropertySchemaLayers;

export interface DerivePropertyIndexOptions {
  readonly entityType?: OpenEntityType | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: string | null | undefined;
  readonly templateId?: string | null | undefined;
  readonly spaceChainIds?: readonly SpaceId[] | undefined;
  readonly schemaVersion?: number | undefined;
}

const DEFAULT_WORKSPACE_ID = asWorkspaceId("ws_default");
const DEFAULT_SPACE_ID = asSpaceId("spc_default");

const SCOPE_PRECEDENCE: Readonly<Record<PropertySchemaScopeType, number>> = {
  workspace: 0,
  space: 1,
  project: 2,
  template: 3,
};

function isLayersObject(
  input: DerivePropertyIndexSchemasInput,
): input is ResolveEffectivePropertySchemaLayers {
  return !Array.isArray(input);
}

function readEntityPayload(entity: DerivePropertyIndexEntityInput): {
  readonly entityId: string;
  readonly entityType: OpenEntityType;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly projectId: string | null;
  readonly properties: Readonly<Record<string, unknown>> | null;
  readonly updatedAt: string;
} {
  const isStored = "data" in entity && "entityId" in entity && "entityType" in entity;
  if (isStored) {
    const rawRecord = isPlainRecord(entity.data) ? entity.data : null;
    const rawWsId = typeof rawRecord?.workspaceId === "string" ? rawRecord.workspaceId : undefined;
    const rawSpaceId =
      entity.spaceId ?? (typeof rawRecord?.spaceId === "string" ? rawRecord.spaceId : undefined);
    const rawProjectId = typeof rawRecord?.projectId === "string" ? rawRecord.projectId : null;
    const rawProps = isPlainRecord(rawRecord?.properties) ? rawRecord.properties : null;
    const rawUpdatedAt =
      entity.updatedAt || (typeof rawRecord?.updatedAt === "string" ? rawRecord.updatedAt : undefined);

    return {
      entityId: entity.entityId,
      entityType: entity.entityType,
      workspaceId: rawWsId ? asWorkspaceId(rawWsId) : DEFAULT_WORKSPACE_ID,
      spaceId: rawSpaceId ? asSpaceId(rawSpaceId) : DEFAULT_SPACE_ID,
      projectId: rawProjectId,
      properties: rawProps,
      updatedAt: rawUpdatedAt ?? new Date(0).toISOString(),
    };
  }

  const rawProps = isPlainRecord(entity.properties) ? entity.properties : null;
  return {
    entityId: entity.id,
    entityType: entity.entityType ?? "document",
    workspaceId: entity.workspaceId ? asWorkspaceId(entity.workspaceId) : DEFAULT_WORKSPACE_ID,
    spaceId: entity.spaceId ? asSpaceId(entity.spaceId) : DEFAULT_SPACE_ID,
    projectId: entity.projectId ?? null,
    properties: rawProps,
    updatedAt: entity.updatedAt ?? new Date(0).toISOString(),
  };
}

function doesSchemaMatchContext(
  schema: EntityPropertySchema,
  ctx: {
    readonly spaceId: SpaceId;
    readonly projectId: string | null;
    readonly templateId?: string | null | undefined;
    readonly spaceChainIds?: readonly SpaceId[] | undefined;
  },
): boolean {
  if (schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace) return true;
  if (schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space) {
    if (!schema.scopeId) return false;
    if (ctx.spaceChainIds && ctx.spaceChainIds.length > 0) {
      return ctx.spaceChainIds.includes(schema.scopeId as SpaceId);
    }
    return schema.scopeId === ctx.spaceId;
  }
  if (schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project) {
    return Boolean(ctx.projectId) && schema.scopeId === ctx.projectId;
  }
  if (schema.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template) {
    return Boolean(ctx.templateId) && schema.scopeId === ctx.templateId;
  }
  return false;
}

function resolveSchemaFieldsAndVersion(
  schemas: DerivePropertyIndexSchemasInput,
  ctx: {
    readonly entityType: OpenEntityType;
    readonly spaceId: SpaceId;
    readonly projectId: string | null;
    readonly templateId?: string | null | undefined;
    readonly spaceChainIds?: readonly SpaceId[] | undefined;
    readonly schemaVersion?: number | undefined;
  },
): {
  readonly fields: ReturnType<typeof resolveEffectivePropertySchema>;
  readonly schemaVersion: number;
} {
  if (isLayersObject(schemas)) {
    return {
      fields: resolveEffectivePropertySchema(schemas),
      schemaVersion: ctx.schemaVersion ?? 1,
    };
  }

  const matching = schemas
    .filter((schema) => schema.entityType === ctx.entityType && doesSchemaMatchContext(schema, ctx))
    .sort((a, b) => {
      const rankDiff = SCOPE_PRECEDENCE[a.scopeType] - SCOPE_PRECEDENCE[b.scopeType];
      if (rankDiff !== 0) return rankDiff;
      if (a.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && ctx.spaceChainIds) {
        const idxA = ctx.spaceChainIds.indexOf(a.scopeId as SpaceId);
        const idxB = ctx.spaceChainIds.indexOf(b.scopeId as SpaceId);
        if (idxA !== idxB) return idxA - idxB;
      }
      return a.schemaVersion - b.schemaVersion;
    });

  const mergedByKey = new Map<string, ReturnType<typeof resolveEffectivePropertySchema>[number]>();
  let maxVersion = 1;
  for (const schema of matching) {
    if (schema.schemaVersion > maxVersion) maxVersion = schema.schemaVersion;
    for (const field of schema.fields) {
      const key = field.key.trim();
      if (key) mergedByKey.set(key, field);
    }
  }

  return {
    fields: [...mergedByKey.values()],
    schemaVersion: ctx.schemaVersion ?? maxVersion,
  };
}

/**
 * Pure zero-IO client-side projection of `EntityPropertyIndexRow[]` for any `StoredSyncEntity`
 * or domain entity record, reusing `@inkade/core`'s canonical property schema inheritance and
 * fixed-point index row extractor.
 */
export function derivePropertyIndex(
  entity: DerivePropertyIndexEntityInput,
  schemas: DerivePropertyIndexSchemasInput,
  options: DerivePropertyIndexOptions = {},
): EntityPropertyIndexRow[] {
  const payload = readEntityPayload(entity);
  const entityType = options.entityType ?? payload.entityType;
  const workspaceId = options.workspaceId ?? payload.workspaceId;
  const spaceId = options.spaceId ?? payload.spaceId;
  const projectId = options.projectId !== undefined ? options.projectId : payload.projectId;

  const { fields, schemaVersion } = resolveSchemaFieldsAndVersion(schemas, {
    entityType,
    spaceId,
    projectId,
    templateId: options.templateId,
    spaceChainIds: options.spaceChainIds,
    schemaVersion: options.schemaVersion,
  });

  if (fields.length === 0 || !payload.properties) {
    return [];
  }

  return extractEntityPropertyIndexRows({
    workspaceId,
    spaceId,
    entityType,
    entityId: payload.entityId,
    schemaVersion,
    updatedAt: payload.updatedAt,
    properties: payload.properties,
    fields,
  });
}
