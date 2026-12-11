import type { AuditBatchId, BatchRollbackConflict, EntityCommentId } from "@inkade/core";
import { useState } from "react";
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
  const [conflict, setConflict] = useState<DocumentConflictState | null>(null);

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
    setConflict,
  };
}
