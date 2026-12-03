import type {
  CreatePublicSiteInput,
  PublicSite,
  PublicSiteId,
  UpdatePublicSiteInput,
} from "@inkade/core";

export interface CreatePublicSiteRecordInput extends CreatePublicSiteInput {
  readonly slug: string;
}

export interface PublicSiteRepo {
  listPublicSites(workspaceId: string): Promise<readonly PublicSite[]>;
  getPublicSiteById(
    workspaceId: string,
    siteId: PublicSiteId | string,
  ): Promise<PublicSite | null>;
  getPublicSiteBySlug(slug: string): Promise<PublicSite | null>;
  createPublicSite(
    workspaceId: string,
    input: CreatePublicSiteRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<PublicSite>;
  updatePublicSite(
    workspaceId: string,
    siteId: PublicSiteId | string,
    input: UpdatePublicSiteInput,
  ): Promise<PublicSite>;
  deletePublicSite(workspaceId: string, siteId: PublicSiteId | string): Promise<void>;
}
