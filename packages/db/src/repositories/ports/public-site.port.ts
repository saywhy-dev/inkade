import type {
  CreatePublicSiteInput,
  PublicSite,
  PublicSiteId,
  UpdatePublicSiteInput,
  WorkspaceId,
} from "@inkade/core";

export interface CreatePublicSiteRecordInput extends CreatePublicSiteInput {
  readonly slug: string;
}

export interface PublicSiteRepo {
  listPublicSites(workspaceId: string): Promise<readonly PublicSite[]>;
  getPublicSiteById(
    workspaceId: WorkspaceId,
    siteId: PublicSiteId,
  ): Promise<PublicSite | null>;
  getPublicSiteBySlug(slug: string): Promise<PublicSite | null>;
  createPublicSite(
    workspaceId: WorkspaceId,
    input: CreatePublicSiteRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<PublicSite>;
  updatePublicSite(
    workspaceId: WorkspaceId,
    siteId: PublicSiteId,
    input: UpdatePublicSiteInput,
  ): Promise<PublicSite>;
  deletePublicSite(workspaceId: WorkspaceId, siteId: PublicSiteId): Promise<void>;
}
