import type { UpsertWorkspaceTagInput, WorkspaceTagEntry } from "@inkade/core";
import {
  deleteTagEndpoint,
  listTagsEndpoint,
  updateTagEndpoint,
  type DeleteWorkspaceTagResponse as CoreDeleteWorkspaceTagResponse,
  type UpdateWorkspaceTagResponse as CoreUpdateWorkspaceTagResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type UpdateWorkspaceTagResponse = CoreUpdateWorkspaceTagResponse;

export type DeleteWorkspaceTagResponse = CoreDeleteWorkspaceTagResponse;

export interface TagsResource {
  list(): Promise<readonly WorkspaceTagEntry[]>;
  update(tag: string, input: UpsertWorkspaceTagInput): Promise<UpdateWorkspaceTagResponse>;
  delete(tag: string): Promise<DeleteWorkspaceTagResponse>;
}

export function createTagsResource(transport: InkadeHttpTransport): TagsResource {
  return {
    async list() {
      const res = await transport.requestContract(listTagsEndpoint, {});
      return res.tags;
    },

    update(tag, input) {
      return transport.requestContract(updateTagEndpoint, {
        params: { tag },
        body: input,
      });
    },

    delete(tag) {
      return transport.requestContract(deleteTagEndpoint, {
        params: { tag },
      });
    },
  };
}
