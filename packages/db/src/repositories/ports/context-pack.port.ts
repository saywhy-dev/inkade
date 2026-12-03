import type {
  ContextPack,
  ContextPackId,
  CreateContextPackInput,
  UpdateContextPackInput,
} from "@inkade/core";

export interface ContextPackRepo {
  listContextPacks(workspaceId: string): Promise<readonly ContextPack[]>;
  getContextPackById(
    workspaceId: string,
    packId: ContextPackId | string,
  ): Promise<ContextPack | null>;
  getContextPackBySlug(workspaceId: string, slug: string): Promise<ContextPack | null>;
  createContextPack(
    workspaceId: string,
    input: CreateContextPackInput & { readonly slug: string },
    options?: { readonly id?: string | undefined },
  ): Promise<ContextPack>;
  updateContextPack(
    workspaceId: string,
    packId: ContextPackId | string,
    input: UpdateContextPackInput,
  ): Promise<ContextPack>;
  deleteContextPack(workspaceId: string, packId: ContextPackId | string): Promise<void>;
}
