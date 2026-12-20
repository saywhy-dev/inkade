import type { DocumentSummary, Space, SpaceId, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeAuditBatches,
  useInkadeBriefingRuns,
  useInkadeInboxFeed,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useSessionCapabilities,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type {
  MobileHeaderSyncStatus,
  MobileSegmentedOption,
} from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import {
  readReadingProgressMap,
  subscribeReadingProgress,
} from "../../storage/reading-progress.ts";
import { useAppStore } from "../../store/app-store.ts";
import {
  buildMobileUnifiedInbox,
  extractMobileInboxFeed,
  filterInboxItemsBySegment,
  mergeMobileInboxDocs,
  resolveInboxSpaceId,
  type MobileInboxEntry,
  type MobileInboxSegment,
} from "./inbox-helpers.ts";
import { useMobileInboxActions } from "./useMobileInboxActions.ts";
import { TOKEN_PERMISSIONS } from "@inkade/core";

function resolveInboxSyncStatus(input: {
  readonly isOnline: boolean;
  readonly isSyncing: boolean;
  readonly conflictCount: number;
}): MobileHeaderSyncStatus {
  if (input.conflictCount > 0) return "conflicts";
  if (!input.isOnline) return "offline";
  if (input.isSyncing) return "syncing";
  return "synced";
}

function buildInboxSegmentOptions(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  counts: {
    readonly pending: number;
    readonly clips: number;
    readonly snoozed: number;
    readonly syncIssueCount: number;
  },
): readonly MobileSegmentedOption<MobileInboxSegment>[] {
  return [
    {
      value: "pending",
      label: t("mobile.inbox.tabPending"),
      count: counts.pending > 0 ? counts.pending : undefined,
      testID: "inbox-seg-pending",
    },
    {
      value: "clips",
      label: t("mobile.inbox.tabClips"),
      count: counts.clips > 0 ? counts.clips : undefined,
      testID: "inbox-seg-clips",
    },
    {
      value: "snoozed",
      label: t("mobile.inbox.tabSnoozed"),
      count: counts.snoozed > 0 ? counts.snoozed : undefined,
      testID: "inbox-seg-snoozed",
    },
    {
      value: "sync",
      label: t("mobile.inbox.tabSync"),
      count: counts.syncIssueCount > 0 ? counts.syncIssueCount : undefined,
      testID: "inbox-seg-sync",
    },
  ];
}

export interface UseInboxTabStateOptions {
  readonly initialTab?: string | undefined;
  readonly initialThreadId?: string | undefined;
}

function resolveInitialInboxSegment(options?: UseInboxTabStateOptions): MobileInboxSegment {
  const rawTab = options?.initialTab?.trim();
  if (rawTab === "pending" || rawTab === "clips" || rawTab === "snoozed" || rawTab === "sync") {
    return rawTab;
  }
  return "pending";
}

export function useInboxTabState(options?: UseInboxTabStateOptions) {
  const { t } = useInkadeTranslation();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connection = useAppStore((s) => s.connection);
  const whoami = connection.status === "connected" ? connection.whoami : null;
  const sessionCaps = useSessionCapabilities(
    isConnected && isOnline ? { enabled: true } : { whoami },
  );
  const isOperatorReadOnly =
    !isConnected ||
    sessionExpired ||
    (isOnline && (sessionCaps.isPending || sessionCaps.isError)) ||
    sessionCaps.isOperatorReadOnly;
  const isAdminPrincipal =
    whoami?.scope.permission === TOKEN_PERMISSIONS.byKey.Admin && whoami.scope.spaceIds === "*";

  const [segment, setSegment] = useState<MobileInboxSegment>(() =>
    resolveInitialInboxSegment(options),
  );
  const focusedThreadId = options?.initialThreadId?.trim() || null;

  useEffect(() => {
    const rawTab = options?.initialTab?.trim();
    if (rawTab === "pending" || rawTab === "clips" || rawTab === "snoozed" || rawTab === "sync") {
      setSegment(rawTab);
    } else if (focusedThreadId) {
      setSegment("pending");
    }
  }, [focusedThreadId, options?.initialTab]);
  const [activeClip, setActiveClip] = useState<DocumentSummary | null>(null);
  const [movingDoc, setMovingDoc] = useState<DocumentSummary | null>(null);
  const [archiveNoteTarget, setArchiveNoteTarget] = useState<DocumentSummary | null>(null);
  const [savingArchiveNote, setSavingArchiveNote] = useState(false);
  const [archiveNoteError, setArchiveNoteError] = useState<string | null>(null);
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [refreshing, setRefreshing] = useState(false);
  const readingProgressMap = useSyncExternalStore(
    subscribeReadingProgress,
    readReadingProgressMap,
    readReadingProgressMap,
  );

  const handleOpenArchiveNote = useCallback((doc: DocumentSummary) => {
    setArchiveNoteError(null);
    setActiveClip(null);
    setMovingDoc(null);
    setArchiveNoteTarget(doc);
  }, []);

  const handleApprovalChanged = useCallback((bindingId: ThreadBindingId) => {
    setRecentApprovalIds((prev) => {
      const next = new Set(prev);
      next.add(bindingId);
      return next;
    });
  }, []);

  const handleApprovalUndone = useCallback((bindingId: ThreadBindingId) => {
    setRecentApprovalIds((prev) => {
      const next = new Set(prev);
      next.delete(bindingId);
      return next;
    });
  }, []);

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const threadsQuery = useInkadeThreadBindings({}, { enabled: isConnected });
  const briefingRunsQuery = useInkadeBriefingRuns({ limit: 50 }, { enabled: isConnected });
  const inboxFeedQuery = useInkadeInboxFeed(
    { limit: 50, includeRead: true },
    { enabled: isConnected },
  );
  const auditBatchesQuery = useInkadeAuditBatches(20, {
    enabled: isConnected && isAdminPrincipal,
  });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const actions = useMobileInboxActions({
    isOperatorReadOnly,
    onOpenArchiveNote: handleOpenArchiveNote,
    onApprovalChanged: handleApprovalChanged,
    onApprovalUndone: handleApprovalUndone,
  });

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((space) => [space.id, space])),
    [activeSpaces],
  );
  const inboxSpaceId = useMemo(() => resolveInboxSpaceId(activeSpaces), [activeSpaces]);
  const feedExtracted = useMemo(
    () => extractMobileInboxFeed(inboxFeedQuery.data),
    [inboxFeedQuery.data],
  );
  const allDocs = useMemo(
    () => mergeMobileInboxDocs(docsQuery.documents, feedExtracted.docs),
    [docsQuery.documents, feedExtracted.docs],
  );
  const unifiedInbox = useMemo(
    () =>
      buildMobileUnifiedInbox({
        docs: allDocs,
        bindings: threadsQuery.data ?? [],
        briefingRuns: briefingRunsQuery.data ?? [],
        commentReplies: feedExtracted.commentReplies,
        syncConflicts: conflicts,
        auditBatches: auditBatchesQuery.data ?? [],
        recentApprovalIds,
        inboxSpaceId,
        nowMs: Date.now(),
      }),
    [
      allDocs,
      auditBatchesQuery.data,
      briefingRunsQuery.data,
      conflicts,
      feedExtracted.commentReplies,
      inboxSpaceId,
      recentApprovalIds,
      threadsQuery.data,
    ],
  );
  const allEntries = useMemo<readonly MobileInboxEntry[]>(
    () => [...unifiedInbox.pending, ...unifiedInbox.clips, ...unifiedInbox.snoozed],
    [unifiedInbox],
  );
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const syncIssueCount =
    conflictCount + Math.max(deadLetterMutationCount, syncState?.deadLetterCount ?? 0);
  const visibleItems = useMemo(
    () => filterInboxItemsBySegment(allEntries, segment),
    [allEntries, segment],
  );
  const segmentOptions = useMemo(
    () =>
      buildInboxSegmentOptions(t, {
        pending: unifiedInbox.counts.pending,
        clips: unifiedInbox.counts.clips,
        snoozed: unifiedInbox.counts.snoozed,
        syncIssueCount,
      }),
    [syncIssueCount, t, unifiedInbox.counts.clips, unifiedInbox.counts.pending, unifiedInbox.counts.snoozed],
  );
  const totalItemsCount =
    unifiedInbox.counts.pending + unifiedInbox.counts.clips + unifiedInbox.counts.snoozed;

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void Promise.allSettled([
      docsQuery.refetch(),
      inboxFeedQuery.refetch(),
      threadsQuery.refetch(),
      briefingRunsQuery.refetch(),
    ]).finally(() => setRefreshing(false));
  }, [briefingRunsQuery, docsQuery, inboxFeedQuery, threadsQuery]);

  const handleMoveFromClipSheet = useCallback((doc: DocumentSummary) => {
    setActiveClip(null);
    setMovingDoc(doc);
  }, []);

  const handleSaveArchiveNote = useCallback(
    async (doc: DocumentSummary, noteMarkdown: string | null): Promise<boolean> => {
      setArchiveNoteError(null);
      setSavingArchiveNote(true);
      try {
        const saved = await actions.saveArchiveNote(doc, noteMarkdown);
        if (saved) {
          setArchiveNoteTarget(null);
        } else {
          setArchiveNoteError(t("document.actionFailed"));
        }
        return saved;
      } finally {
        setSavingArchiveNote(false);
      }
    },
    [actions, t],
  );

  const closeArchiveNote = useCallback(() => {
    if (savingArchiveNote) return;
    setArchiveNoteError(null);
    setArchiveNoteTarget(null);
  }, [savingArchiveNote]);

  return {
    segment,
    setSegment,
    focusedThreadId,
    isOperatorReadOnly,
    activeClip,
    setActiveClip,
    movingDoc,
    setMovingDoc,
    archiveNoteTarget,
    setArchiveNoteTarget,
    savingArchiveNote,
    archiveNoteError,
    closeArchiveNote,
    handleSaveArchiveNote,
    refreshing,
    hapticsEnabled,
    readingProgressMap,
    activeSpaces,
    spaceById,
    allEntries,
    visibleItems,
    totalItemsCount,
    unifiedInbox,
    segmentOptions,
    syncStatus: resolveInboxSyncStatus({
      isOnline,
      isSyncing: isSyncingQueue || syncState?.phase === "syncing",
      conflictCount,
    }),
    docsQuery,
    actions,
    handleRefresh,
    handleMoveFromClipSheet,
  };
}
