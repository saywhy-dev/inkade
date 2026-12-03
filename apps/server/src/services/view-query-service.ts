import {
  evaluateScopeAccess,
  evaluateViewQueryOnDocuments,
  type PropertyFieldDefinition,
  type ViewQueryRequest,
  type ViewQueryResponse,
} from "@inkade/core";
import type { DocumentRepo, PropertySchemaRepo, SpaceRepo } from "@inkade/db";
import type { WorkspaceSpacesCache } from "../cache/workspace-spaces-cache.ts";
import type { Principal } from "../types.ts";
import { assertScope, getAllWorkspaceSpaces, listAuthorizedSummaries } from "./scope-guard.ts";

export class ViewQueryService {
  constructor(
    private readonly documentRepo: DocumentRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly propertySchemaRepo: PropertySchemaRepo,
    private readonly spacesCache?: WorkspaceSpacesCache,
  ) {}

  async queryView(principal: Principal, input: ViewQueryRequest): Promise<ViewQueryResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spacesCache ?? this.spaceRepo,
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
          limit: input.limit ?? 50,
          offset: input.offset ?? 0,
          schemaFields: [],
          numericAggregates: [],
        };
      }
    }

    const { documents: authorizedDocs } = await listAuthorizedSummaries(
      {
        documentRepo: this.documentRepo,
        spaceRepo: this.spaceRepo,
        spacesCache: this.spacesCache,
      },
      principal,
      {
        allSpaces,
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
      },
    );

    const schemaFields: PropertyFieldDefinition[] = [];
    if (input.spaceId) {
      const schema = await this.propertySchemaRepo.getSpacePropertySchema(principal.workspaceId, {
        spaceId: input.spaceId,
      });
      if (schema) {
        schemaFields.push(...schema.fields);
      }
    } else {
      const allSchemas = await this.propertySchemaRepo.listSpacePropertySchemas(principal.workspaceId);
      const seenKeys = new Set<string>();
      for (const schema of allSchemas) {
        if (!schema.spaceId) continue;
        const spaceAllowed = evaluateScopeAccess(
          principal.scope,
          "read",
          { spaceId: schema.spaceId, resourceType: "space" },
          allSpaces,
        ).allowed;
        if (!spaceAllowed) continue;
        for (const field of schema.fields) {
          if (seenKeys.has(field.key)) continue;
          seenKeys.add(field.key);
          schemaFields.push(field);
        }
      }
    }

    return evaluateViewQueryOnDocuments(authorizedDocs, schemaFields, input);
  }
}
