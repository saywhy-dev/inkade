import type { DocumentId } from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface SyncTicketResponse {
  readonly ticket: string;
  readonly expiresAt: string;
}

export interface RealtimeResource {
  requestSyncTicket(docId: DocumentId): Promise<SyncTicketResponse>;
}

export function createRealtimeResource(transport: InkadeHttpTransport): RealtimeResource {
  return {
    requestSyncTicket: (docId) =>
      transport.requestJson<SyncTicketResponse>(
        `/api/v1/sync/${encodeURIComponent(docId)}/ticket`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      ),
  };
}
