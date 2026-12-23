import type {
  AdhocContextPackRender,
  ConnectPingStatus,
  ContextPack,
  ContextPackId,
  CreateContextPackInput,
  RenderedContextPack,
  RenderAdhocContextPackInput,
  UpdateContextPackInput,
} from "@inkade/core";
import {
  DELETE_CONTEXT_PACK_ENDPOINT,
  GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT,
  GET_CONNECT_STATUS_ENDPOINT,
  GET_CONTEXT_PACKS_ENDPOINT,
  GET_CONTEXT_PACK_BY_SLUG_ENDPOINT,
  PATCH_CONTEXT_PACK_ENDPOINT,
  POST_CONTEXT_PACKS_ENDPOINT,
  POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT,
  type ContextPackReadQuery,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type GetContextPackOptions = ContextPackReadQuery;

export interface ContextPackRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface ContextPacksResource {
  list(): Promise<readonly ContextPack[]>;
  create(input: CreateContextPackInput): Promise<ContextPack>;
  renderAdhoc(
    input: RenderAdhocContextPackInput,
    options?: ContextPackRequestOptions,
  ): Promise<AdhocContextPackRender>;
  getBySlug(slug: string, options?: GetContextPackOptions): Promise<RenderedContextPack>;
  update(packId: ContextPackId, input: UpdateContextPackInput): Promise<ContextPack>;
  delete(packId: ContextPackId): Promise<void>;
}

export interface ConnectResource {
  status(): Promise<ConnectPingStatus>;
  downloadPluginsArchive(): Promise<Uint8Array>;
}

export function createContextPacksResource(transport: InkadeHttpTransport): ContextPacksResource {
  return {
    async list() {
      const res = await transport.requestContract(GET_CONTEXT_PACKS_ENDPOINT, {});
      return res.packs;
    },

    async create(input) {
      const res = await transport.requestContract(POST_CONTEXT_PACKS_ENDPOINT, {
        body: input,
      });
      return res.pack;
    },

    renderAdhoc(input, options) {
      return transport.requestContract(
        POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT,
        { body: input },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },

    getBySlug(slug, options) {
      return transport.requestContract(GET_CONTEXT_PACK_BY_SLUG_ENDPOINT, {
        params: { slug },
        query: { maxTokens: options?.maxTokens },
      });
    },

    async update(packId, input) {
      const res = await transport.requestContract(PATCH_CONTEXT_PACK_ENDPOINT, {
        params: { id: packId },
        body: input,
      });
      return res.pack;
    },

    async delete(packId) {
      await transport.requestContract(DELETE_CONTEXT_PACK_ENDPOINT, {
        params: { id: packId },
      });
    },
  };
}

export function createConnectResource(transport: InkadeHttpTransport): ConnectResource {
  return {
    status() {
      return transport.requestContract(GET_CONNECT_STATUS_ENDPOINT, {});
    },

    async downloadPluginsArchive() {
      const response = await transport.requestRaw(GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT.path);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
