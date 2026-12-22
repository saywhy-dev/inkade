import type {
  CreateSpaceInput,
  Space,
  SpaceId,
  SpaceSummaryResponse,
  UpdateSpaceInput,
} from "@inkade/core";
import {
  GET_SPACES_ENDPOINT,
  GET_SPACE_ENDPOINT,
  GET_SPACE_SUMMARY_ENDPOINT,
  PATCH_SPACE_ENDPOINT,
  POST_SPACES_ENDPOINT,
  POST_SPACE_ARCHIVE_ENDPOINT,
  type SpacesListQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface SpacesResource {
  list(options?: SpacesListQuery): Promise<readonly Space[]>;
  get(spaceId: SpaceId): Promise<Space>;
  getSummary(spaceId: SpaceId): Promise<SpaceSummaryResponse>;
  create(
    input: CreateSpaceInput,
    options?: { readonly idempotencyKey?: string | undefined },
  ): Promise<Space>;
  update(spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space>;
  archive(spaceId: SpaceId): Promise<Space>;
}

export function createSpacesResource(transport: InkadeHttpTransport): SpacesResource {
  return {
    async list(options) {
      const res = await transport.requestContract(GET_SPACES_ENDPOINT, {
        query: { includeArchived: options?.includeArchived },
      });
      return res.spaces;
    },

    async get(spaceId) {
      const res = await transport.requestContract(GET_SPACE_ENDPOINT, {
        params: { id: spaceId },
      });
      return res.space;
    },

    getSummary(spaceId) {
      return transport.requestContract(GET_SPACE_SUMMARY_ENDPOINT, {
        params: { id: spaceId },
      });
    },

    async create(input, options) {
      const res = await transport.requestContract(
        POST_SPACES_ENDPOINT,
        { body: { parentId: null, ...input } },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.space;
    },

    async update(spaceId, input) {
      const res = await transport.requestContract(PATCH_SPACE_ENDPOINT, {
        params: { id: spaceId },
        body: input,
      });
      return res.space;
    },

    async archive(spaceId) {
      const res = await transport.requestContract(POST_SPACE_ARCHIVE_ENDPOINT, {
        params: { id: spaceId },
      });
      return res.space;
    },
  };
}
