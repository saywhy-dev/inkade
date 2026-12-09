import type { DocumentId } from "@inkade/core";

const writeTails = new Map<string, Promise<void>>();

/**
 * Serialises whole-value inline writes per document. Library cells send the complete
 * `properties`/`tags` value, so two in-flight writes for the same row could otherwise reach the
 * server out of order and persist the older snapshot.
 */
export function enqueueLibraryDocumentWrite<T>(
  docId: DocumentId,
  task: () => Promise<T>,
): Promise<T> {
  const previous = writeTails.get(docId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => {
      if (writeTails.get(docId) === tail) writeTails.delete(docId);
    },
    () => {
      if (writeTails.get(docId) === tail) writeTails.delete(docId);
    },
  );
  writeTails.set(docId, tail);
  return run;
}
