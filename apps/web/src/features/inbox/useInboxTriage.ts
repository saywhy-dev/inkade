import {
  asSpaceId,
  type AdeThreadBinding,
  type AgentApprovalDecision,
  type AgentSteeringMode,
  type AuditBatchId,
  type BatchRollbackConflict,
  type BriefingJobId,
  type BriefingRunId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  extractSourceDomain,
  inboxTabSchema,
  renderOutlineNodesToMarkdown,
  type SpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import {
  buildUnifiedInboxEntries,
  type InboxBatchDigestMetadata,
  type UnifiedInboxEntry,
} from "./inbox-engine.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAuditBatches,
  useInkadeBriefingRuns,
  useInkadeWhoami,
  useInkadeClient,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeRevisions,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener, useMediaQuery } from "usehooks-ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import {
  setBindingInboxSnooze,
  setBindingInboxUnread,
  useInboxLocalState,
} from "./inbox-local-state.ts";
import { useResolvedColorScheme, useUserPreferences } from "../shell/preferences-store.ts";
import {
  isEditableEventTarget,
  isImeEvent,
  isTextEditableEventTarget,
} from "../shell/shortcuts.ts";
import {
  formatSnoozeUntilShort,
  getInboxItemSubtitle,
  type InboxFilterTab,
  type InboxViewProps,
} from "./types.ts";

