import type { DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeSpaces,
  useSyncConflicts,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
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
  buildMobileInboxItems,
  filterInboxItemsBySegment,
  resolveInboxSpaceId,
  type MobileInboxSegment,
} from "./inbox-helpers.ts";
import { useMobileInboxActions } from "./useMobileInboxActions.ts";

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
  allCount: number,
  clipsCount: number,
  syncIssueCount: number,
): readonly MobileSegmentedOption<MobileInboxSegment>[] {
  return [
    { value: "all", label: t("mobile.inbox.tabAll"), count: allCount > 0 ? allCount : undefined, testID: "inbox-seg-all" },
    { value: "clips", label: t("mobile.inbox.tabClips"), count: clipsCount > 0 ? clipsCount : undefined, testID: "inbox-seg-clips" },
    { value: "sync", label: t("mobile.inbox.tabSync"), count: syncIssueCount > 0 ? syncIssueCount : undefined, testID: "inbox-seg-sync" },
  ];
}

export function useInboxTabState() {
  const { t } = useInkadeTranslation();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [segment, setSegment] = useState<MobileInboxSegment>("all");
  const [activeClip, setActiveClip] = useState<DocumentSummary | null>(null);
  const [movingDoc, setMovingDoc] = useState<DocumentSummary | null>(null);
  const [archiveNoteTarget, setArchiveNoteTarget] = useState<DocumentSummary | null>(null);
  const [savingArchiveNote, setSavingArchiveNote] = useState(false);
  const [archiveNoteError, setArchiveNoteError] = useState<string | null>(null);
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

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const actions = useMobileInboxActions({ onOpenArchiveNote: handleOpenArchiveNote });

  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data ?? []), [spacesQuery.data]);
  const spaceById = useMemo(() => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])), [activeSpaces]);
  const inboxSpaceId = useMemo(() => resolveInboxSpaceId(activeSpaces), [activeSpaces]);
  const allItems = useMemo(
    () => buildMobileInboxItems(docsQuery.documents, { inboxSpaceId }),
    [docsQuery.documents, inboxSpaceId],
  );
  const clipsCount = useMemo(() => allItems.filter((item) => item.isClip).length, [allItems]);
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const syncIssueCount =
    conflictCount + Math.max(deadLetterMutationCount, syncState?.deadLetterCount ?? 0);
  const visibleItems = useMemo(() => filterInboxItemsBySegment(allItems, segment), [allItems, segment]);
  const segmentOptions = useMemo(
    () => buildInboxSegmentOptions(t, allItems.length, clipsCount, syncIssueCount),
    [allItems.length, clipsCount, syncIssueCount, t],
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void docsQuery.refetch().finally(() => setRefreshing(false));
  }, [docsQuery]);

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
    allItems,
    visibleItems,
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
