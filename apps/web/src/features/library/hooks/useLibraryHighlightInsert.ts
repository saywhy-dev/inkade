import {
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  extractToc,
  type DocumentId,
  type DocumentSummary,
  type EntityCommentListItem,
  type SpaceId,
  PATCH_MODES,
} from "@inkade/core";
import { invalidateDocumentRevisionCaches } from "../../../lib/query-invalidation.ts";
import { formatCommentsSourcedMarkdown } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeDocuments } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { createSubmissionDedupe } from "../../../lib/submission-dedupe.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";

const libraryInsertDedupe = createSubmissionDedupe({ cooldownMs: 5_000 });

export function useLibraryHighlightInsert(options: {
  readonly selectedItems: readonly EntityCommentListItem[];
  readonly onInserted?: (() => void) | undefined;
  readonly canWrite?: boolean | undefined;
  readonly writableSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
}) {
  const { selectedItems, onInserted, canWrite = true, writableSpaceIds = null } = options;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [targetDocId, setTargetDocId] = useState<DocumentId | null>(null);
  const [searchText, setSearchText] = useState("");
  const [insertingKey, setInsertingKey] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const docsQuery = useInkadeDocuments({ limit: 300 }, { enabled: open && canWrite });
  const targetDocs = useMemo<readonly DocumentSummary[]>(() => {
    if (!canWrite) return [];
    const needle = searchText.trim().toLowerCase();
    return (docsQuery.data ?? []).filter((doc) => {
      if (doc.kind !== DOCUMENT_KINDS.byKey.Article || doc.trashedAt !== null || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
        return false;
      }
      if (writableSpaceIds && !writableSpaceIds.has(doc.spaceId)) return false;
      if (!needle) return true;
      return doc.title.toLowerCase().includes(needle);
    });
  }, [canWrite, docsQuery.data, searchText, writableSpaceIds]);

  const openDialog = useCallback(() => {
    if (!canWrite) return;
    requestIdRef.current += 1;
    setOpen(true);
  }, [canWrite]);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    requestIdRef.current += 1;
    setOpen(nextOpen);
    if (!nextOpen) {
      setTargetDocId(null);
      setSearchText("");
      setInsertingKey(null);
    }
  }, []);

  const handleInsert = useCallback(async () => {
    if (!canWrite || !targetDocId || selectedItems.length === 0) return;
    const sortedIds = selectedItems.map((item) => item.id).sort();
    const dedupeKey = `${targetDocId}:${sortedIds.join(",")}`;
    if (libraryInsertDedupe.isPending(dedupeKey)) return;
    const requestId = requestIdRef.current;
    setInsertingKey(dedupeKey);
    try {
      const markdown = formatCommentsSourcedMarkdown({
        items: selectedItems.map((item) => ({ comment: item, targetTitle: item.targetTitle })),
      });
      const result = await libraryInsertDedupe.run(dedupeKey, async () => {
        // Authoritative pre-write read for direct REST RMW; replicaStore may lag until SSE pull.
        const target = await client.documents.get(targetDocId);
        const toc = extractToc(target.contentMarkdown);
        const lastSection = toc.at(-1);
        const headingPath = lastSection
          ? [...lastSection.path]
          : [t("library.highlightsInsertSectionHeading")];
        const updated = await client.documents.patchSection(targetDocId, {
          headingPath,
          mode: PATCH_MODES.byKey.Append,
          markdown,
          expectedVersion: target.version,
          ...(lastSection ? {} : { createIfMissing: true }),
          changeSummary: t("library.highlightsInsertChangeSummary", {
            count: selectedItems.length,
          }),
        });
        queryClient.setQueryData(inkadeQueryKeys.document(targetDocId), updated);
        void invalidateDocumentRevisionCaches(queryClient, {
          documentId: targetDocId,
          includeDocument: false,
          includeDocuments: true,
        });
        return updated;
      });
      if (requestIdRef.current !== requestId) return;
      if (result.status === "duplicate") {
        inkadeNotifier.info(t("library.highlightsInsertDuplicateToast"));
        return;
      }
      inkadeNotifier.success(
        t("library.highlightsInsertedToast", {
          count: selectedItems.length,
          title: result.value.title,
        }),
      );
      handleOpenChange(false);
      onInserted?.();
    } catch (err) {
      if (requestIdRef.current === requestId) {
        inkadeNotifier.error(t("library.highlightsInsertFailed"), err);
      }
    } finally {
      setInsertingKey((prev) => (prev === dedupeKey ? null : prev));
    }
  }, [canWrite, client, handleOpenChange, onInserted, queryClient, selectedItems, t, targetDocId]);

  return {
    open,
    openDialog,
    handleOpenChange,
    targetDocId,
    setTargetDocId,
    searchText,
    setSearchText,
    targetDocs,
    docsPending: docsQuery.isPending,
    inserting: insertingKey !== null,
    handleInsert,
  };
}
