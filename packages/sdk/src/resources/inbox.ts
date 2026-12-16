import type { InboxFeedQuery, InboxFeedResponse } from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface InboxResource {
  feed(query?: InboxFeedQuery): Promise<InboxFeedResponse>;
}

export function createInboxResource(transport: InkadeHttpTransport): InboxResource {
  return {
    feed(query = {}) {
      const search = buildQuery({
        limit: query.limit,
        cursor: query.cursor,
        includeRead: query.includeRead,
        kind: query.kind,
      });
      return transport.requestJson<InboxFeedResponse>(`/api/v1/inbox/feed${search}`);
    },
  };
}
