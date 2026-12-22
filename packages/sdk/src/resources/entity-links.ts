import type {
  CreateEntityLinkInput,
  EntityLinkRecord,
  EntityLinkRelationKind,
  OpenEntityType,
  LinkId,
  UpdateEntityLinkInput,
} from "@inkade/core";
import {
  CREATE_ENTITY_LINK_ENDPOINT,
  DELETE_ENTITY_LINK_ENDPOINT,
  LIST_ENTITY_LINKS_ENDPOINT,
  UPDATE_ENTITY_LINK_ENDPOINT,
  type ListEntityLinksQueryInput,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface EntityLinksResource {
  list(params?: ListEntityLinksQueryInput): Promise<readonly EntityLinkRecord[]>;
  listOutgoing(
    srcType: OpenEntityType,
    srcId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]>;
  listIncoming(
    dstType: OpenEntityType,
    dstId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]>;
  listByEntity(entityType: OpenEntityType, entityId: string): Promise<readonly EntityLinkRecord[]>;
  create(
    input: CreateEntityLinkInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<EntityLinkRecord>;
  update(linkId: LinkId, input: UpdateEntityLinkInput): Promise<EntityLinkRecord>;
  delete(linkId: LinkId): Promise<void>;
}

export function createEntityLinksResource(transport: InkadeHttpTransport): EntityLinksResource {
  const list = async (
    params: ListEntityLinksQueryInput = {},
  ): Promise<readonly EntityLinkRecord[]> => {
    const res = await transport.requestContract(LIST_ENTITY_LINKS_ENDPOINT, {
      query: {
        srcType: params.srcType,
        srcId: params.srcId,
        dstType: params.dstType,
        dstId: params.dstId,
        relationKind: params.relationKind,
        includeUnresolved: params.includeUnresolved,
        limit: params.limit,
      },
    });
    return res.links;
  };

  return {
    list,

    listOutgoing(srcType, srcId, relationKind) {
      return list({ srcType, srcId, ...(relationKind ? { relationKind } : {}) });
    },

    listIncoming(dstType, dstId, relationKind) {
      return list({ dstType, dstId, ...(relationKind ? { relationKind } : {}) });
    },

    async listByEntity(entityType, entityId) {
      const [outgoing, incoming] = await Promise.all([
        list({ srcType: entityType, srcId: entityId }),
        list({ dstType: entityType, dstId: entityId }),
      ]);
      const byId = new Map<LinkId, EntityLinkRecord>();
      for (const link of [...outgoing, ...incoming]) {
        byId.set(link.id, link);
      }
      return [...byId.values()];
    },

    async create(input, options) {
      const res = await transport.requestContract(
        CREATE_ENTITY_LINK_ENDPOINT,
        { body: input },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.link;
    },

    async update(linkId, input) {
      const res = await transport.requestContract(UPDATE_ENTITY_LINK_ENDPOINT, {
        params: { id: linkId },
        body: input,
      });
      return res.link;
    },

    async delete(linkId) {
      await transport.requestContract(DELETE_ENTITY_LINK_ENDPOINT, {
        params: { id: linkId },
      });
    },
  };
}
