import type {
  CreatePublicSiteInput,
  PreviewPublicSiteInput,
  PublicSite,
  PublicSiteDocumentPayload,
  PublicSiteId,
  PublicSitePayload,
  PublicSiteScopePreview,
  UpdatePublicSiteInput,
} from "@inkade/core";
import {
  DELETE_PUBLIC_SITE_ENDPOINT,
  GET_PUBLIC_SITES_ENDPOINT,
  GET_PUBLIC_SITE_DOC_ENDPOINT,
  GET_PUBLIC_SITE_ENDPOINT,
  GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT,
  PATCH_PUBLIC_SITE_ENDPOINT,
  POST_PUBLIC_SITES_ENDPOINT,
  POST_PUBLIC_SITE_PREVIEW_ENDPOINT,
  interpolateEndpointPath,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface PublicSitesResource {
  list(): Promise<readonly PublicSite[]>;
  preview(input: PreviewPublicSiteInput): Promise<PublicSiteScopePreview>;
  create(input: CreatePublicSiteInput): Promise<PublicSite>;
  update(siteId: PublicSiteId, input: UpdatePublicSiteInput): Promise<PublicSite>;
  delete(siteId: PublicSiteId): Promise<void>;
  exportZip(siteId: PublicSiteId): Promise<Uint8Array>;
  getPublic(slug: string): Promise<PublicSitePayload>;
  getPublicDoc(slug: string, docSlug: string): Promise<PublicSiteDocumentPayload>;
}

export function createPublicSitesResource(transport: InkadeHttpTransport): PublicSitesResource {
  return {
    async list() {
      const res = await transport.requestContract(GET_PUBLIC_SITES_ENDPOINT, {});
      return res.sites;
    },

    preview(input) {
      return transport.requestContract(POST_PUBLIC_SITE_PREVIEW_ENDPOINT, {
        body: input,
      });
    },

    async create(input) {
      const res = await transport.requestContract(POST_PUBLIC_SITES_ENDPOINT, {
        body: input,
      });
      return res.site;
    },

    async update(siteId, input) {
      const res = await transport.requestContract(PATCH_PUBLIC_SITE_ENDPOINT, {
        params: { id: siteId },
        body: input,
      });
      return res.site;
    },

    async delete(siteId) {
      await transport.requestContract(DELETE_PUBLIC_SITE_ENDPOINT, {
        params: { id: siteId },
      });
    },

    async exportZip(siteId) {
      const response = await transport.requestRaw(
        interpolateEndpointPath(GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT.path, { id: siteId }),
      );
      return new Uint8Array(await response.arrayBuffer());
    },

    getPublic(slug) {
      return transport.requestContract(GET_PUBLIC_SITE_ENDPOINT, {
        params: { slug },
      });
    },

    getPublicDoc(slug, docSlug) {
      return transport.requestContract(GET_PUBLIC_SITE_DOC_ENDPOINT, {
        params: { slug, docSlug },
      });
    },
  };
}
