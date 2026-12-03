import type { DocumentId, ShareLink, ShareLinkId } from "@inkade/core";

export interface CreateShareLinkRecordInput {
  readonly documentId: DocumentId;
  readonly token: string;
  readonly expiresAt?: string | null | undefined;
}

export interface ShareRepo {
  listShareLinks(workspaceId: string, documentId?: string): Promise<readonly ShareLink[]>;
  listActiveShareLinksByWorkspace(workspaceId: string): Promise<readonly ShareLink[]>;
  getShareLinkById(
    workspaceId: string,
    shareLinkId: ShareLinkId | string,
  ): Promise<ShareLink | null>;
  getShareLinkByToken(token: string): Promise<ShareLink | null>;
  createShareLink(
    workspaceId: string,
    input: CreateShareLinkRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<ShareLink>;
  revokeShareLink(
    workspaceId: string,
    shareLinkId: ShareLinkId | string,
  ): Promise<ShareLink>;
}
