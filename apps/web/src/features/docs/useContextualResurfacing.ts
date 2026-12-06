import {
  extractWikilinks,
  resolveDocumentDisplayTitle,
  type ContextualRelatedHit,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

export interface UseContextualResurfacingOptions {
  readonly enabled: boolean;
  readonly text: string;
  readonly title?: string | undefined;
  readonly currentDocId?: DocumentId | undefined;
  readonly workspaceDocs?: readonly DocumentSummary[] | undefined;
  readonly debounceMs?: number | undefined;
}

export interface ContextualResurfacingState {
  readonly hits: readonly ContextualRelatedHit[];
  readonly loading: boolean;
  readonly dismissHit: (docId: DocumentId) => void;
}

const MIN_TEXT_CHARS = 24;
const MIN_DELTA_CHARS = 20;

export function useContextualResurfacing({
  enabled,
  text,
  title,
  currentDocId,
  workspaceDocs = [],
  debounceMs = 1800,
}: UseContextualResurfacingOptions): ContextualResurfacingState {
  const client = useInkadeClient();
  const [rawHits, setRawHits] = useState<readonly ContextualRelatedHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<DocumentId>>(() => new Set());
  const lastQueriedTextRef = useRef("");
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setDismissedIds(new Set());
    setRawHits([]);
    lastQueriedTextRef.current = "";
  }, [currentDocId]);

  const linkedDocIds = useMemo(() => {
    if (!text) return [] as DocumentId[];
    const links = extractWikilinks(text);
    if (links.length === 0) return [] as DocumentId[];
    const ids: DocumentId[] = [];
    for (const link of links) {
      const matched = findWorkspaceDocByTarget(workspaceDocs, link.targetSlugOrTitle, (d) =>
        resolveDocumentDisplayTitle(d),
      );
      if (matched) ids.push(matched.id);
    }
    return [...new Set(ids)];
  }, [text, workspaceDocs]);

  const linkedDocIdsKey = linkedDocIds.join(",");
  const linkedDocIdsRef = useRef(linkedDocIds);
  useLayoutEffect(() => {
    linkedDocIdsRef.current = linkedDocIds;
  }, [linkedDocIds]);

  useEffect(() => {
    if (!enabled) {
      setRawHits([]);
      setLoading(false);
      return;
    }
    const trimmed = text.trim();
    if (trimmed.length < MIN_TEXT_CHARS) {
      setRawHits([]);
      return;
    }
    const prev = lastQueriedTextRef.current;
    if (prev && Math.abs(trimmed.length - prev.length) < MIN_DELTA_CHARS && trimmed.startsWith(prev.slice(0, 60))) {
      return;
    }

    const timer = window.setTimeout(() => {
      const seq = ++reqSeqRef.current;
      lastQueriedTextRef.current = trimmed;
      const currentLinked = linkedDocIdsRef.current;
      setLoading(true);
      void client.search
        .contextualRelated({
          text: trimmed.slice(-3000),
          ...(title?.trim() ? { title: title.trim() } : {}),
          ...(currentDocId ? { excludeDocumentId: currentDocId } : {}),
          ...(currentLinked.length > 0 ? { excludeLinkedIds: currentLinked } : {}),
          limit: 3,
        })
        .then((res) => {
          if (reqSeqRef.current !== seq) return;
          setRawHits(res.hits);
        })
        .catch(() => {
          if (reqSeqRef.current !== seq) return;
        })
        .finally(() => {
          if (reqSeqRef.current === seq) {
            setLoading(false);
          }
        });
    }, debounceMs);

    return () => window.clearTimeout(timer);
  }, [client.search, currentDocId, debounceMs, enabled, linkedDocIdsKey, text, title]);

  const dismissHit = useCallback((docId: DocumentId) => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(docId);
      return next;
    });
  }, []);

  const hits = useMemo(
    () => rawHits.filter((h) => !dismissedIds.has(h.documentId) && !linkedDocIds.includes(h.documentId)),
    [dismissedIds, linkedDocIds, rawHits],
  );

  return { hits, loading, dismissHit };
}
