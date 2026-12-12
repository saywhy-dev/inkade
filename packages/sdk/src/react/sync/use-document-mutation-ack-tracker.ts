import type { DocumentId } from "@inkade/core";
import { useCallback, useMemo, useRef } from "react";
import {
  beginDocumentMutationAttempt,
  INITIAL_DOCUMENT_MUTATION_ACK_STATE,
  recordDocumentMutationAck,
  type DocumentMutationAck,
  type DocumentMutationAckState,
} from "./document-sync-status.ts";

export interface DocumentMutationAckTracker {
  /** Starts a new save attempt for `documentId` and returns its strictly increasing sequence. */
  beginAttempt(documentId: DocumentId): number;
  /** Records an acknowledgement; returns false when it is stale or superseded. */
  record(documentId: DocumentId, ack: DocumentMutationAck): boolean;
  get(documentId: DocumentId): DocumentMutationAckState;
}

/**
 * Per-document monotonic acknowledgement guard. Every save starts a new sequence, so an older
 * success/conflict receipt can never overwrite the state of a newer edit or a live conflict.
 */
export function useDocumentMutationAckTracker(): DocumentMutationAckTracker {
  const statesRef = useRef(new Map<string, DocumentMutationAckState>());

  const getState = useCallback(
    (documentId: DocumentId): DocumentMutationAckState =>
      statesRef.current.get(documentId) ?? INITIAL_DOCUMENT_MUTATION_ACK_STATE,
    [],
  );

  const beginAttempt = useCallback(
    (documentId: DocumentId): number => {
      const current = statesRef.current.get(documentId) ?? INITIAL_DOCUMENT_MUTATION_ACK_STATE;
      const next = beginDocumentMutationAttempt(current);
      statesRef.current.set(documentId, next.state);
      return next.sequence;
    },
    [],
  );

  const record = useCallback(
    (documentId: DocumentId, ack: DocumentMutationAck): boolean => {
      const current = statesRef.current.get(documentId) ?? INITIAL_DOCUMENT_MUTATION_ACK_STATE;
      const next = recordDocumentMutationAck(current, ack);
      if (next.accepted) statesRef.current.set(documentId, next.state);
      return next.accepted;
    },
    [],
  );

  return useMemo(() => ({ beginAttempt, record, get: getState }), [beginAttempt, getState, record]);
}
