import {
  asProjectId,
  asSpaceId,
  InkadeError,
  resolveEffectivePropertySchema,
  upsertEntityPropertySchemaInputSchema,
  type EntityPropertySchema,
  type EntityPropertySchemaId,
  type EntityType,
  type ProjectId,
  type PropertyFieldDefinition,
  type PropertySchemaScopeType,
  type Space,
  type SpaceId,
  type TemplateId,
  type UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import type {
  EntityPropertyRepo,
  EntityTagRepo,
  ProjectRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export interface EntityPropertySchemaServiceDeps {
  readonly tx: TransactionRunner;
  readonly entityPropertyRepo: EntityPropertyRepo;
  readonly spaceRepo: SpaceRepo;
  readonly projectRepo: ProjectRepo;
  readonly entityTagRepo?: EntityTagRepo | undefined;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
}

export interface ListPropertySchemasFilter {
  readonly entityType?: EntityType | undefined;
  readonly scopeType?: PropertySchemaScopeType | undefined;
  readonly scopeId?: string | undefined;
}

function buildAncestorSpaceChain(
  allSpaces: readonly Space[],
  spaceId: SpaceId,
): Space[] {
  const byId = new Map(allSpaces.map((s) => [s.id, s]));
  const chain: Space[] = [];
  const visited = new Set<SpaceId>();
  let currentId: SpaceId | null = spaceId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const space = byId.get(currentId);
    if (!space) break;
    chain.push(space);
    currentId = space.parentId;
  }
  return chain.reverse();
}

export class EntityPropertySchemaService {
  constructor(private readonly deps: EntityPropertySchemaServiceDeps) {}

  private async isSchemaVisible(
    principal: Principal,
    schema: EntityPropertySchema,
    allSpaces: readonly Space[],
  ): Promise<boolean> {
    if (schema.scopeType === "workspace" || schema.scopeType === "template") {
      return allSpaces.some((s) =>
        hasScopeAccess(
          principal.scope,
          "read",
          { entityType: schema.entityType, spaceId: s.id },
          allSpaces,
        ),
      );
    }
    if (schema.scopeType === "space" && schema.scopeId) {
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: schema.entityType, spaceId: asSpaceId(schema.scopeId) },
        allSpaces,
      );
    }
    if (schema.scopeType === "project" && schema.scopeId) {
      const project = await this.deps.projectRepo.getProjectById(
        principal.workspaceId,
        asProjectId(schema.scopeId),
      );
      if (!project || project.archivedAt !== null) return false;
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: schema.entityType, spaceId: project.spaceId },
        allSpaces,
      );
    }
    return false;
  }

  private async assertWriteScopeAuthorized(
    principal: Principal,
    scopeType: PropertySchemaScopeType,
    scopeId: string | null | undefined,
    entityType: EntityType,
    allSpaces: readonly Space[],
  ): Promise<SpaceId | null> {
    assertNonEmptyWritePrincipal(principal, "mutate property schema");
    if (scopeType === "workspace" || scopeType === "template") {
      assertAdminPrincipal(principal, allSpaces);
      return null;
    }
    if (scopeType === "space") {
      if (!scopeId || !allSpaces.some((s) => s.id === scopeId)) {
        throw new InkadeError("NOT_FOUND", `Space "${scopeId ?? ""}" not found`);
      }
      const spaceId = asSpaceId(scopeId);
      assertScope(principal.scope, "write", { entityType, spaceId }, allSpaces);
      return spaceId;
    }
    if (!scopeId) {
      throw new InkadeError("VALIDATION_ERROR", "scopeId is required for project schema");
    }
    const { project } = await loadAuthorizedProject(
      {
        projectRepo: this.deps.projectRepo,
        spaceRepo: this.deps.spaceRepo,
        entityTagRepo: this.deps.entityTagRepo,
      },
      principal,
      asProjectId(scopeId),
      "write",
    );
    return project.spaceId;
  }

  async listSchemas(
    principal: Principal,
    filter?: ListPropertySchemasFilter,
  ): Promise<readonly EntityPropertySchema[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const schemas = await this.deps.entityPropertyRepo.listPropertySchemas(
      principal.workspaceId,
      filter?.entityType,
    );
    const visible: EntityPropertySchema[] = [];
    for (const schema of schemas) {
      if (filter?.scopeType && schema.scopeType !== filter.scopeType) continue;
      if (filter?.scopeId && schema.scopeId !== filter.scopeId) continue;
      if (await this.isSchemaVisible(principal, schema, allSpaces)) {
        visible.push(schema);
      }
    }
    return visible;
  }

  async getSchema(
    principal: Principal,
    target: {
      readonly entityType: EntityType;
      readonly scopeType: PropertySchemaScopeType;
      readonly scopeId?: string | null | undefined;
    },
  ): Promise<EntityPropertySchema> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const schema = await this.deps.entityPropertyRepo.getPropertySchema(
      principal.workspaceId,
      target,
    );
    if (!schema || !(await this.isSchemaVisible(principal, schema, allSpaces))) {
      throw new InkadeError("NOT_FOUND", "Property schema not found");
    }
    return schema;
  }

  async resolveEffectiveSchema(
    principal: Principal,
    target: {
      readonly entityType: EntityType;
      readonly spaceId?: SpaceId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly templateId?: TemplateId | undefined;
    },
  ): Promise<readonly PropertyFieldDefinition[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    let effectiveSpaceId = target.spaceId;
    if (target.projectId) {
      const { project } = await loadAuthorizedProject(
        {
          projectRepo: this.deps.projectRepo,
          spaceRepo: this.deps.spaceRepo,
          entityTagRepo: this.deps.entityTagRepo,
        },
        principal,
        target.projectId,
        "read",
      );
      effectiveSpaceId = effectiveSpaceId ?? project.spaceId;
    } else if (effectiveSpaceId) {
      if (!allSpaces.some((s) => s.id === effectiveSpaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${effectiveSpaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: target.entityType, spaceId: effectiveSpaceId },
        allSpaces,
      );
    }

    const schemas = await this.deps.entityPropertyRepo.listPropertySchemas(
      principal.workspaceId,
      target.entityType,
    );
    const workspaceLayer = schemas.find((s) => s.scopeType === "workspace")?.fields;
    const spaceChain = effectiveSpaceId
      ? buildAncestorSpaceChain(allSpaces, effectiveSpaceId).map(
          (sp) =>
            schemas.find((s) => s.scopeType === "space" && s.scopeId === sp.id)?.fields ?? [],
        )
      : [];
    const projectLayer = target.projectId
      ? schemas.find((s) => s.scopeType === "project" && s.scopeId === target.projectId)?.fields
      : undefined;
    const templateLayer = target.templateId
      ? schemas.find((s) => s.scopeType === "template" && s.scopeId === target.templateId)
          ?.fields
      : undefined;

    return resolveEffectivePropertySchema({
      workspace: workspaceLayer,
      spaceChain,
      project: projectLayer,
      template: templateLayer,
    });
  }

  async upsertSchema(
    principal: Principal,
    rawInput: UpsertEntityPropertySchemaInput,
    ctx?: ExecutionContext,
  ): Promise<EntityPropertySchema> {
    const parsed = upsertEntityPropertySchemaInputSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const resolvedSpaceId = await this.assertWriteScopeAuthorized(
      principal,
      parsed.scopeType,
      parsed.scopeId ?? null,
      parsed.entityType,
      allSpaces,
    );

    const saved = await this.deps.tx.runInTx(() =>
      this.deps.entityPropertyRepo.upsertPropertySchema(principal.workspaceId, {
        entityType: parsed.entityType,
        scopeType: parsed.scopeType,
        scopeId: parsed.scopeId ?? null,
        spaceId: parsed.spaceId ?? resolvedSpaceId,
        fields: parsed.fields,
      }),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "property_schema.upsert",
        fallbackResource: "entity_property_schema",
        action: "property_schema.upsert",
        resource: "entity_property_schema",
        spaceId: saved.spaceId,
        summary: `Upsert ${saved.entityType} property schema (${saved.scopeType})`,
        reversible: true,
      },
      ctx,
    );
    return saved;
  }

  async deleteSchema(
    principal: Principal,
    schemaId: EntityPropertySchemaId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly deleted: true; readonly id: EntityPropertySchemaId }> {
    const schemas = await this.deps.entityPropertyRepo.listPropertySchemas(
      principal.workspaceId,
    );
    const target = schemas.find((s) => s.id === schemaId);
    if (!target) {
      throw new InkadeError("NOT_FOUND", `Property schema "${schemaId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (!(await this.isSchemaVisible(principal, target, allSpaces))) {
      throw new InkadeError("NOT_FOUND", `Property schema "${schemaId}" not found`);
    }
    await this.assertWriteScopeAuthorized(
      principal,
      target.scopeType,
      target.scopeId,
      target.entityType,
      allSpaces,
    );

    await this.deps.tx.runInTx(() =>
      this.deps.entityPropertyRepo.upsertPropertySchema(principal.workspaceId, {
        entityType: target.entityType,
        scopeType: target.scopeType,
        scopeId: target.scopeId,
        spaceId: target.spaceId,
        fields: [],
      }),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "property_schema.delete",
        fallbackResource: "entity_property_schema",
        action: "property_schema.delete",
        resource: "entity_property_schema",
        spaceId: target.spaceId,
        summary: `Clear property schema ${schemaId}`,
        reversible: true,
      },
      ctx,
    );
    return { deleted: true, id: schemaId };
  }
}
