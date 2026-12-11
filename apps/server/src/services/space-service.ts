import {
  evaluateScopeAccess,
  InkadeError,
  spacePropertySchemaFieldsArraySchema,
  type CreateSpaceInput,
  type Space,
  type SpaceId,
  type SpacePropertySchema,
  type SpaceSummaryResponse,
  type TemplateId,
  type UpdateSpaceInput,
  type UpsertSpacePropertySchemaInput,
} from "@inkade/core";
import type { ListSpacesOptions, PropertySchemaRepo, SpaceRepo } from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
} from "./scope-guard.ts";
import { publishSpaceEntityChanged } from "../realtime/entity-events.ts";

export class SpaceService {
  constructor(
    private readonly spaceRepo: SpaceRepo,
    private readonly propertySchemaRepo: PropertySchemaRepo,
    private readonly sseHub: SseHub,
  ) {}

  async listSpaces(
    principal: Principal,
    options?: ListSpacesOptions,
  ): Promise<readonly Space[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const spaces = options?.includeArchived
      ? allSpaces
      : allSpaces.filter((space) => space.archivedAt === null);

    return spaces.filter(
      (space) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: space.id, resourceType: "space" },
          allSpaces,
        ).allowed,
    );
  }

  async getSpace(principal: Principal, spaceId: SpaceId): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { spaceId: space.id, resourceType: "space" }, allSpaces);
    return space;
  }

  async getSpaceSummary(
    principal: Principal,
    spaceId: SpaceId,
  ): Promise<SpaceSummaryResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { spaceId: space.id, resourceType: "space" }, allSpaces);

    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return {
        spaceId,
        documentCount: 0,
        openTaskCount: 0,
        completedTaskCount: 0,
        activeThreadCount: 0,
        waitingThreadCount: 0,
        openHighlightCount: 0,
        pinnedDocuments: [],
      };
    }
    return this.spaceRepo.getSpaceSummary(principal.workspaceId, spaceId, filter);
  }

  async createSpace(principal: Principal, input: CreateSpaceInput): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );

    if (input.parentId) {
      assertScope(
        principal.scope,
        "write",
        { spaceId: input.parentId, resourceType: "space" },
        allSpaces,
      );
    } else {
      assertScope(principal.scope, "write", { spaceId: "*", resourceType: "space" }, allSpaces);
    }

    const created = await this.spaceRepo.createSpace(principal.workspaceId, input);
    publishSpaceEntityChanged(this.sseHub, principal, created.id, {
      entity: "space",
      action: "created",
      entityId: created.id,
    });
    return created;
  }

  async updateSpace(
    principal: Principal,
    spaceId: SpaceId,
    input: UpdateSpaceInput,
  ): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }

    assertScope(principal.scope, "write", { spaceId, resourceType: "space" }, allSpaces);

    if (input.parentId !== undefined && input.parentId !== current.parentId) {
      if (input.parentId !== null) {
        assertScope(
          principal.scope,
          "write",
          { spaceId: input.parentId, resourceType: "space" },
          allSpaces,
        );
      } else {
        assertScope(principal.scope, "write", { spaceId: "*", resourceType: "space" }, allSpaces);
      }
    }

    const updated = await this.spaceRepo.updateSpace(principal.workspaceId, spaceId, input);
    publishSpaceEntityChanged(this.sseHub, principal, updated.id, {
      entity: "space",
      action: "updated",
      entityId: updated.id,
    });
    return updated;
  }

  async archiveSpace(principal: Principal, spaceId: SpaceId): Promise<Space> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    const current = allSpaces.find((item) => item.id === spaceId);
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "soft_delete", { spaceId, resourceType: "space" }, allSpaces);

    const archived = await this.spaceRepo.archiveSpace(principal.workspaceId, spaceId);
    publishSpaceEntityChanged(this.sseHub, principal, archived.id, {
      entity: "space",
      action: "archived",
      entityId: archived.id,
    });
    return archived;
  }

  async listSpaceSchemas(principal: Principal): Promise<readonly SpacePropertySchema[]> {
    const [allSpaces, schemas] = await Promise.all([
      getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId),
      this.propertySchemaRepo.listSpacePropertySchemas(principal.workspaceId),
    ]);
    return schemas.filter((schema) => {
      if (schema.spaceId) {
        return evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: schema.spaceId, resourceType: "space" },
          allSpaces,
        ).allowed;
      }
      return true;
    });
  }

  async getSpaceSchema(
    principal: Principal,
    spaceId: SpaceId,
    options?: { readonly templateId?: TemplateId | undefined },
  ): Promise<SpacePropertySchema | null> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    if (options?.templateId) {
      assertScope(principal.scope, "read", { spaceId, resourceType: "space" }, allSpaces);
      return this.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, {
        templateId: options.templateId,
      });
    }
    const space = allSpaces.find((item) => item.id === spaceId);
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(principal.scope, "read", { spaceId: space.id, resourceType: "space" }, allSpaces);
    return this.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, { spaceId });
  }

  async upsertSpaceSchema(
    principal: Principal,
    spaceId: SpaceId,
    input: UpsertSpacePropertySchemaInput,
  ): Promise<SpacePropertySchema> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    if (input.templateId) {
      assertAdminPrincipal(principal, allSpaces);
    } else {
      const space = allSpaces.find((item) => item.id === spaceId);
      if (!space) {
        throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
      }
      assertScope(principal.scope, "write", { spaceId: space.id, resourceType: "space" }, allSpaces);
    }

    const fields = spacePropertySchemaFieldsArraySchema.parse(input.fields);
    const saved = await this.propertySchemaRepo.upsertSpacePropertySchema(
      principal.workspaceId,
      input.templateId ? { templateId: input.templateId, fields } : { spaceId, fields },
    );

    publishSpaceEntityChanged(this.sseHub, principal, saved.spaceId, {
      entity: "space_schema",
      action: "updated",
      entityId: saved.id,
    });
    return saved;
  }
}
