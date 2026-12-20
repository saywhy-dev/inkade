import type { AuditBatchId, BatchRollbackConflict, EntityCommentId } from "@inkade/core";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import { stampDocumentConflictToken } from "./document-session-conflict.ts";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";

export function useDocumentReviewState() {
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [historyReviewOpen, setHistoryReviewOpen] = useState(false);
  const [pendingReviewCommentIds, setPendingReviewCommentIds] = useState<readonly EntityCommentId[]>([]);
  const [undoBatchConflict, setUndoBatchConflict] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);
  const [conflict, setConflictState] = useState<DocumentConflictState | null>(null);
  const conflictRef = useRef<DocumentConflictState | null>(null);
  const setConflict = useCallback<React.Dispatch<React.SetStateAction<DocumentConflictState | null>>>(
    (next) => {
      if (typeof next !== "function") {
        const stamped = next ? stampDocumentConflictToken(next, conflictRef.current) : null;
        conflictRef.current = stamped;
        setConflictState(stamped);
        return;
      }
      setConflictState((prev) => {
        const raw = next(prev);
        const resolved = raw ? stampDocumentConflictToken(raw, prev) : null;
        conflictRef.current = resolved;
        return resolved;
      });
    },
    [],
  );

  return {
    showAgentDiff,
    setShowAgentDiff,
    historyReviewOpen,
    setHistoryReviewOpen,
    pendingReviewCommentIds,
    setPendingReviewCommentIds,
    undoBatchConflict,
    setUndoBatchConflict,
    conflict,
    conflictRef,
    setConflict,
  };
}
