import type { DocumentId, DocumentRecord, DocumentRevision } from "@inkade/core";
import { useInkadeRevisions, useInkadeRevisionDiff } from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSectionChangeStats } from "./section-change-model.ts";

export interface HistoryReviewSelection {
  readonly fromVersion: number;
  readonly toVersion: number;
}

/** Stable empty array — never allocate `[]` during render (would re-trigger selection effects). */
const EMPTY_REVISIONS: readonly DocumentRevision[] = [];

/** Value-equal short circuit so a no-op selection update cannot schedule another render. */
function nextSelection(prev: HistoryReviewSelection, from: number, to: number): HistoryReviewSelection {
  return prev.fromVersion === from && prev.toVersion === to ? prev : { fromVersion: from, toVersion: to };
}

/** Selects the previous revision before `anchorVersion` (or before current when omitted). */
function resolvePreviousVersion(
  revisions: readonly DocumentRevision[],
  anchorVersion: number,
): number {
  const earlier = revisions.filter((rev) => rev.version < anchorVersion);
  if (earlier.length > 0) return Math.max(...earlier.map((rev) => rev.version));
  return anchorVersion;
}

/**
 * Owns arbitrary `fromVersion vs toVersion` selection for the main-canvas review surface. Both
 * versions are bound to the backend `fromVersion/toVersion` revision-diff query, so any A/B pair
 * (e.g. v3 vs v7) is a real server-side comparison — not a "vN vs current" shortcut.
 */
export function useHistoryReviewState(
  doc: DocumentRecord | null,
  documentId: DocumentId | null,
  request: { readonly documentId: DocumentId; readonly version: number; readonly seq: number } | null,
  clearRequest: () => void,
) {
  const revisionsQuery = useInkadeRevisions(documentId ?? undefined);
  const revisions = revisionsQuery.data ?? EMPTY_REVISIONS;
  const currentVersion = doc?.version ?? 1;

  const [selection, setSelection] = useState<HistoryReviewSelection>({
    fromVersion: Math.max(1, currentVersion - 1),
    toVersion: currentVersion,
  });
  const [handledSeq, setHandledSeq] = useState<number | null>(null);
  const initializedDocRef = useRef<DocumentId | null>(null);

  const initializeSelection = useCallback((
    targetRevisions: readonly DocumentRevision[],
    targetCurrent: number,
    focusVersion: number | null,
  ): void => {
    const to = focusVersion ?? targetCurrent;
    const from = resolvePreviousVersion(targetRevisions, to);
    setSelection((prev) => nextSelection(prev, from, to));
  }, []);

  useEffect(() => {
    if (!documentId || revisions.length === 0) return;
    if (initializedDocRef.current === documentId) return;
    initializedDocRef.current = documentId;
    initializeSelection(revisions, currentVersion, null);
  }, [currentVersion, documentId, initializeSelection, revisions]);

  useEffect(() => {
    if (!request || !documentId || request.documentId !== documentId) return;
    if (handledSeq === request.seq) return;
    // Cold loads have no revision rows yet — consuming the request here would drop the requested
    // version and permanently fall back to an empty/default selection. Wait for the query to settle.
    if (revisionsQuery.isPending) return;
    if (revisions.length === 0 && !revisionsQuery.isSuccess) return;
    setHandledSeq(request.seq);
    initializeSelection(revisions, currentVersion, request.version);
    clearRequest();
  }, [
    clearRequest,
    currentVersion,
    documentId,
    handledSeq,
    initializeSelection,
    request,
    revisions,
    revisionsQuery.isPending,
    revisionsQuery.isSuccess,
  ]);

  const requestForDocument =
    request !== null && documentId !== null && request.documentId === documentId ? request : null;
  const requestPending =
    requestForDocument !== null && handledSeq !== requestForDocument.seq;

  const fromRevision = useMemo(
    () => revisions.find((rev) => rev.version === selection.fromVersion) ?? null,
    [revisions, selection.fromVersion],
  );
  const toRevision = useMemo(
    () => revisions.find((rev) => rev.version === selection.toVersion) ?? null,
    [revisions, selection.toVersion],
  );

  const diffQuery = useInkadeRevisionDiff(
    documentId ?? undefined,
    selection.fromVersion,
    selection.toVersion,
    {
      enabled:
        Boolean(documentId) &&
        !revisionsQuery.isPending &&
        selection.fromVersion !== selection.toVersion,
    },
  );

  const sectionModel = useMemo(() => {
    const oldMarkdown = fromRevision?.contentMarkdown ?? "";
    const newMarkdown = toRevision?.contentMarkdown ?? "";
    return buildSectionChangeStats(oldMarkdown, newMarkdown);
  }, [fromRevision, toRevision]);

  const setFromVersion = useCallback((version: number): void => {
    setSelection((prev) => nextSelection(
      prev,
      version,
      prev.toVersion === version ? Math.max(1, version - 1) : prev.toVersion,
    ));
  }, []);

  const setToVersion = useCallback((version: number): void => {
    setSelection((prev) => nextSelection(
      prev,
      prev.fromVersion === version ? Math.max(1, version - 1) : prev.fromVersion,
      version,
    ));
  }, []);

  const compareWithCurrent = useCallback((): void => {
    const from = resolvePreviousVersion(revisions, currentVersion);
    setSelection((prev) => nextSelection(prev, from, currentVersion));
  }, [currentVersion, revisions]);

  return {
    revisions,
    revisionsPending: revisionsQuery.isPending,
    requestPending,
    currentVersion,
    selection,
    fromRevision,
    toRevision,
    diffQuery,
    sectionModel,
    setFromVersion,
    setToVersion,
    compareWithCurrent,
  };
}
