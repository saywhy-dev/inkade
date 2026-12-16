import type {
  CreateEntityLinkInput,
  EntityLinkRecord,
  EntityLinkRelationKind,
  OpenEntityType,
  LinkId,
  ParsedListEntityLinksQuery,
  UpdateEntityLinkInput,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface EntityLinksResource {
  list(params?: Partial<ParsedListEntityLinksQuery>): Promise<readonly EntityLinkRecord[]>;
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
  create(input: CreateEntityLinkInput): Promise<EntityLinkRecord>;
  update(linkId: LinkId, input: UpdateEntityLinkInput): Promise<EntityLinkRecord>;
  delete(linkId: LinkId): Promise<void>;
}

export function createEntityLinksResource(transport: InkadeHttpTransport): EntityLinksResource {
  const list = async (
    params: Partial<ParsedListEntityLinksQuery> = {},
  ): Promise<readonly EntityLinkRecord[]> => {
    const query = buildQuery({
      srcType: params.srcType,
      srcId: params.srcId,
      dstType: params.dstType,
      dstId: params.dstId,
      relationKind: params.relationKind,
      includeUnresolved: params.includeUnresolved,
      limit: params.limit,
    });
    const res = await transport.requestJson<{ readonly links: readonly EntityLinkRecord[] }>(
      `/api/v1/entity-links${query}`,
    );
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

    async create(input) {
      const res = await transport.requestJson<{ readonly link: EntityLinkRecord }>(
        "/api/v1/entity-links",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.link;
    },

    async update(linkId, input) {
      const res = await transport.requestJson<{ readonly link: EntityLinkRecord }>(
        `/api/v1/entity-links/${encodeURIComponent(linkId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.link;
    },

    async delete(linkId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/entity-links/${encodeURIComponent(linkId)}`,
        { method: "DELETE" },
      );
    },
  };
}
