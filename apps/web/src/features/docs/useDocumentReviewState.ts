import type { AuditBatchId, BatchRollbackConflict, EntityCommentId } from "@inkade/core";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";

export function useDocumentReviewState() {
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [reviewMode, setReviewMode] = useState<"inline" | "diff">("inline");
  const [pendingReviewCommentIds, setPendingReviewCommentIds] = useState<readonly EntityCommentId[]>([]);
  const [undoBatchConflict, setUndoBatchConflict] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);
  const [quietSessionDocKey, setQuietSessionDocKey] = useState<string | null>(null);
  const [conflict, setConflictState] = useState<DocumentConflictState | null>(null);
  const conflictRef = useRef<DocumentConflictState | null>(null);
  const setConflict = useCallback<React.Dispatch<React.SetStateAction<DocumentConflictState | null>>>(
    (next) => {
      if (typeof next !== "function") {
        conflictRef.current = next;
        setConflictState(next);
        return;
      }
      setConflictState((prev) => {
        const resolved = next(prev);
        conflictRef.current = resolved;
        return resolved;
      });
    },
    [],
  );

  return {
    showAgentDiff,
    setShowAgentDiff,
    reviewMode,
    setReviewMode,
    pendingReviewCommentIds,
    setPendingReviewCommentIds,
    undoBatchConflict,
    setUndoBatchConflict,
    quietSessionDocKey,
    setQuietSessionDocKey,
    conflict,
    conflictRef,
    setConflict,
  };
}
