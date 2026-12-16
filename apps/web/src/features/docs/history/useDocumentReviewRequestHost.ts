import type { DocumentId } from "@inkade/core";
import { useCallback, useEffect, useState } from "react";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";

export interface DocumentReviewRequestSnapshot {
  readonly documentId: DocumentId;
  readonly version: number;
  readonly seq: number;
}

export interface DocumentReviewRequestHostState {
  readonly open: boolean;
  readonly request: DocumentReviewRequestSnapshot | null;
  readonly clearRequest: () => void;
  readonly close: () => void;
}

/**
 * Connects one document host to the global "open history review" request queue.
 *
 * The request survives while the host document is still loading, opens review when the host
 * matches, clears stale requests on document switch/unmount, and keeps the review surface open
 * after the request itself is consumed (while the selection lives in `useHistoryReviewState`).
 * Open state is keyed to the document id so a switch can never flash the previous document's
 * review surface before effects run.
 */
export function useDocumentReviewRequestHost(
  documentId: DocumentId | null | undefined,
  options?: { readonly enabled?: boolean | undefined },
): DocumentReviewRequestHostState {
  const enabled = options?.enabled ?? true;
  const request = useWorkspaceShellStore((s) => s.documentReviewRequest);
  const clearRequest = useWorkspaceShellStore((s) => s.clearDocumentReviewRequest);
  const [openDocumentId, setOpenDocumentId] = useState<DocumentId | null>(null);

  useEffect(() => {
    setOpenDocumentId(null);
    if (!documentId) return;
    return () => {
      const pending = useWorkspaceShellStore.getState().documentReviewRequest;
      if (pending?.documentId === documentId) {
        useWorkspaceShellStore.getState().clearDocumentReviewRequest();
      }
    };
  }, [documentId]);

  useEffect(() => {
    if (!enabled || !documentId || !request) return;
    // Multiple hosts (e.g. main split detail + side peek) can be enabled at once. A host watching
    // a different document must ignore the request instead of clearing it out from under the host
    // that owns the request. Stale requests are cleaned up by the matched host's switch/unmount
    // effect cleanup above.
    if (request.documentId === documentId) {
      setOpenDocumentId(documentId);
    }
  }, [documentId, enabled, request]);

  const close = useCallback(() => {
    setOpenDocumentId(null);
    if (!documentId) return;
    const pending = useWorkspaceShellStore.getState().documentReviewRequest;
    if (pending?.documentId === documentId) clearRequest();
  }, [clearRequest, documentId]);

  const matchingRequest =
    request && documentId && request.documentId === documentId ? request : null;
  const open = Boolean(documentId && openDocumentId === documentId);

  return { open, request: matchingRequest, clearRequest, close };
}
