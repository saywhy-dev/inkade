import {
  evaluateViewQueryOnDocuments,
  InkadeError,
  resolveEffectivePropertySchema,
  viewQueryRequestSchema,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type ViewQueryRequest,
  type ViewQueryResponse,
} from "@inkade/core";
import type { Principal } from "../types.ts";
import {
  queryEntitiesOp,
  type EntityQueryDeps,
  type QueryEntitiesInput,
  type QueryEntitiesResponse,
} from "./entity-query-helpers.ts";
import {
  discoverSchemaOp,
  type DiscoverGuidanceMetaItem,
  type DiscoverSchemaInput,
  type DiscoverSchemaResponse,
} from "./entity-schema-discover.ts";
import { assertScope, buildEntityScopePushdown, getAllWorkspaceSpaces } from "./scope-guard.ts";

export type ViewQueryServiceDeps = EntityQueryDeps;
export type {
  DiscoverGuidanceMetaItem,
  DiscoverSchemaInput,
  DiscoverSchemaResponse,
  QueryEntitiesInput,
  QueryEntitiesResponse,
};

function buildSpaceChain(allSpaces: readonly Space[], spaceId: SpaceId): Space[] {
  const byId = new Map(allSpaces.map((s) => [s.id, s]));
  const chain: Space[] = [];
  const seen = new Set<SpaceId>();
  let cur: SpaceId | null = spaceId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const found = byId.get(cur);
    if (!found) break;
    chain.push(found);
    cur = found.parentId;
  }
  return chain.reverse();
}

export class ViewQueryService {
  constructor(private readonly deps: ViewQueryServiceDeps) {}

  private async resolveDocumentSchemaFields(
    principal: Principal,
    allSpaces: readonly Space[],
    spaceId?: SpaceId,
  ): Promise<PropertyFieldDefinition[]> {
    const schemas = await this.deps.entityPropertyRepo.listPropertySchemas(
      principal.workspaceId,
      "document",
    );
    const workspaceLayer = schemas.find((s) => s.scopeType === "workspace")?.fields;
    const spaceChain = spaceId
      ? buildSpaceChain(allSpaces, spaceId).map(
          (sp) => schemas.find((s) => s.scopeType === "space" && s.scopeId === sp.id)?.fields ?? [],
        )
      : [];
    return resolveEffectivePropertySchema({ workspace: workspaceLayer, spaceChain });
  }

  async queryView(principal: Principal, rawInput: ViewQueryRequest): Promise<ViewQueryResponse> {
    const request = viewQueryRequestSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);

    if (request.spaceId) {
      if (!allSpaces.some((s) => s.id === request.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${request.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        {
          entityType: "document",
          spaceId: request.spaceId,
        },
        allSpaces,
      );
    }

    const pushdown = buildEntityScopePushdown(principal, allSpaces, "document", {
      spaceId: request.spaceId,
      ...(request.kind ? { entitySubtypes: [request.kind] } : {}),
      tag: request.tag,
    });
    if (pushdown.isEmpty) {
      return {
        items: [],
        totalCount: 0,
        limit: request.limit,
        offset: request.offset,
        facets: { tags: [], spaces: [], propertyValues: {} },
        resolvedColumns: [],
        availableFields: [],
      };
    }

    const [docs, fields] = await Promise.all([
      this.deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
        spaceIds: pushdown.filter.spaceIds,
        allowedEntityTypes: pushdown.filter.allowedEntityTypes,
        tagAllowlist: pushdown.filter.tagAllowlist,
        allowedTrustTiers: pushdown.filter.allowedTrustTiers,
        spaceId: request.spaceId,
        kind: request.kind,
        tag: request.tag,
        query: request.query,
        limit: 500,
      }),
      this.resolveDocumentSchemaFields(principal, allSpaces, request.spaceId),
    ]);

    return evaluateViewQueryOnDocuments(docs, fields, request);
  }

  queryEntities(principal: Principal, input: QueryEntitiesInput): Promise<QueryEntitiesResponse> {
    return queryEntitiesOp(this.deps, principal, input);
  }

  discoverSchema(
    principal: Principal,
    input: DiscoverSchemaInput = {},
  ): Promise<DiscoverSchemaResponse> {
    return discoverSchemaOp(this.deps, principal, input);
  }
}
