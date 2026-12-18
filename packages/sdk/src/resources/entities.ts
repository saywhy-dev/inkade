import type {
  AttachEntityTagInput,
  AttachmentId,
  BindEntityAttachmentInput,
  DetachEntityTagInput,
  EntityAttachmentRecord,
  EntityPropertySchema,
  EntityPropertySchemaId,
  EntityTagRecord,
  ListEntityTagsQuery,
  OpenEntityType,
  ResolvedHierarchicalGuidance,
  UnbindEntityAttachmentInput,
  UpsertEntityPropertySchemaInput,
} from "@inkade/core";
import {
  ATTACH_ENTITY_TAG_ENDPOINT,
  DELETE_PROPERTY_SCHEMA_ENDPOINT,
  DETACH_ENTITY_TAG_ENDPOINT,
  DISCOVER_SCHEMA_ENDPOINT,
  LIST_ENTITY_ATTACHMENTS_ENDPOINT,
  LIST_ENTITY_TAGS_ENDPOINT,
  LIST_PROPERTY_SCHEMAS_ENDPOINT,
  POST_ATTACHMENT_BIND_ENDPOINT,
  POST_ATTACHMENT_UNBIND_ENDPOINT,
  PUT_PROPERTY_SCHEMA_ENDPOINT,
  QUERY_ENTITIES_ENDPOINT,
  REPLACE_ENTITY_TAGS_ENDPOINT,
  RESOLVE_GUIDANCE_ENDPOINT,
  type DiscoverGuidanceMetaItem as CoreDiscoverGuidanceMetaItem,
  type DiscoverSchemaInput as CoreDiscoverSchemaInput,
  type DiscoverSchemaResponse as CoreDiscoverSchemaResponse,
  type ListEntityAttachmentsQueryInput,
  type ListPropertySchemasQueryInput,
  type QueryEntitiesInput as CoreQueryEntitiesInput,
  type QueryEntitiesResponse as CoreQueryEntitiesResponse,
  type ResolveGuidanceInput as CoreResolveGuidanceInput,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type QueryEntitiesInput = CoreQueryEntitiesInput;

export type QueryEntitiesResponse = CoreQueryEntitiesResponse;

export type DiscoverSchemaInput = CoreDiscoverSchemaInput;

export type DiscoverGuidanceMetaItem = CoreDiscoverGuidanceMetaItem;

export type DiscoverSchemaResponse = CoreDiscoverSchemaResponse;

export type ResolveGuidanceInput = CoreResolveGuidanceInput;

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
  list(params?: ListEntityAttachmentsQueryInput): Promise<readonly EntityAttachmentRecord[]>;
  bind(attachmentId: AttachmentId, input: BindEntityAttachmentInput): Promise<EntityAttachmentRecord>;
  unbind(attachmentId: AttachmentId, input: UnbindEntityAttachmentInput): Promise<void>;
}

export interface PropertySchemasResource {
  list(params?: ListPropertySchemasQueryInput): Promise<readonly EntityPropertySchema[]>;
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
      const res = await transport.requestContract(LIST_ENTITY_TAGS_ENDPOINT, {
        query: {
          entityType: params.entityType,
          entityId: params.entityId,
          spaceId: params.spaceId,
          tagKey: params.tagKey,
        },
      });
      return res.tags;
    },

    async attach(input) {
      const res = await transport.requestContract(ATTACH_ENTITY_TAG_ENDPOINT, { body: input });
      return res.tag;
    },

    async detach(input) {
      await transport.requestContract(DETACH_ENTITY_TAG_ENDPOINT, { body: input });
    },

    async replace(targetType, targetId, tags) {
      const res = await transport.requestContract(REPLACE_ENTITY_TAGS_ENDPOINT, {
        body: { targetType, targetId, tags },
      });
      return res.tags;
    },
  };
}

export function createEntityAttachmentsResource(
  transport: InkadeHttpTransport,
): EntityAttachmentsResource {
  return {
    async list(params = {}) {
      const res = await transport.requestContract(LIST_ENTITY_ATTACHMENTS_ENDPOINT, {
        query: {
          entityType: params.entityType,
          entityId: params.entityId,
          attachmentId: params.attachmentId,
        },
      });
      return res.attachments;
    },

    async bind(attachmentId, input) {
      const res = await transport.requestContract(POST_ATTACHMENT_BIND_ENDPOINT, {
        params: { id: attachmentId },
        body: input,
      });
      return res.binding;
    },

    async unbind(attachmentId, input) {
      await transport.requestContract(POST_ATTACHMENT_UNBIND_ENDPOINT, {
        params: { id: attachmentId },
        body: input,
      });
    },
  };
}

export function createPropertySchemasResource(
  transport: InkadeHttpTransport,
): PropertySchemasResource {
  return {
    async list(params = {}) {
      const res = await transport.requestContract(LIST_PROPERTY_SCHEMAS_ENDPOINT, {
        query: {
          entityType: params.entityType,
          scopeType: params.scopeType,
          scopeId: params.scopeId,
        },
      });
      return res.schemas;
    },

    async upsert(input) {
      const res = await transport.requestContract(PUT_PROPERTY_SCHEMA_ENDPOINT, { body: input });
      return res.schema;
    },

    async delete(schemaId) {
      await transport.requestContract(DELETE_PROPERTY_SCHEMA_ENDPOINT, {
        params: { id: schemaId },
      });
    },
  };
}

export function createEntitiesResource(transport: InkadeHttpTransport): EntitiesResource {
  return {
    query(input) {
      return transport.requestContract(QUERY_ENTITIES_ENDPOINT, { body: input });
    },

    discoverSchema(input = {}) {
      return transport.requestContract(DISCOVER_SCHEMA_ENDPOINT, {
        query: {
          spaceId: input.spaceId,
          projectId: input.projectId,
          entityType: input.entityType,
          includeGuidanceMeta: input.includeGuidanceMeta,
          includeWorkflowStates: input.includeWorkflowStates,
          includePropertySchemas: input.includePropertySchemas,
        },
      });
    },
  };
}

export function createGuidanceResource(transport: InkadeHttpTransport): GuidanceResource {
  return {
    resolve(input = {}) {
      return transport.requestContract(RESOLVE_GUIDANCE_ENDPOINT, {
        query: {
          spaceId: input.spaceId,
          projectId: input.projectId,
          maxTokensPerLayer: input.maxTokensPerLayer,
          maxTotalTokens: input.maxTotalTokens,
        },
      });
    },
  };
}
