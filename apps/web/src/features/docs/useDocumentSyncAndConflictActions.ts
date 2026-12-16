import type { DocumentId } from "@inkade/core";
import type { DocumentAutosaveStatus, DocumentMutationAckTracker } from "@inkade/sdk/react";
import {
  useDocumentMutationAckTracker,
  useDocumentSyncStatus,
  type DocumentSyncStatusSnapshot,
} from "@inkade/sdk/react";
import { useEffect, useMemo, useRef } from "react";
import { useOptionalWebSyncContext } from "../sync/index.ts";

export interface DocumentSyncAndConflictActions {
  readonly documentSync: DocumentSyncStatusSnapshot;
  readonly hasSyncConflictRef: React.MutableRefObject<boolean>;
  readonly mutationAck: DocumentMutationAckTracker;
  readonly openDocumentConflict: () => void;
}

/**
 * Builds the document-scoped sync state once per document page and wires the header's
 * "open local draft / resolve conflict" action to the focused outbox conflict (or the 409 banner).
 */
export function useDocumentSyncAndConflictActions(options: {
  readonly documentId: DocumentId | undefined;
  readonly isDirty: boolean;
  readonly autosaveStatus: DocumentAutosaveStatus;
  readonly hasConflict: boolean;
}): DocumentSyncAndConflictActions {
  const mutationAck = useDocumentMutationAckTracker();
  const documentSync = useDocumentSyncStatus({
    documentId: options.documentId,
    isDirty: options.isDirty,
    autosaveStatus: options.autosaveStatus,
    hasConflict: options.hasConflict,
    mutationAck,
  });
  const hasSyncConflictRef = useRef(false);
  useEffect(() => {
    hasSyncConflictRef.current = documentSync.status === "conflict";
  }, [documentSync.status]);
  const webSync = useOptionalWebSyncContext();
  const openDocumentConflict = useMemo(
    () => (): void => {
      if (documentSync.conflictMutationId && webSync) {
        webSync.openConflictMutation(documentSync.conflictMutationId);
        return;
      }
      const banner = globalThis.document?.querySelector<HTMLElement>('[data-testid="document-conflict-banner"]');
      banner?.scrollIntoView?.({ block: "center" });
    },
    [documentSync.conflictMutationId, webSync],
  );
  return { documentSync, hasSyncConflictRef, mutationAck, openDocumentConflict };
}
