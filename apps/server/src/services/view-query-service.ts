import {
  evaluateScopeAccess,
  evaluateViewQueryOnDocuments,
  type PropertyFieldDefinition,
  type ViewQueryRequest,
  type ViewQueryResponse,
} from "@inkade/core";
import type { DocumentRepo, PropertySchemaRepo, SpaceRepo } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
} from "./public-view-renderer.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  scanAuthorizedSummaries,
} from "./scope-guard.ts";

const MAX_VIEW_QUERY_SCAN_DOCS = 5_000;

export class ViewQueryService {
  constructor(
    private readonly documentRepo: DocumentRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly propertySchemaRepo: PropertySchemaRepo,
  ) {}

  async queryView(principal: Principal, input: ViewQueryRequest): Promise<ViewQueryResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );

    if (input.spaceId) {
      const targetExists = allSpaces.some((space) => space.id === input.spaceId);
      if (targetExists) {
        assertScope(
          principal.scope,
          "read",
          { spaceId: input.spaceId, resourceType: "space" },
          allSpaces,
        );
      } else {
        return {
          documents: [],
          totalCount: 0,
          limit: Math.max(1, Math.min(200, input.limit ?? 50)),
          offset: Math.max(0, input.offset ?? 0),
          hasMore: false,
          schemaFields: [],
          numericAggregates: [],
        };
      }
    }

    const { documents: authorizedDocs, truncated: scanTruncated } = await scanAuthorizedSummaries(
      {
        documentRepo: this.documentRepo,
        spaceRepo: this.spaceRepo,
      },
      principal,
      {
        allSpaces,
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.pinnedOnly !== undefined ? { pinnedOnly: input.pinnedOnly } : {}),
        maxDocuments: MAX_VIEW_QUERY_SCAN_DOCS,
      },
    );

    let schemaFields: PropertyFieldDefinition[] = [];
    if (input.spaceId) {
      const schema = await this.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, {
        spaceId: input.spaceId,
      });
      if (schema) {
        schemaFields = [...schema.fields];
      }
    } else {
      const allSchemas = await this.propertySchemaRepo.listSpacePropertySchemas(principal.workspaceId);
      const schemaBySpaceId = indexSpaceSchemaFields(allSchemas);
      const allowedSpaceIds = allSchemas
        .map((schema) => schema.spaceId)
        .filter((spaceId): spaceId is NonNullable<typeof spaceId> =>
          Boolean(
            spaceId &&
              evaluateScopeAccess(
                principal.scope,
                "read",
                { spaceId, resourceType: "space" },
                allSpaces,
              ).allowed,
          ),
        );
      schemaFields = mergeSpacePropertySchemaFields(schemaBySpaceId, allowedSpaceIds);
    }

    const evaluated = evaluateViewQueryOnDocuments(authorizedDocs, schemaFields, input);
    return {
      ...evaluated,
      hasMore:
        evaluated.offset + evaluated.documents.length < evaluated.totalCount || scanTruncated,
    };
  }
}
