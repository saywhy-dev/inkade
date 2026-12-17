import type { InboxFeedResponse } from "@inkade/core";
import { INBOX_FEED_ENDPOINT, type InboxFeedClientQuery } from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface InboxResource {
  feed(query?: InboxFeedClientQuery): Promise<InboxFeedResponse>;
}

export function createInboxResource(transport: InkadeHttpTransport): InboxResource {
  return {
    feed(query = {}) {
      return transport.requestContract(INBOX_FEED_ENDPOINT, { query });
    },
  };
}
