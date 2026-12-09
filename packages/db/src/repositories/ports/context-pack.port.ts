import type {
  ContextPack,
  ContextPackId,
  CreateContextPackInput,
  UpdateContextPackInput,
  WorkspaceId,
} from "@inkade/core";

export interface ContextPackRepo {
  listContextPacks(workspaceId: string): Promise<readonly ContextPack[]>;
  getContextPackById(
    workspaceId: WorkspaceId,
    packId: ContextPackId | string,
  ): Promise<ContextPack | null>;
  getContextPackBySlug(workspaceId: WorkspaceId, slug: string): Promise<ContextPack | null>;
  createContextPack(
    workspaceId: WorkspaceId,
    input: CreateContextPackInput & { readonly slug: string },
    options?: { readonly id?: string | undefined },
  ): Promise<ContextPack>;
  updateContextPack(
    workspaceId: WorkspaceId,
    packId: ContextPackId | string,
    input: UpdateContextPackInput,
  ): Promise<ContextPack>;
  deleteContextPack(workspaceId: WorkspaceId, packId: ContextPackId | string): Promise<void>;
}
