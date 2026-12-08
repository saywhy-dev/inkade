import type { AuditBatchId, BatchRollbackConflict, HighlightId } from "@inkade/core";
import { useState } from "react";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";

export function useDocumentReviewState() {
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [reviewMode, setReviewMode] = useState<"inline" | "diff">("inline");
  const [pendingReviewHighlightIds, setPendingReviewHighlightIds] = useState<readonly HighlightId[]>([]);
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
    pendingReviewHighlightIds,
    setPendingReviewHighlightIds,
    undoBatchConflict,
    setUndoBatchConflict,
    quietSessionDocKey,
    setQuietSessionDocKey,
    conflict,
    setConflict,
  };
}
