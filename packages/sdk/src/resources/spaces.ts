import type {
  CreateSpaceInput,
  Space,
  SpaceId,
  SpaceSummaryResponse,
  UpdateSpaceInput,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface SpacesResource {
  list(options?: { readonly includeArchived?: boolean | undefined }): Promise<readonly Space[]>;
  get(spaceId: SpaceId): Promise<Space>;
  getSummary(spaceId: SpaceId): Promise<SpaceSummaryResponse>;
  create(input: CreateSpaceInput): Promise<Space>;
  update(spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space>;
  archive(spaceId: SpaceId): Promise<Space>;
}

export function createSpacesResource(transport: InkadeHttpTransport): SpacesResource {
  return {
    async list(options) {
      const query = buildQuery({ includeArchived: options?.includeArchived });
      const res = await transport.requestJson<{ readonly spaces: readonly Space[] }>(
        `/api/v1/spaces${query}`,
      );
      return res.spaces;
    },

    async get(spaceId) {
      const res = await transport.requestJson<{ readonly space: Space }>(
        `/api/v1/spaces/${encodeURIComponent(spaceId)}`,
      );
      return res.space;
    },

    getSummary(spaceId) {
      return transport.requestJson<SpaceSummaryResponse>(
        `/api/v1/spaces/${encodeURIComponent(spaceId)}/summary`,
      );
    },

    async create(input) {
      const res = await transport.requestJson<{ readonly space: Space }>("/api/v1/spaces", {
        method: "POST",
        body: JSON.stringify({ parentId: null, ...input }),
      });
      return res.space;
    },

    async update(spaceId, input) {
      const res = await transport.requestJson<{ readonly space: Space }>(
        `/api/v1/spaces/${encodeURIComponent(spaceId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.space;
    },

    async archive(spaceId) {
      const res = await transport.requestJson<{ readonly space: Space }>(
        `/api/v1/spaces/${encodeURIComponent(spaceId)}/archive`,
        { method: "POST" },
      );
      return res.space;
    },
  };
}
