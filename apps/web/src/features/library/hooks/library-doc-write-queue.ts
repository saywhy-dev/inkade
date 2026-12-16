import type { DocumentId } from "@inkade/core";

const writeTails = new Map<string, Promise<void>>();
const latestTickets = new Map<string, number>();
let nextTicket = 0;

export interface QueuedLibraryWriteContext {
  readonly isLatestQueuedWrite: () => boolean;
}

/**
 * Serialises whole-value inline writes per document. Library cells send the complete
 * `properties`/`tags` value, so two in-flight writes for the same row could otherwise reach the
 * server out of order and persist the older snapshot.
 */
export function enqueueLibraryDocumentWrite<T>(
  docId: DocumentId,
  task: (context: QueuedLibraryWriteContext) => Promise<T>,
): Promise<T> {
  nextTicket += 1;
  const ticket = nextTicket;
  latestTickets.set(docId, ticket);
  const context: QueuedLibraryWriteContext = {
    isLatestQueuedWrite: () => latestTickets.get(docId) === ticket,
  };
  const previous = writeTails.get(docId) ?? Promise.resolve();
  const run = previous.then(
    () => task(context),
    () => task(context),
  );
  const tail = run.then(
    () => {
      if (writeTails.get(docId) === tail) writeTails.delete(docId);
      if (latestTickets.get(docId) === ticket) latestTickets.delete(docId);
    },
    () => {
      if (writeTails.get(docId) === tail) writeTails.delete(docId);
      if (latestTickets.get(docId) === ticket) latestTickets.delete(docId);
    },
  );
  writeTails.set(docId, tail);
  return run;
}
