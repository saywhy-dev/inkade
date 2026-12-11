import type { UpsertWorkspaceTagInput, WorkspaceTagEntry } from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface UpdateWorkspaceTagResponse {
  readonly tag: WorkspaceTagEntry;
  readonly renamedFrom?: string | undefined;
  readonly affectedDocumentCount?: number | undefined;
}

export interface DeleteWorkspaceTagResponse {
  readonly deleted: boolean;
  readonly tag: string;
  readonly affectedDocumentCount: number;
}

export interface TagsResource {
  list(): Promise<readonly WorkspaceTagEntry[]>;
  update(tag: string, input: UpsertWorkspaceTagInput): Promise<UpdateWorkspaceTagResponse>;
  delete(tag: string): Promise<DeleteWorkspaceTagResponse>;
}

export function createTagsResource(transport: InkadeHttpTransport): TagsResource {
  return {
    async list() {
      const res = await transport.requestJson<{ readonly tags: readonly WorkspaceTagEntry[] }>(
        "/api/v1/tags",
      );
      return res.tags;
    },

    update(tag, input) {
      return transport.requestJson<UpdateWorkspaceTagResponse>(
        `/api/v1/tags/${encodeURIComponent(tag)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
    },

    delete(tag) {
      return transport.requestJson<DeleteWorkspaceTagResponse>(
        `/api/v1/tags/${encodeURIComponent(tag)}`,
        { method: "DELETE" },
      );
    },
  };
}