export function useInboxTriage({
  shareTarget,
  readonly: readonlyProp,
  initialTab,
  initialQuery,
  initialItemId,
  urlState,
  onUrlStateChange,
  onClearShareTarget,
  scrollToIndexRef,
}: InboxViewProps & {
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const notifier = inkadeNotifier;
  const environment = useShellEnvironment();
  const isReadOnly = readonlyProp ?? environment.readonly ?? false;
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const queryClient = useQueryClient();
  const { preferences } = useUserPreferences();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const inboxLocalState = useInboxLocalState();
  const todayStr = getTodayDailyDate();

  const isUrlControlled = Boolean(onUrlStateChange);
  const effectiveUrlQuery = urlState?.q ?? initialQuery;
  const effectiveUrlItemId = urlState?.item ?? initialItemId;
  const parsedRequestedTab = inboxTabSchema.safeParse(urlState?.tab ?? initialTab);
  const explicitRequestedTab = parsedRequestedTab.success ? parsedRequestedTab.data : undefined;
  const [sessionSelectedTab, setSessionSelectedTab] = useState<InboxFilterTab | null>(null);

  const [localFilterText, setLocalFilterText] = useState<string>(() => effectiveUrlQuery ?? "");
  const filterText = isUrlControlled ? (effectiveUrlQuery ?? "") : localFilterText;
  const [exitingItemIds, setExitingItemIds] = useState<ReadonlySet<string>>(() => new Set());
  const [localSelectedItemId, setLocalSelectedItemId] = useState<string | null>(
    () => effectiveUrlItemId ?? null,
  );
  const selectedItemId = isUrlControlled
    ? (effectiveUrlItemId ?? localSelectedItemId)
    : localSelectedItemId;
  const setSelectedItemId = useCallback(
    (itemId: string | null) => {
      setLocalSelectedItemId(itemId);
      if (isUrlControlled && urlState?.item !== undefined) {
        onUrlStateChange?.({ item: itemId ?? undefined });
      }
    },
    [isUrlControlled, onUrlStateChange, urlState?.item],
  );
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [snoozePopoverOpen, setSnoozePopoverOpen] = useState(false);
  const [customSnoozeDate, setCustomSnoozeDate] = useState(todayStr);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(
    () => new Set(),
  );
  const [steeringDraftById, setSteeringDraftById] = useState<
    Readonly<Record<ThreadBindingId, string>>
  >({});
  const [steeringModeById, setSteeringModeById] = useState<
    Readonly<Record<ThreadBindingId, AgentSteeringMode>>
  >({});
  const shareHandledRef = useRef(false);

  const setActiveTab = useCallback(
    (nextTab: InboxFilterTab) => {
      setSessionSelectedTab(nextTab);
      onUrlStateChange?.({ tab: nextTab === "exceptions" ? undefined : nextTab });
    },
    [onUrlStateChange],
  );

  const setFilterText = useCallback(
    (nextText: string) => {
      setLocalFilterText(nextText);
      onUrlStateChange?.({ q: nextText.length > 0 ? nextText : undefined });
    },
    [onUrlStateChange],
  );

  const selectItemAndSyncUrl = useCallback(
    (itemId: string | null) => {
      setLocalSelectedItemId(itemId);
      onUrlStateChange?.({ item: itemId ?? undefined });
    },
    [onUrlStateChange],
  );

  useEffect(() => {
    if (shareHandledRef.current || !shareTarget) return;
    if (!shareTarget.title && !shareTarget.text && !shareTarget.url) return;
    shareHandledRef.current = true;
    useWorkspaceShellStore.getState().openQuickCapture({
      target: "inbox",
      title: shareTarget.title,
      text: shareTarget.text,
      sourceUrl: shareTarget.url,
    });
    onClearShareTarget?.();
  }, [onClearShareTarget, shareTarget]);

  const whoamiQuery = useInkadeWhoami();
  const isAdminPrincipal =
    whoamiQuery.data?.scope.permission === "admin" &&
    whoamiQuery.data?.scope.spaceIds === "*";
  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const inboxSpaceId = useMemo(
    () => spaces.find((s) => s.slug === "inbox")?.id ?? asSpaceId("spc_inbox"),
    [spaces],
  );
  const summaryQuery = useInkadeWorkspaceSummary();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const clipDocsQuery = useInkadeDocuments({ kind: "clip", limit: 500 });
  const unreadDocsQuery = useInkadeDocuments({ unreadOnly: true, limit: 500 });
  const inboxSpaceDocsQuery = useInkadeDocuments(
    { spaceId: inboxSpaceId, limit: 500 },
    { enabled: spacesQuery.isSuccess },
  );
  const bindingsQuery = useInkadeThreadBindings({});
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 });
  const auditBatchesQuery = useInkadeAuditBatches(20, { enabled: isAdminPrincipal });
  const [rollbackConflictPrompt, setRollbackConflictPrompt] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);

  const docLatestBatchMap = useMemo(() => {
    const map: Record<string, InboxBatchDigestMetadata> = {};
    for (const batch of auditBatchesQuery.data ?? []) {
      for (const docId of batch.documentIds) {
        if (!map[docId]) {
          map[docId] = {
            batchId: batch.batchId,
            summary: formatLocalizedBriefingSummary(batch.summary, batch.summary, t),
            createdAt: batch.createdAt,
          };
        }
      }
    }
    for (const run of briefingRunsQuery.data ?? []) {
      if (run.status === "succeeded" && run.documentId && run.batchId) {
        const ts = run.finishedAt ?? run.startedAt;
        const prev = map[run.documentId];
        if (!prev || ts >= prev.createdAt) {
          map[run.documentId] = {
            batchId: run.batchId,
            summary: formatLocalizedBriefingSummary(run.summary, run.jobName, t),
            createdAt: ts,
          };
        }
      }
    }
    return map;
  }, [auditBatchesQuery.data, briefingRunsQuery.data, t]);

  const allDocs = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const list of [
      docsQuery.data,
      clipDocsQuery.data,
      inboxSpaceDocsQuery.data,
      unreadDocsQuery.data,
    ]) {
      for (const doc of list ?? []) {
        if (!deduped.has(doc.id)) {
          deduped.set(doc.id, doc);
        }
      }
    }
    return [...deduped.values()];
  }, [
    clipDocsQuery.data,
    docsQuery.data,
    inboxSpaceDocsQuery.data,
    unreadDocsQuery.data,
  ]);
  const allBindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);

  const docsById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);

  const docTitlesRecord = useMemo(() => {
    const rec: Record<string, string> = {};
    for (const d of allDocs) {
      rec[d.id] = d.title;
    }
    for (const b of allBindings) {
      if (b.documentTitle) {
        rec[b.documentId] = b.documentTitle;
      }
    }
    return rec;
  }, [allBindings, allDocs]);

  const researchSpaceId = useMemo(
    () =>
      spaces.find((s) => s.slug === "research" && s.archivedAt === null)?.id ??
      spaces.find((s) => s.id !== inboxSpaceId && s.archivedAt === null)?.id ??
      inboxSpaceId,
    [spaces, inboxSpaceId],
  );

  const targetSpaces = useMemo(
    () => spaces.filter((s) => s.archivedAt === null && s.id !== inboxSpaceId),
    [spaces, inboxSpaceId],
  );

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const {
    active: unifiedItems,
    snoozed: snoozedItems,
    counts: rawTabCounts,
  } = useMemo(
    () =>
      buildUnifiedInboxEntries({
        docs: allDocs,
        bindings: allBindings,
        briefingRuns: briefingRunsQuery.data ?? [],
        inboxSpaceId,
        nowMs,
        recentApprovalIds,
        bindingSnoozeMap: inboxLocalState.snoozeMap,
        bindingUnreadMap: inboxLocalState.unreadMap,
        docLatestBatchMap,
      }),
    [
      allBindings,
      allDocs,
      briefingRunsQuery.data,
      docLatestBatchMap,
      inboxSpaceId,
      nowMs,
      recentApprovalIds,
      inboxLocalState.snoozeMap,
      inboxLocalState.unreadMap,
    ],
  );

  const tabCounts = useMemo(() => {
    const serverUnreadDigest = summaryQuery.data?.unreadDigestDocsCount;
    if (typeof serverUnreadDigest !== "number") {
      return rawTabCounts;
    }
    const snoozedDigestCount = snoozedItems.filter((item) => item.kind === "digest").length;
    const adjustedDigest = Math.max(
      rawTabCounts.digest,
      Math.max(0, serverUnreadDigest - snoozedDigestCount),
    );
    if (adjustedDigest === rawTabCounts.digest) {
      return rawTabCounts;
    }
    return {
      ...rawTabCounts,
      digest: adjustedDigest,
      all: rawTabCounts.exceptions + adjustedDigest + rawTabCounts.clips,
    };
  }, [rawTabCounts, snoozedItems, summaryQuery.data?.unreadDigestDocsCount]);

  const activeTab: InboxFilterTab =
    explicitRequestedTab ??
    sessionSelectedTab ??
    (tabCounts.exceptions > 0 ? "exceptions" : preferences.inbox.defaultTab);

  const filteredItems = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const baseList = activeTab === "snoozed" ? snoozedItems : unifiedItems;
    return baseList
      .filter((item) => {
        if (activeTab === "exceptions") {
          return (
            item.kind === "blocking_question" ||
            item.kind === "conflict" ||
            item.kind === "failed" ||
            item.kind === "briefing_failed" ||
            item.kind === "completed" ||
            item.kind === "attention"
          );
        }
        if (activeTab === "digest") return item.kind === "digest";
        if (activeTab === "clips") return item.kind === "clip";
        return true;
      })
      .filter((item) => {
        if (!q) return true;
        const localizedSubtitle = getInboxItemSubtitle(item, t);
        if (
          item.title.toLowerCase().includes(q) ||
          localizedSubtitle.toLowerCase().includes(q)
        ) {
          return true;
        }
        if (item.kind === "clip" || item.kind === "digest") {
          const domain = extractSourceDomain(item.doc.sourceUrl) ?? "";
          return (
            domain.toLowerCase().includes(q) ||
            item.doc.tags.some((tag) => tag.toLowerCase().includes(q))
          );
        }
        return false;
      });
  }, [activeTab, filterText, snoozedItems, t, unifiedItems]);

  const selectedItem = useMemo(
    () => filteredItems.find((item) => item.id === selectedItemId) ?? null,
    [filteredItems, selectedItemId],
  );
  const selectedItemIdRef = useRef<string | null>(selectedItemId);
  selectedItemIdRef.current = selectedItemId;

  const selectedDoc = useMemo<DocumentSummary | null>(() => {
    if (!selectedItem) return null;
    if (selectedItem.kind === "clip" || selectedItem.kind === "digest") {
      return selectedItem.doc;
    }
    return null;
  }, [selectedItem]);

  const selectedDocDetailQuery = useInkadeDocument(selectedDoc?.id);
  const selectedOutlineNodesQuery = useInkadeOutlineNodes(
    selectedDoc?.kind === "outline" ? selectedDoc.id : undefined,
  );
  const selectedFullDoc = useMemo<DocumentRecord | null>(() => {
    const raw =
      selectedDoc && selectedDocDetailQuery.data?.id === selectedDoc.id
        ? selectedDocDetailQuery.data
        : null;
    if (!raw) return null;
    if (
      raw.kind === "outline" &&
      !raw.contentMarkdown.trim() &&
      selectedOutlineNodesQuery.data &&
      selectedOutlineNodesQuery.data.length > 0
    ) {
      const rendered = renderOutlineNodesToMarkdown(selectedOutlineNodesQuery.data);
      return {
        ...raw,
        contentMarkdown: rendered,
        contentText: rendered,
      };
    }
    return raw;
  }, [selectedDoc, selectedDocDetailQuery.data, selectedOutlineNodesQuery.data]);

  const isQueueSourcesLoading =
    docsQuery.isPending || bindingsQuery.isPending || briefingRunsQuery.isPending;

  useEffect(() => {
    if (isQueueSourcesLoading && !effectiveUrlItemId) return;
    if (filteredItems.length === 0) {
      setSelectedItemId(null);
      return;
    }
    if (!selectedItemId || !filteredItems.some((item) => item.id === selectedItemId)) {
      if (isMdUp) {
        setLocalSelectedItemId(filteredItems[0]?.id ?? null);
      } else {
        setLocalSelectedItemId(null);
      }
    }
  }, [filteredItems, selectedItemId, isMdUp, isQueueSourcesLoading, effectiveUrlItemId, setSelectedItemId]);

  const reviewDoc = selectedItem?.kind === "digest" ? selectedItem.doc : null;
  const reviewFullDoc =
    selectedItem?.kind === "digest" && selectedFullDoc?.id === selectedItem.doc.id
      ? selectedFullDoc
      : null;
  const reviewRevisionsQuery = useInkadeRevisions(reviewDoc?.id);

  const sortedReviewRevisions = useMemo(
    () => [...(reviewRevisionsQuery.data ?? [])].sort((a, b) => b.version - a.version),
    [reviewRevisionsQuery.data],
  );
  const latestReviewRevision = sortedReviewRevisions[0] ?? null;
  const previousReviewRevision = useMemo(() => {
    if (!reviewDoc) return null;
    return (
      sortedReviewRevisions.find((r) => r.version < reviewDoc.version) ??
      sortedReviewRevisions[1] ??
      null
    );
  }, [reviewDoc, sortedReviewRevisions]);

  const hasReviewDiff = Boolean(
    reviewFullDoc &&
      previousReviewRevision &&
      reviewFullDoc.kind !== "outline" &&
      previousReviewRevision.contentMarkdown !== reviewFullDoc.contentMarkdown,
  );

  const getNextSelectionIdAfterRemoving = useCallback(
    (removedItemId: string): string | null => {
      const idx = filteredItems.findIndex((item) => item.id === removedItemId);
      if (idx === -1) return filteredItems[0]?.id ?? null;
      const next = filteredItems[idx + 1] ?? filteredItems[idx - 1] ?? null;
      return next ? next.id : null;
    },
    [filteredItems],
  );

  const advanceSelectionIfActive = useCallback(
    (removedItemId: string): void => {
      if (selectedItemIdRef.current !== removedItemId) {
        return;
      }
      setSelectedItemId(getNextSelectionIdAfterRemoving(removedItemId));
    },
    [getNextSelectionIdAfterRemoving, setSelectedItemId],
  );

  const resolveDocItemId = useCallback(
    (docId: DocumentId, fallbackPrefix: "clip" | "rev" = "clip"): string => {
      if (
        selectedItem &&
        (selectedItem.kind === "clip" || selectedItem.kind === "digest") &&
        selectedItem.doc.id === docId
      ) {
        return selectedItem.id;
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find(
          (entry) =>
            (entry.kind === "clip" || entry.kind === "digest") && entry.doc.id === docId,
        );
        if (match) return match.id;
      }
      return `${fallbackPrefix}:${docId}`;
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );

  const resolveBindingItemId = useCallback(
    (bindingId: ThreadBindingId): string => {
      if (
        selectedItem &&
        (selectedItem.kind === "blocking_question" ||
          selectedItem.kind === "failed" ||
          selectedItem.kind === "completed" ||
          selectedItem.kind === "attention") &&
        selectedItem.binding.id === bindingId
      ) {
        return selectedItem.id;
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find(
          (entry) =>
            (entry.kind === "blocking_question" ||
              entry.kind === "failed" ||
              entry.kind === "completed" ||
              entry.kind === "attention") &&
            entry.binding.id === bindingId,
        );
        if (match) return match.id;
      }
      return `fail:${bindingId}`;
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );

  const invalidateAllTriageQueries = useCallback(
    (docId?: DocumentId) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(docId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(docId) });
      }
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "audit-batches"],
      });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.briefingJobs() });
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "briefing-runs"],
      });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
    [queryClient],
  );

  const animateTriageExit = useCallback(
    (itemId: string, docId?: DocumentId) => {
      setExitingItemIds((prev) => new Set(prev).add(itemId));
      window.setTimeout(() => {
        setExitingItemIds((prev) => {
          const next = new Set(prev);
          next.delete(itemId);
          return next;
        });
        invalidateAllTriageQueries(docId);
      }, 150);
    },
    [invalidateAllTriageQueries],
  );

  const moveToSpaceBase = useMutation({
    mutationFn: (vars: {
      readonly doc: DocumentSummary;
      readonly spaceId: SpaceId;
      readonly itemId: string;
    }) =>
      client.documents.update(vars.doc.id, {
        spaceId: vars.spaceId,
        triage: { archived: true },
      }),
    onSuccess: (updated, vars) => {
      advanceSelectionIfActive(vars.itemId);
      animateTriageExit(vars.itemId, updated.id);
      notifier.success(t("inbox.movedToSpace"), updated.title);
    },
    onError: (err) => notifier.error(t("inbox.moveFailed"), err),
  });

  const { mutate: moveToSpaceBaseMutate, mutateAsync: moveToSpaceBaseMutateAsync } =
    moveToSpaceBase;
  const moveToSpaceMutate = useCallback(
    (
      vars: {
        readonly doc: DocumentSummary;
        readonly spaceId: SpaceId;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof moveToSpaceBaseMutate>[1],
    ) => {
      moveToSpaceBaseMutate(
        { ...vars, itemId: vars.itemId ?? resolveDocItemId(vars.doc.id, "clip") },
        options,
      );
    },
    [moveToSpaceBaseMutate, resolveDocItemId],
  );
  const moveToSpaceMutateAsync = useCallback(
    (
      vars: {
        readonly doc: DocumentSummary;
        readonly spaceId: SpaceId;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof moveToSpaceBaseMutateAsync>[1],
    ) =>
      moveToSpaceBaseMutateAsync(
        { ...vars, itemId: vars.itemId ?? resolveDocItemId(vars.doc.id, "clip") },
        options,
      ),
    [moveToSpaceBaseMutateAsync, resolveDocItemId],
  );
  const moveToSpaceMutation = useMemo(
    () => ({
      ...moveToSpaceBase,
      mutate: moveToSpaceMutate,
      mutateAsync: moveToSpaceMutateAsync,
    }),
    [moveToSpaceBase, moveToSpaceMutate, moveToSpaceMutateAsync],
  );

  const archiveOutBase = useMutation({
    mutationFn: async (vars: { readonly doc: DocumentSummary; readonly itemId: string }) => {
      const targetSpaceId = vars.doc.spaceId === inboxSpaceId ? researchSpaceId : vars.doc.spaceId;
      const updated = await client.documents.update(vars.doc.id, {
        spaceId: targetSpaceId,
        triage: { archived: true },
      });
      return { updated, originalDoc: vars.doc };
    },
    onSuccess: ({ updated, originalDoc }, vars) => {
      advanceSelectionIfActive(vars.itemId);
      animateTriageExit(vars.itemId, updated.id);
      const undoOpts = {
        title: t("inbox.archivedToast"),
        description: updated.title,
        onUndo: async () => {
          await client.documents.update(originalDoc.id, {
            spaceId: originalDoc.spaceId,
            triage: { archived: originalDoc.triage?.archived ?? false },
          });
          invalidateAllTriageQueries(originalDoc.id);
          setSelectedItemId(vars.itemId);
          notifier.success(t("inbox.restoredClip"), originalDoc.title);
        },
      };
      if (notifier.withUndo) {
        notifier.withUndo(undoOpts);
      } else {
        notifier.success(undoOpts.title, undoOpts.description);
      }
    },
    onError: (err) => notifier.error(t("inbox.archiveFailed"), err),
  });

  const { mutate: archiveOutBaseMutate, mutateAsync: archiveOutBaseMutateAsync } = archiveOutBase;
  const archiveOutMutate = useCallback(
    (
      arg: DocumentSummary | { readonly doc: DocumentSummary; readonly itemId?: string | undefined },
      options?: Parameters<typeof archiveOutBaseMutate>[1],
    ) => {
      const doc = "doc" in arg ? arg.doc : arg;
      const itemId =
        ("doc" in arg ? arg.itemId : undefined) ?? resolveDocItemId(doc.id, "clip");
      archiveOutBaseMutate({ doc, itemId }, options);
    },
    [archiveOutBaseMutate, resolveDocItemId],
  );
  const archiveOutMutateAsync = useCallback(
    (
      arg: DocumentSummary | { readonly doc: DocumentSummary; readonly itemId?: string | undefined },
      options?: Parameters<typeof archiveOutBaseMutateAsync>[1],
    ) => {
      const doc = "doc" in arg ? arg.doc : arg;
      const itemId =
        ("doc" in arg ? arg.itemId : undefined) ?? resolveDocItemId(doc.id, "clip");
      return archiveOutBaseMutateAsync({ doc, itemId }, options);
    },
    [archiveOutBaseMutateAsync, resolveDocItemId],
  );
  const archiveOutMutation = useMemo(
    () => ({
      ...archiveOutBase,
      mutate: archiveOutMutate,
      mutateAsync: archiveOutMutateAsync,
    }),
    [archiveOutBase, archiveOutMutate, archiveOutMutateAsync],
  );

  const snoozeItemBase = useMutation({
    mutationFn: async (vars: {
      readonly item: UnifiedInboxEntry;
      readonly untilIso: string | null;
      readonly itemId: string;
    }) => {
      if (vars.item.kind === "clip" || vars.item.kind === "digest") {
        await client.documents.update(vars.item.doc.id, {
          triage: { snoozedUntil: vars.untilIso },
        });
      } else {
        setBindingInboxSnooze(vars.item.id, vars.untilIso);
      }
      return vars;
    },
    onSuccess: ({ item, untilIso, itemId }) => {
      setSnoozePopoverOpen(false);
      advanceSelectionIfActive(itemId);
      if (item.kind === "clip" || item.kind === "digest") {
        animateTriageExit(itemId, item.doc.id);
      }
      if (untilIso) {
        notifier.success(t("inbox.snoozedToast", { until: formatSnoozeUntilShort(untilIso) }));
      } else {
        notifier.success(t("inbox.wokenToast"));
      }
    },
    onError: (err) => notifier.error(t("inbox.snoozeFailed"), err),
  });

  const { mutate: snoozeItemBaseMutate, mutateAsync: snoozeItemBaseMutateAsync } = snoozeItemBase;
  const snoozeItemMutate = useCallback(
    (
      vars: {
        readonly item: UnifiedInboxEntry;
        readonly untilIso: string | null;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof snoozeItemBaseMutate>[1],
    ) => {
      snoozeItemBaseMutate({ ...vars, itemId: vars.itemId ?? vars.item.id }, options);
    },
    [snoozeItemBaseMutate],
  );
  const snoozeItemMutateAsync = useCallback(
    (
      vars: {
        readonly item: UnifiedInboxEntry;
        readonly untilIso: string | null;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof snoozeItemBaseMutateAsync>[1],
    ) => snoozeItemBaseMutateAsync({ ...vars, itemId: vars.itemId ?? vars.item.id }, options),
    [snoozeItemBaseMutateAsync],
  );
  const snoozeItemMutation = useMemo(
    () => ({
      ...snoozeItemBase,
      mutate: snoozeItemMutate,
      mutateAsync: snoozeItemMutateAsync,
    }),
    [snoozeItemBase, snoozeItemMutate, snoozeItemMutateAsync],
  );

  const toggleUnreadMutation = useMutation({
    mutationFn: async (item: UnifiedInboxEntry) => {
      const nextUnread = !item.unread;
      if (item.kind === "clip" || item.kind === "digest") {
        await client.documents.update(item.doc.id, {
          triage: { markedUnread: nextUnread },
        });
        return { item, nextUnread, docId: item.doc.id };
      }
      setBindingInboxUnread(item.id, nextUnread);
      return { item, nextUnread, docId: undefined };
    },
    onSuccess: ({ nextUnread, docId }) => {
      if (docId) {
        invalidateAllTriageQueries(docId);
      }
      notifier.success(nextUnread ? t("inbox.markedUnreadToast") : t("inbox.markedReadToast"));
    },
    onError: (err) => notifier.error(t("inbox.unreadToggleFailed"), err),
  });

  const clearReadMutation = useMutation({
    mutationFn: async () => {
      const readClips = unifiedItems.filter(
        (item): item is Extract<UnifiedInboxEntry, { kind: "clip" }> =>
          item.kind === "clip" && !item.unread,
      );
      if (readClips.length === 0) {
        return [] as DocumentSummary[];
      }
      const snapshots: DocumentSummary[] = [];
      for (const entry of readClips) {
        const doc = entry.doc;
        snapshots.push(doc);
        const targetSpaceId = doc.spaceId === inboxSpaceId ? researchSpaceId : doc.spaceId;
        await client.documents.update(doc.id, {
          spaceId: targetSpaceId,
          triage: { archived: true },
        });
      }
      return snapshots;
    },
    onSuccess: (snapshots) => {
      if (snapshots.length === 0) {
        notifier.success(t("inbox.clearReadNone"));
        return;
      }
      invalidateAllTriageQueries();
      const undoOpts = {
        title: t("inbox.clearedReadToast", { count: snapshots.length }),
        onUndo: async () => {
          await Promise.all(
            snapshots.map((orig) =>
              client.documents.update(orig.id, {
                spaceId: orig.spaceId,
                triage: { archived: orig.triage?.archived ?? false },
              }),
            ),
          );
          invalidateAllTriageQueries();
          notifier.success(t("inbox.restoredClip"));
        },
      };
      if (notifier.withUndo) {
        notifier.withUndo(undoOpts);
      } else {
        notifier.success(undoOpts.title);
      }
    },
    onError: (err) => notifier.error(t("inbox.archiveFailed"), err),
  });

  const convertToArticleBase = useMutation({
    mutationFn: async (vars: {
      readonly doc: DocumentSummary | DocumentRecord;
      readonly itemId: string;
    }) => {
      const fullDoc =
        "contentMarkdown" in vars.doc ? vars.doc : await client.documents.get(vars.doc.id);
      const article = await client.documents.create({
        spaceId: researchSpaceId,
        kind: "article",
        title: fullDoc.title,
        contentMarkdown: fullDoc.contentMarkdown || `# ${fullDoc.title}\n\n`,
        tags: [...fullDoc.tags],
        ...(fullDoc.sourceUrl ? { sourceUrl: fullDoc.sourceUrl } : {}),
      });
      await client.documents.trash(fullDoc.id);
      return { article, origId: fullDoc.id };
    },
    onSuccess: ({ article, origId }, vars) => {
      advanceSelectionIfActive(vars.itemId);
      animateTriageExit(vars.itemId, origId);
      const targetSpaceName =
        spaces.find((s) => s.id === researchSpaceId)?.name ?? researchSpaceId;
      notifier.success(
        t("inbox.convertedToArticle"),
        t("inbox.promotedStayToast", { title: article.title, space: targetSpaceName }),
      );
    },
    onError: (err) => notifier.error(t("inbox.convertFailed"), err),
  });

  const { mutate: convertToArticleBaseMutate, mutateAsync: convertToArticleBaseMutateAsync } =
    convertToArticleBase;
  const convertToArticleMutate = useCallback(
    (
      arg:
        | DocumentSummary
        | DocumentRecord
        | { readonly doc: DocumentSummary | DocumentRecord; readonly itemId?: string | undefined },
      options?: Parameters<typeof convertToArticleBaseMutate>[1],
    ) => {
      const doc = "doc" in arg ? arg.doc : arg;
      const itemId =
        ("doc" in arg ? arg.itemId : undefined) ?? resolveDocItemId(doc.id, "clip");
      convertToArticleBaseMutate({ doc, itemId }, options);
    },
    [convertToArticleBaseMutate, resolveDocItemId],
  );
  const convertToArticleMutateAsync = useCallback(
    (
      arg:
        | DocumentSummary
        | DocumentRecord
        | { readonly doc: DocumentSummary | DocumentRecord; readonly itemId?: string | undefined },
      options?: Parameters<typeof convertToArticleBaseMutateAsync>[1],
    ) => {
      const doc = "doc" in arg ? arg.doc : arg;
      const itemId =
        ("doc" in arg ? arg.itemId : undefined) ?? resolveDocItemId(doc.id, "clip");
      return convertToArticleBaseMutateAsync({ doc, itemId }, options);
    },
    [convertToArticleBaseMutateAsync, resolveDocItemId],
  );
  const convertToArticleMutation = useMemo(
    () => ({
      ...convertToArticleBase,
      mutate: convertToArticleMutate,
      mutateAsync: convertToArticleMutateAsync,
    }),
    [convertToArticleBase, convertToArticleMutate, convertToArticleMutateAsync],
  );

  const trashBase = useMutation({
    mutationFn: (vars: { readonly docId: DocumentId; readonly itemId: string }) =>
      client.documents.trash(vars.docId),
    onSuccess: (trashed, vars) => {
      advanceSelectionIfActive(vars.itemId);
      animateTriageExit(vars.itemId, trashed.id);
      const undoOpts = {
        title: t("inbox.removedClip", { title: trashed.title }),
        onUndo: async () => {
          await client.documents.restore(trashed.id);
          invalidateAllTriageQueries(trashed.id);
          setSelectedItemId(vars.itemId);
          notifier.success(t("inbox.restoredClip"), trashed.title);
        },
      };
      if (notifier.withUndo) {
        notifier.withUndo(undoOpts);
      } else {
        notifier.success(undoOpts.title);
      }
    },
    onError: (err) => notifier.error(t("inbox.trashFailed"), err),
  });

  const { mutate: trashBaseMutate, mutateAsync: trashBaseMutateAsync } = trashBase;
  const trashMutate = useCallback(
    (
      arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined },
      options?: Parameters<typeof trashBaseMutate>[1],
    ) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, "clip");
      trashBaseMutate({ docId, itemId }, options);
    },
    [resolveDocItemId, trashBaseMutate],
  );
  const trashMutateAsync = useCallback(
    (
      arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined },
      options?: Parameters<typeof trashBaseMutateAsync>[1],
    ) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, "clip");
      return trashBaseMutateAsync({ docId, itemId }, options);
    },
    [resolveDocItemId, trashBaseMutateAsync],
  );
  const trashMutation = useMemo(
    () => ({
      ...trashBase,
      mutate: trashMutate,
      mutateAsync: trashMutateAsync,
    }),
    [trashBase, trashMutate, trashMutateAsync],
  );

  const applyReviewBase = useMutation({
    mutationFn: async (vars: {
      readonly doc: DocumentRecord;
      readonly resolvedMarkdown: string;
      readonly itemId: string;
    }) => {
      if (vars.resolvedMarkdown !== vars.doc.contentMarkdown) {
        return client.documents.update(vars.doc.id, {
          contentMarkdown: vars.resolvedMarkdown,
          unreadAgentUpdate: false,
          expectedVersion: vars.doc.version,
          changeSummary: t("reviewCenter.reviewAppliedToast"),
        });
      }
      return client.documents.markAgentUpdateRead(vars.doc.id);
    },
    onSuccess: (updated, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries(updated.id);
      notifier.success(t("reviewCenter.reviewAppliedToast"));
    },
    onError: (err) => notifier.error(t("reviewCenter.reviewApplyFailed"), err),
  });

  const { mutate: applyReviewBaseMutate, mutateAsync: applyReviewBaseMutateAsync } =
    applyReviewBase;
  const applyReviewMutate = useCallback(
    (
      vars: {
        readonly doc: DocumentRecord;
        readonly resolvedMarkdown: string;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof applyReviewBaseMutate>[1],
    ) => {
      applyReviewBaseMutate(
        { ...vars, itemId: vars.itemId ?? resolveDocItemId(vars.doc.id, "rev") },
        options,
      );
    },
    [applyReviewBaseMutate, resolveDocItemId],
  );
  const applyReviewMutateAsync = useCallback(
    (
      vars: {
        readonly doc: DocumentRecord;
        readonly resolvedMarkdown: string;
        readonly itemId?: string | undefined;
      },
      options?: Parameters<typeof applyReviewBaseMutateAsync>[1],
    ) =>
      applyReviewBaseMutateAsync(
        { ...vars, itemId: vars.itemId ?? resolveDocItemId(vars.doc.id, "rev") },
        options,
      ),
    [applyReviewBaseMutateAsync, resolveDocItemId],
  );
  const applyReviewMutation = useMemo(
    () => ({
      ...applyReviewBase,
      mutate: applyReviewMutate,
      mutateAsync: applyReviewMutateAsync,
    }),
    [applyReviewBase, applyReviewMutate, applyReviewMutateAsync],
  );

  const markReadBase = useMutation({
    mutationFn: (vars: { readonly docId: DocumentId; readonly itemId: string }) =>
      client.documents.acknowledgeSilent(vars.docId),
    onSuccess: (updated, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries(updated.id);
      notifier.success(t("reviewCenter.reviewMarkedReadToast"));
    },
    onError: (err) => notifier.error(t("reviewCenter.reviewApplyFailed"), err),
  });

  const { mutate: markReadBaseMutate, mutateAsync: markReadBaseMutateAsync } = markReadBase;
  const markReadMutate = useCallback(
    (
      arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined },
      options?: Parameters<typeof markReadBaseMutate>[1],
    ) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, "rev");
      markReadBaseMutate({ docId, itemId }, options);
    },
    [markReadBaseMutate, resolveDocItemId],
  );
  const markReadMutateAsync = useCallback(
    (
      arg: DocumentId | { readonly docId: DocumentId; readonly itemId?: string | undefined },
      options?: Parameters<typeof markReadBaseMutateAsync>[1],
    ) => {
      const docId = typeof arg === "string" ? arg : arg.docId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveDocItemId(docId, "rev");
      return markReadBaseMutateAsync({ docId, itemId }, options);
    },
    [markReadBaseMutateAsync, resolveDocItemId],
  );
  const markReadMutation = useMemo(
    () => ({
      ...markReadBase,
      mutate: markReadMutate,
      mutateAsync: markReadMutateAsync,
    }),
    [markReadBase, markReadMutate, markReadMutateAsync],
  );

  const undoBatchBase = useMutation({
    mutationFn: (vars: {
      readonly batchId: AuditBatchId;
      readonly force?: boolean | undefined;
      readonly itemId?: string | undefined;
      readonly docId?: DocumentId | undefined;
    }) => client.auditLogs.rollbackBatch(vars.batchId, vars.force ? { force: true } : undefined),
    onSuccess: (result, vars) => {
      if (result.conflicts.length > 0 && !vars.force) {
        setRollbackConflictPrompt({
          batchId: vars.batchId,
          conflicts: result.conflicts,
        });
        return;
      }
      setRollbackConflictPrompt(null);
      if (vars.itemId) {
        advanceSelectionIfActive(vars.itemId);
      }
      invalidateAllTriageQueries(vars.docId);
      notifier.success(t("inbox.undoBatchSuccess", { count: result.rolledBackCount }));
    },
    onError: (err) => notifier.error(t("inbox.undoBatchFailed"), err),
  });

  const resolveDigestForBatch = useCallback(
    (batchId: AuditBatchId): { itemId?: string; docId?: DocumentId } => {
      if (selectedItem?.kind === "digest" && selectedItem.batchId === batchId) {
        return { itemId: selectedItem.id, docId: selectedItem.doc.id };
      }
      for (const list of [filteredItems, unifiedItems, snoozedItems]) {
        const match = list.find((entry) => entry.kind === "digest" && entry.batchId === batchId);
        if (match && match.kind === "digest") {
          return { itemId: match.id, docId: match.doc.id };
        }
      }
      return {};
    },
    [filteredItems, selectedItem, snoozedItems, unifiedItems],
  );

  const { mutate: undoBatchBaseMutate, mutateAsync: undoBatchBaseMutateAsync } = undoBatchBase;
  const undoBatchMutate = useCallback(
    (
      vars: {
        readonly batchId: AuditBatchId;
        readonly force?: boolean | undefined;
        readonly itemId?: string | undefined;
        readonly docId?: DocumentId | undefined;
      },
      options?: Parameters<typeof undoBatchBaseMutate>[1],
    ) => {
      const resolved = resolveDigestForBatch(vars.batchId);
      undoBatchBaseMutate(
        {
          ...vars,
          itemId: vars.itemId ?? resolved.itemId,
          docId: vars.docId ?? resolved.docId,
        },
        options,
      );
    },
    [resolveDigestForBatch, undoBatchBaseMutate],
  );
  const undoBatchMutateAsync = useCallback(
    (
      vars: {
        readonly batchId: AuditBatchId;
        readonly force?: boolean | undefined;
        readonly itemId?: string | undefined;
        readonly docId?: DocumentId | undefined;
      },
      options?: Parameters<typeof undoBatchBaseMutateAsync>[1],
    ) => {
      const resolved = resolveDigestForBatch(vars.batchId);
      return undoBatchBaseMutateAsync(
        {
          ...vars,
          itemId: vars.itemId ?? resolved.itemId,
          docId: vars.docId ?? resolved.docId,
        },
        options,
      );
    },
    [resolveDigestForBatch, undoBatchBaseMutateAsync],
  );
  const undoBatchMutation = useMemo(
    () => ({
      ...undoBatchBase,
      mutate: undoBatchMutate,
      mutateAsync: undoBatchMutateAsync,
    }),
    [undoBatchBase, undoBatchMutate, undoBatchMutateAsync],
  );

  const patchBindingCaches = useCallback(
    (updated: AdeThreadBinding) => {
      queryClient.setQueriesData<readonly AdeThreadBinding[]>(
        { queryKey: [...inkadeQueryKeys.all, "thread-bindings"] },
        (prev) => (prev ? prev.map((b) => (b.id === updated.id ? updated : b)) : prev),
      );
    },
    [queryClient],
  );

  const approveBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly approvalId?: string | undefined;
      readonly decision: AgentApprovalDecision;
      readonly note?: string | undefined;
    }) =>
      client.threadBindings.approve(vars.bindingId, {
        ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
        decision: vars.decision,
        ...(vars.note ? { note: vars.note } : {}),
      }),
    onSuccess: (updated, vars) => {
      patchBindingCaches(updated);
      setRecentApprovalIds((prev) => new Set(prev).add(vars.bindingId));
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.approvalSuccessToast"));
    },
    onError: (err) => {
      // A stale prompt is the usual reason: refetch before the user answers again.
      invalidateAllTriageQueries();
      notifier.error(t("agentControl.approvalFailedToast"), err);
    },
  });

  const undoApprovalMutation = useMutation({
    mutationFn: async (binding: AdeThreadBinding) => {
      if (!binding.pendingApproval) return binding;
      return client.threadBindings.update(binding.id, {
        status: "waiting_input",
        pendingApproval: {
          ...binding.pendingApproval,
          decision: null,
          decisionNote: null,
          decidedAt: null,
        },
      });
    },
    onSuccess: (updated, binding) => {
      patchBindingCaches(updated);
      setRecentApprovalIds((prev) => {
        const next = new Set(prev);
        next.delete(binding.id);
        return next;
      });
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.approvalUndoToast"));
    },
    onError: (err) => notifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const steerBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly text: string;
      readonly mode: AgentSteeringMode;
    }) =>
      client.threadBindings.steer(vars.bindingId, {
        text: vars.text,
        mode: vars.mode,
      }),
    onSuccess: (_data, vars) => {
      setSteeringDraftById((prev) => ({ ...prev, [vars.bindingId]: "" }));
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.steeringSentToast"));
    },
    onError: (err) => notifier.error(t("agentControl.steeringFailedToast"), err),
  });

  const retryBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "queued" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("agentControl.threadsRetrySuccess"));
    },
    onError: (err) => notifier.error(t("threads.updateFailed"), err),
  });

  const { mutate: retryBindingBaseMutate, mutateAsync: retryBindingBaseMutateAsync } =
    retryBindingBase;
  const retryBindingMutate = useCallback(
    (
      arg: ThreadBindingId | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined },
      options?: Parameters<typeof retryBindingBaseMutate>[1],
    ) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId);
      retryBindingBaseMutate({ bindingId, itemId }, options);
    },
    [resolveBindingItemId, retryBindingBaseMutate],
  );
  const retryBindingMutateAsync = useCallback(
    (
      arg: ThreadBindingId | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined },
      options?: Parameters<typeof retryBindingBaseMutateAsync>[1],
    ) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId);
      return retryBindingBaseMutateAsync({ bindingId, itemId }, options);
    },
    [resolveBindingItemId, retryBindingBaseMutateAsync],
  );
  const retryBindingMutation = useMemo(
    () => ({
      ...retryBindingBase,
      mutate: retryBindingMutate,
      mutateAsync: retryBindingMutateAsync,
    }),
    [retryBindingBase, retryBindingMutate, retryBindingMutateAsync],
  );

  const archiveBindingBase = useMutation({
    mutationFn: (vars: { readonly bindingId: ThreadBindingId; readonly itemId: string }) =>
      client.threadBindings.update(vars.bindingId, { status: "archived" }),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("inbox.archivedThreadToast"));
    },
    onError: (err) => notifier.error(t("threads.updateFailed"), err),
  });

  const { mutate: archiveBindingBaseMutate, mutateAsync: archiveBindingBaseMutateAsync } =
    archiveBindingBase;
  const archiveBindingMutate = useCallback(
    (
      arg: ThreadBindingId | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined },
      options?: Parameters<typeof archiveBindingBaseMutate>[1],
    ) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId);
      archiveBindingBaseMutate({ bindingId, itemId }, options);
    },
    [archiveBindingBaseMutate, resolveBindingItemId],
  );
  const archiveBindingMutateAsync = useCallback(
    (
      arg: ThreadBindingId | { readonly bindingId: ThreadBindingId; readonly itemId?: string | undefined },
      options?: Parameters<typeof archiveBindingBaseMutateAsync>[1],
    ) => {
      const bindingId = typeof arg === "string" ? arg : arg.bindingId;
      const itemId =
        (typeof arg === "string" ? undefined : arg.itemId) ?? resolveBindingItemId(bindingId);
      return archiveBindingBaseMutateAsync({ bindingId, itemId }, options);
    },
    [archiveBindingBaseMutateAsync, resolveBindingItemId],
  );
  const archiveBindingMutation = useMemo(
    () => ({
      ...archiveBindingBase,
      mutate: archiveBindingMutate,
      mutateAsync: archiveBindingMutateAsync,
    }),
    [archiveBindingBase, archiveBindingMutate, archiveBindingMutateAsync],
  );

  const retryBriefingMutation = useMutation({
    mutationFn: ({ jobId }: { readonly jobId: BriefingJobId; readonly itemId: string }) =>
      client.briefings.runJobNow(jobId),
    onSuccess: (run, vars) => {
      invalidateAllTriageQueries(run.documentId ?? undefined);
      if (run.status === "failed") {
        notifier.error(t("briefings.runFailedToast"), run.errorMessage ?? undefined);
        return;
      }
      advanceSelectionIfActive(vars.itemId);
      notifier.success(t("inbox.retryBriefingSuccess"));
    },
    onError: (err) => notifier.error(t("briefings.runFailedToast"), err),
  });

  const dismissBriefingBase = useMutation({
    mutationFn: (vars: { readonly runId: BriefingRunId; readonly itemId: string }) =>
      client.briefings.dismissRun(vars.runId),
    onSuccess: (_data, vars) => {
      advanceSelectionIfActive(vars.itemId);
      invalidateAllTriageQueries();
      notifier.success(t("inbox.dismissBriefingSuccess"));
    },
    onError: (err) => notifier.error(t("briefings.saveFailedToast"), err),
  });

  const { mutate: dismissBriefingBaseMutate, mutateAsync: dismissBriefingBaseMutateAsync } =
    dismissBriefingBase;
  const dismissBriefingMutate = useCallback(
    (
      arg: BriefingRunId | { readonly runId: BriefingRunId; readonly itemId?: string | undefined },
      options?: Parameters<typeof dismissBriefingBaseMutate>[1],
    ) => {
      const runId = typeof arg === "string" ? arg : arg.runId;
      const itemId = (typeof arg === "string" ? undefined : arg.itemId) ?? `brf:${runId}`;
      dismissBriefingBaseMutate({ runId, itemId }, options);
    },
    [dismissBriefingBaseMutate],
  );
  const dismissBriefingMutateAsync = useCallback(
    (
      arg: BriefingRunId | { readonly runId: BriefingRunId; readonly itemId?: string | undefined },
      options?: Parameters<typeof dismissBriefingBaseMutateAsync>[1],
    ) => {
      const runId = typeof arg === "string" ? arg : arg.runId;
      const itemId = (typeof arg === "string" ? undefined : arg.itemId) ?? `brf:${runId}`;
      return dismissBriefingBaseMutateAsync({ runId, itemId }, options);
    },
    [dismissBriefingBaseMutateAsync],
  );
  const dismissBriefingMutation = useMemo(
    () => ({
      ...dismissBriefingBase,
      mutate: dismissBriefingMutate,
      mutateAsync: dismissBriefingMutateAsync,
    }),
    [dismissBriefingBase, dismissBriefingMutate, dismissBriefingMutateAsync],
  );

  const handleOpenWikilink = useCallback(
    (targetSlugOrTitle: string) => {
      const base = (targetSlugOrTitle.split("#")[0] ?? targetSlugOrTitle).trim().toLowerCase();
      const matched = allDocs.find(
        (d) =>
          d.trashedAt === null &&
          (d.id.toLowerCase() === base ||
            d.slug.toLowerCase() === base ||
            d.title.toLowerCase() === base),
      );
      if (matched) {
        navigation.openDocument(matched.id);
      }
    },
    [allDocs, navigation],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      if (
        isImeEvent(event) ||
        isTextEditableEventTarget(event.target) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      if (isEditableEventTarget(event.target)) {
        const queueRow =
          event.target instanceof Element ? event.target.closest("button[data-inbox-kind]") : null;
        if (!queueRow || event.key === " " || event.key === "Enter") {
          return;
        }
      }

      const target = event.target as HTMLElement | null;
      if (target?.closest('[role="dialog"], [role="menu"]')) {
        return;
      }
      if (dispatchTarget || moveMenuOpen) {
        return;
      }

      if (event.shiftKey && event.key === "Backspace") {
        event.preventDefault();
        if (!clearReadMutation.isPending && !isReadOnly) {
          clearReadMutation.mutate();
        }
        return;
      }

      if (snoozePopoverOpen || filteredItems.length === 0) {
        return;
      }

      const lowerKey = event.key.toLowerCase();
      if (hasReviewDiff && ["y", "n", "z"].includes(lowerKey)) {
        return;
      }

      const currentIdx = selectedItem
        ? filteredItems.findIndex((item) => item.id === selectedItem.id)
        : -1;

      if (event.key === "ArrowDown" || lowerKey === "j") {
        event.preventDefault();
        const nextIdx = Math.min(filteredItems.length - 1, currentIdx < 0 ? 0 : currentIdx + 1);
        const nextItem = filteredItems[nextIdx];
        if (nextItem) {
          setSelectedItemId(nextItem.id);
          scrollToIndexRef.current?.(nextIdx);
        }
        return;
      }

      if (event.key === "ArrowUp" || lowerKey === "k") {
        event.preventDefault();
        const nextIdx = Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
        const nextItem = filteredItems[nextIdx];
        if (nextItem) {
          setSelectedItemId(nextItem.id);
          scrollToIndexRef.current?.(nextIdx);
        }
        return;
      }

      if (!selectedItem) return;

      // Answer a pending prompt without opening the detail: 1–6 pick an option, a/d decide.
      if (selectedItem.kind === "blocking_question" && !isReadOnly) {
        const pending = selectedItem.binding.pendingApproval;
        if (pending && pending.decision == null && !approveBindingMutation.isPending) {
          const optionCount = pending.options?.length ?? 0;
          const digit = Number.parseInt(event.key, 10);
          const option = Number.isFinite(digit) && digit >= 1 && digit <= optionCount
            ? pending.options?.[digit - 1]
            : undefined;
          const decision = option ? "approved" : lowerKey === "a" ? "approved" : lowerKey === "d" ? "denied" : null;
          if (decision) {
            event.preventDefault();
            void approveBindingMutation
              .mutateAsync({
                bindingId: selectedItem.binding.id,
                approvalId: pending.id,
                decision,
                ...(option ? { note: option } : {}),
              })
              .catch(() => undefined);
            return;
          }
        }
      }

      if (lowerKey === "h") {
        event.preventDefault();
        setCustomSnoozeDate(todayStr);
        setSnoozePopoverOpen((prev) => !prev);
        return;
      }

      if (lowerKey === "u") {
        event.preventDefault();
        if (!toggleUnreadMutation.isPending && !isReadOnly) {
          toggleUnreadMutation.mutate(selectedItem);
        }
        return;
      }

      if (selectedItem.kind === "failed" && lowerKey === "e") {
        event.preventDefault();
        if (!archiveBindingMutation.isPending && !isReadOnly) {
          archiveBindingMutation.mutate(selectedItem.binding.id);
        }
        return;
      }

      if (
        (selectedItem.kind === "completed" || selectedItem.kind === "attention") &&
        lowerKey === "e"
      ) {
        event.preventDefault();
        if (!archiveBindingMutation.isPending && !isReadOnly) {
          archiveBindingMutation.mutate(selectedItem.binding.id);
        }
        return;
      }

      if (selectedItem.kind === "briefing_failed" && lowerKey === "e") {
        event.preventDefault();
        if (!dismissBriefingMutation.isPending && !isReadOnly) {
          dismissBriefingMutation.mutate(selectedItem.briefingRun.id);
        }
        return;
      }

      if (!selectedDoc || isReadOnly) return;

      if (lowerKey === "m") {
        event.preventDefault();
        setMoveMenuOpen(true);
      } else if (lowerKey === "a" && selectedItem.kind === "clip") {
        event.preventDefault();
        if (!convertToArticleMutation.isPending) {
          convertToArticleMutation.mutate(selectedDoc);
        }
      } else if (lowerKey === "d") {
        event.preventDefault();
        setDispatchTarget({
          documentId: selectedDoc.id,
          documentTitle: selectedDoc.title,
          excerpt: selectedDoc.excerpt || selectedFullDoc?.contentText.slice(0, 260) || "",
        });
      } else if (lowerKey === "e") {
        event.preventDefault();
        if (selectedItem.kind === "digest") {
          if (!markReadMutation.isPending) {
            markReadMutation.mutate(selectedDoc.id);
          }
        } else if (!archiveOutMutation.isPending) {
          archiveOutMutation.mutate(selectedDoc);
        }
      } else if (event.key === "Backspace" && !event.shiftKey && selectedItem.kind === "clip") {
        event.preventDefault();
        if (!trashMutation.isPending) {
          trashMutation.mutate(selectedDoc.id);
        }
      }
    },
    [
      approveBindingMutation,
      archiveBindingMutation,
      archiveOutMutation,
      clearReadMutation,
      convertToArticleMutation,
      dismissBriefingMutation,
      dispatchTarget,
      filteredItems,
      hasReviewDiff,
      isReadOnly,
      markReadMutation,
      moveMenuOpen,
      scrollToIndexRef,
      selectedDoc,
      selectedFullDoc?.contentText,
      selectedItem,
      setSelectedItemId,
      snoozePopoverOpen,
      todayStr,
      toggleUnreadMutation,
      trashMutation,
    ],
  );

  useEventListener("keydown", handleKeyDown);

  const isLoadingAll =
    (docsQuery.isPending || bindingsQuery.isPending || briefingRunsQuery.isPending) &&
    unifiedItems.length === 0 &&
    snoozedItems.length === 0;

  const isEmptyInboxZero =
    !docsQuery.isPending &&
    !bindingsQuery.isPending &&
    !briefingRunsQuery.isPending &&
    unifiedItems.length === 0 &&
    snoozedItems.length === 0;

  return {
    t,
    navigation,
    isReadOnly,
    effectiveTheme,
    isMdUp,
    todayStr,
    spaces,
    allDocs,
    docsById,
    docTitlesRecord,
    inboxSpaceId,
    targetSpaces,
    activeTab,
    setActiveTab,
    filterText,
    setFilterText,
    tabCounts,
    unifiedItems,
    snoozedItems,
    filteredItems,
    exitingItemIds,
    selectedItemId,
    setSelectedItemId,
    selectItemAndSyncUrl,
    selectedItem,
    selectedFullDoc,
    selectedDocDetailQuery,
    reviewFullDoc,
    reviewRevisionsQuery,
    latestReviewRevision,
    previousReviewRevision,
    hasReviewDiff,
    rollbackConflictPrompt,
    setRollbackConflictPrompt,
    moveMenuOpen,
    setMoveMenuOpen,
    snoozePopoverOpen,
    setSnoozePopoverOpen,
    customSnoozeDate,
    setCustomSnoozeDate,
    dispatchTarget,
    setDispatchTarget,
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    isLoadingAll,
    isEmptyInboxZero,
    handleOpenWikilink,
    moveToSpaceMutation,
    archiveOutMutation,
    snoozeItemMutation,
    toggleUnreadMutation,
    clearReadMutation,
    convertToArticleMutation,
    trashMutation,
    applyReviewMutation,
    markReadMutation,
    undoBatchMutation,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    retryBindingMutation,
    archiveBindingMutation,
    retryBriefingMutation,
    dismissBriefingMutation,
  };
}
