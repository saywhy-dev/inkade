import type {
  AttachEntityTagInput,
  AttachmentId,
  BindEntityAttachmentInput,
  DetachEntityTagInput,
  EntityAttachmentRecord,
  EntityModuleDescriptor,
  EntityPropertySchema,
  EntityPropertySchemaId,
  EntityTagRecord,
  OpenEntityType,
  ListEntityTagsQuery,
  ProjectId,
  PropertySchemaScopeType,
  ResolvedHierarchicalGuidance,
  Space,
  SpaceId,
  UnbindEntityAttachmentInput,
  UpsertEntityPropertySchemaInput,
  WorkflowStateId,
  WorkflowStateRecord,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface QueryEntitiesInput {
  readonly entityTypes?: readonly OpenEntityType[] | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly q?: string | undefined;
  readonly propertyFilters?: Readonly<Record<string, unknown>> | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface QueryEntitiesResponse {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly trustTier?: string | undefined;
  readonly untrustedDataNotice?: string | undefined;
}

export interface DiscoverSchemaInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly includeGuidanceMeta?: boolean | undefined;
  readonly includeWorkflowStates?: boolean | undefined;
  readonly includePropertySchemas?: boolean | undefined;
}

export interface DiscoverGuidanceMetaItem {
  readonly scopeType: "space" | "project";
  readonly scopeId: string;
  readonly guidanceDocId: string;
  readonly title: string;
  readonly trustTier: string;
  readonly ownerAttested: boolean;
  readonly tokenEstimate: number;
}

export interface DiscoverSchemaResponse {
  readonly spaces: readonly Space[];
  readonly entityTypes: readonly EntityModuleDescriptor[];
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly propertySchemas?: readonly EntityPropertySchema[] | undefined;
  readonly guidanceDocs?: readonly DiscoverGuidanceMetaItem[] | undefined;
}

export interface ResolveGuidanceInput {
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly maxTokensPerLayer?: number | undefined;
  readonly maxTotalTokens?: number | undefined;
}

export interface EntityTagsResource {
  list(params?: ListEntityTagsQuery): Promise<readonly EntityTagRecord[]>;
  attach(input: AttachEntityTagInput): Promise<EntityTagRecord>;
  detach(input: DetachEntityTagInput): Promise<void>;
  replace(
    targetType: OpenEntityType,
    targetId: string,
    tags: readonly string[],
  ): Promise<readonly EntityTagRecord[]>;
}

export interface EntityAttachmentsResource {
  list(params?: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly attachmentId?: AttachmentId | undefined;
  }): Promise<readonly EntityAttachmentRecord[]>;
  bind(attachmentId: AttachmentId, input: BindEntityAttachmentInput): Promise<EntityAttachmentRecord>;
  unbind(attachmentId: AttachmentId, input: UnbindEntityAttachmentInput): Promise<void>;
}

export interface PropertySchemasResource {
  list(params?: {
    readonly entityType?: OpenEntityType | undefined;
    readonly scopeType?: PropertySchemaScopeType | undefined;
    readonly scopeId?: string | undefined;
  }): Promise<readonly EntityPropertySchema[]>;
  upsert(input: UpsertEntityPropertySchemaInput): Promise<EntityPropertySchema>;
  delete(schemaId: EntityPropertySchemaId): Promise<void>;
}

export interface EntitiesResource {
  query(input: QueryEntitiesInput): Promise<QueryEntitiesResponse>;
  discoverSchema(input?: DiscoverSchemaInput): Promise<DiscoverSchemaResponse>;
}

export interface GuidanceResource {
  resolve(input?: ResolveGuidanceInput): Promise<ResolvedHierarchicalGuidance>;
}

export function createEntityTagsResource(transport: InkadeHttpTransport): EntityTagsResource {
  return {
    async list(params = {}) {
      const query = buildQuery({
        entityType: params.entityType,
        entityId: params.entityId,
        spaceId: params.spaceId,
        tagKey: params.tagKey,
      });
      const res = await transport.requestJson<{ readonly tags: readonly EntityTagRecord[] }>(
        `/api/v1/entity-tags${query}`,
      );
      return res.tags;
    },

    async attach(input) {
      const res = await transport.requestJson<{ readonly tag: EntityTagRecord }>(
        "/api/v1/entity-tags",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.tag;
    },

    async detach(input) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        "/api/v1/entity-tags",
        { method: "DELETE", body: JSON.stringify(input) },
      );
    },

    async replace(targetType, targetId, tags) {
      const res = await transport.requestJson<{ readonly tags: readonly EntityTagRecord[] }>(
        "/api/v1/entity-tags/replace",
        { method: "PUT", body: JSON.stringify({ targetType, targetId, tags }) },
      );
      return res.tags;
    },
  };
}

export function createEntityAttachmentsResource(
  transport: InkadeHttpTransport,
): EntityAttachmentsResource {
  return {
    async list(params = {}) {
      const query = buildQuery({
        entityType: params.entityType,
        entityId: params.entityId,
        attachmentId: params.attachmentId,
      });
      const res = await transport.requestJson<{
        readonly attachments: readonly EntityAttachmentRecord[];
      }>(`/api/v1/entity-attachments${query}`);
      return res.attachments;
    },

    async bind(attachmentId, input) {
      const res = await transport.requestJson<{
        readonly binding: EntityAttachmentRecord;
      }>(`/api/v1/attachments/${encodeURIComponent(attachmentId)}/bind`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      return res.binding;
    },

    async unbind(attachmentId, input) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}/unbind`,
        { method: "POST", body: JSON.stringify(input) },
      );
    },
  };
}

export function createPropertySchemasResource(
  transport: InkadeHttpTransport,
): PropertySchemasResource {
  return {
    async list(params = {}) {
      const query = buildQuery({
        entityType: params.entityType,
        scopeType: params.scopeType,
        scopeId: params.scopeId,
      });
      const res = await transport.requestJson<{
        readonly schemas: readonly EntityPropertySchema[];
      }>(`/api/v1/property-schemas${query}`);
      return res.schemas;
    },

    async upsert(input) {
      const res = await transport.requestJson<{ readonly schema: EntityPropertySchema }>(
        "/api/v1/property-schemas",
        { method: "PUT", body: JSON.stringify(input) },
      );
      return res.schema;
    },

    async delete(schemaId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/property-schemas/${encodeURIComponent(schemaId)}`,
        { method: "DELETE" },
      );
    },
  };
}

export function createEntitiesResource(transport: InkadeHttpTransport): EntitiesResource {
  return {
    query(input) {
      return transport.requestJson<QueryEntitiesResponse>("/api/v1/entities/query", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    discoverSchema(input = {}) {
      const query = buildQuery({
        spaceId: input.spaceId,
        projectId: input.projectId,
        entityType: input.entityType,
        includeGuidanceMeta: input.includeGuidanceMeta,
        includeWorkflowStates: input.includeWorkflowStates,
        includePropertySchemas: input.includePropertySchemas,
      });
      return transport.requestJson<DiscoverSchemaResponse>(`/api/v1/schema/discover${query}`);
    },
  };
}

export function createGuidanceResource(transport: InkadeHttpTransport): GuidanceResource {
  return {
    resolve(input = {}) {
      const query = buildQuery({
        spaceId: input.spaceId,
        projectId: input.projectId,
        maxTokensPerLayer: input.maxTokensPerLayer,
        maxTotalTokens: input.maxTotalTokens,
      });
      return transport.requestJson<ResolvedHierarchicalGuidance>(
        `/api/v1/guidance/resolve${query}`,
      );
    },
  };
}
