import { ACTOR_TYPES, asRevisionId, type DocumentId, type DocumentRecord, type DocumentRevision } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeRevisionDiff } from "@inkade/client-runtime";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSectionChangeStats } from "./section-change-model.ts";

export interface HistoryReviewSelection {
  readonly fromVersion: number;
  readonly toVersion: number;
}

/** Stable empty array — never allocate `[]` during render (would re-trigger selection effects). */
const EMPTY_REVISIONS: readonly DocumentRevision[] = [];
const REVISIONS_PAGE_SIZE = 50;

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
  const client = useInkadeClient();
  const revisionsQuery = useQuery({
    queryKey: documentId
      ? ([...inkadeQueryKeys.revisions(documentId, { limit: REVISIONS_PAGE_SIZE }), "page"] as const)
      : ([...inkadeQueryKeys.revisionsPrefix(), "page", null] as const),
    enabled: Boolean(documentId),
    queryFn: () => {
      if (!documentId) {
        return Promise.reject(new Error("documentId is required"));
      }
      return client.documents.listRevisionsPage(documentId, { limit: REVISIONS_PAGE_SIZE });
    },
  });
  const firstPageRevisions = revisionsQuery.data?.revisions ?? EMPTY_REVISIONS;
  const [olderPages, setOlderPages] = useState<readonly DocumentRevision[]>([]);
  const [loadingMoreRevisions, setLoadingMoreRevisions] = useState(false);
  const [hasMoreFromServer, setHasMoreFromServer] = useState<boolean | null>(null);
  const [nextCursorOverride, setNextCursorOverride] = useState<string | null | undefined>(undefined);
  const currentVersion = doc?.version ?? 1;

  useEffect(() => {
    setOlderPages(EMPTY_REVISIONS);
    setLoadingMoreRevisions(false);
    setHasMoreFromServer(null);
    setNextCursorOverride(undefined);
  }, [documentId]);

  const rawRevisions = useMemo(() => {
    if (olderPages.length === 0) return firstPageRevisions;
    const seen = new Set(firstPageRevisions.map((rev) => rev.version));
    const merged = [...firstPageRevisions];
    for (const rev of olderPages) {
      if (!seen.has(rev.version)) {
        seen.add(rev.version);
        merged.push(rev);
      }
    }
    return merged.sort((a, b) => b.version - a.version);
  }, [firstPageRevisions, olderPages]);

  const hasSyntheticCurrent = Boolean(
    doc && documentId && !rawRevisions.some((rev) => rev.version === doc.version),
  );
  const revisions = useMemo(() => {
    if (!doc || !documentId || !hasSyntheticCurrent) return rawRevisions;
    const syntheticCurrent: DocumentRevision = {
      id: asRevisionId(`rev_current_${doc.id}_${doc.version}`),
      documentId: doc.id,
      version: doc.version,
      contentMarkdown: doc.contentMarkdown,
      changeSummary: null,
      actorType: doc.lastEditedByType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
      actorId: null,
      createdAt: doc.updatedAt,
      batchId: null,
    };
    return [syntheticCurrent, ...rawRevisions];
  }, [doc, documentId, hasSyntheticCurrent, rawRevisions]);

  const hasMoreRevisions =
    hasMoreFromServer !== null ? hasMoreFromServer : (revisionsQuery.data?.hasMore ?? false);
  const effectiveNextCursor =
    nextCursorOverride !== undefined ? nextCursorOverride : (revisionsQuery.data?.nextCursor ?? null);

  const loadMoreRevisions = useCallback(async (): Promise<void> => {
    if (!documentId || loadingMoreRevisions || !hasMoreRevisions || !effectiveNextCursor) return;
    setLoadingMoreRevisions(true);
    try {
      const page = await client.documents.listRevisionsPage(documentId, {
        limit: REVISIONS_PAGE_SIZE,
        cursor: effectiveNextCursor,
      });
      setOlderPages((prev) => {
        const seen = new Set(prev.map((r) => r.version));
        const additions = page.revisions.filter((r) => !seen.has(r.version));
        return additions.length > 0 ? [...prev, ...additions] : prev;
      });
      setNextCursorOverride(page.nextCursor);
      setHasMoreFromServer(page.hasMore);
    } finally {
      setLoadingMoreRevisions(false);
    }
  }, [client.documents, documentId, effectiveNextCursor, hasMoreRevisions, loadingMoreRevisions]);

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
    if (!documentId || revisionsQuery.isPending || revisions.length === 0) return;
    if (initializedDocRef.current === documentId) return;
    initializedDocRef.current = documentId;
    initializeSelection(revisions, currentVersion, null);
  }, [currentVersion, documentId, initializeSelection, revisions, revisionsQuery.isPending]);

  useEffect(() => {
    if (!request || !documentId || request.documentId !== documentId) return;
    if (handledSeq === request.seq) return;
    // Cold loads have no revision rows yet — consuming the request here would drop the requested
    // version and permanently fall back to an empty/default selection. Wait for the query to settle.
    if (revisionsQuery.isPending) return;
    // A terminal failure must still consume the request; otherwise `requestPending` stays true
    // forever and the review surface is stuck on its loading skeleton.
    if (revisionsQuery.isError) {
      setHandledSeq(request.seq);
      clearRequest();
      return;
    }
    if (rawRevisions.length === 0 && !revisionsQuery.isSuccess) return;
    setHandledSeq(request.seq);
    initializeSelection(revisions, currentVersion, request.version);
    clearRequest();
  }, [
    clearRequest,
    currentVersion,
    documentId,
    handledSeq,
    initializeSelection,
    rawRevisions.length,
    request,
    revisions,
    revisionsQuery.isError,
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
    revisionsError: revisionsQuery.isError,
    requestPending,
    hasMoreRevisions,
    loadingMoreRevisions,
    loadMoreRevisions,
    currentVersion,
    isSyntheticCurrentTo: Boolean(doc && hasSyntheticCurrent && selection.toVersion === doc.version),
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
