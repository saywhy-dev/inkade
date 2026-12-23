import type {
  UpsertWorkspaceTagInput,
  WorkspaceTagEntry,
  WorkspaceTagImpactResponse,
} from "@inkade/core";
import {
  DELETE_TAG_ENDPOINT,
  GET_TAG_IMPACT_ENDPOINT,
  LIST_TAGS_ENDPOINT,
  UPDATE_TAG_ENDPOINT,
  type DeleteWorkspaceTagResponse as CoreDeleteWorkspaceTagResponse,
  type UpdateWorkspaceTagResponse as CoreUpdateWorkspaceTagResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type UpdateWorkspaceTagResponse = CoreUpdateWorkspaceTagResponse;

export type DeleteWorkspaceTagResponse = CoreDeleteWorkspaceTagResponse;

export interface TagsResource {
  list(): Promise<readonly WorkspaceTagEntry[]>;
  impact(tag: string): Promise<WorkspaceTagImpactResponse>;
  update(tag: string, input: UpsertWorkspaceTagInput): Promise<UpdateWorkspaceTagResponse>;
  delete(tag: string): Promise<DeleteWorkspaceTagResponse>;
}

export function createTagsResource(transport: InkadeHttpTransport): TagsResource {
  return {
    async list() {
      const res = await transport.requestContract(LIST_TAGS_ENDPOINT, {});
      return res.tags;
    },

    impact(tag) {
      return transport.requestContract(GET_TAG_IMPACT_ENDPOINT, {
        params: { tag },
      });
    },

    update(tag, input) {
      return transport.requestContract(UPDATE_TAG_ENDPOINT, {
        params: { tag },
        body: input,
      });
    },

    delete(tag) {
      return transport.requestContract(DELETE_TAG_ENDPOINT, {
        params: { tag },
      });
    },
  };
}
