import type { AdeThreadBinding, DocumentId, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MobileSegmentedOption } from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { resolveMobileSyncDotStatus } from "../daily/daily-helpers.ts";
import {
  countThreadsByFilter,
  filterAndSortThreadBindings,
  findThreadBindingByDeepLink,
  resolveThreadFilterLabelKey,
  THREAD_FILTER_TABS,
  type ThreadFilterTab,
} from "./threads-helpers.ts";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function buildThreadSegmentOptions(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  counts: Readonly<Record<ThreadFilterTab, number>>,
): readonly MobileSegmentedOption<ThreadFilterTab>[] {
  return THREAD_FILTER_TABS.map((tab) => ({
    value: tab,
    label: t(resolveThreadFilterLabelKey(tab)),
    count: counts[tab] > 0 ? counts[tab] : undefined,
    testID: `threads-seg-${tab}`,
  }));
}

export function useThreadsTabState(params: {
  readonly ade?: string | string[] | undefined;
  readonly threadId?: string | string[] | undefined;
}) {
  const { t } = useInkadeTranslation();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const paramAde = firstParam(params.ade)?.trim() || null;
  const paramThreadId = firstParam(params.threadId)?.trim() || undefined;
  const [activeFilter, setActiveFilter] = useState<ThreadFilterTab>("all");
  const [adeFilter, setAdeFilter] = useState<string | null>(paramAde);
  const [selectedBinding, setSelectedBinding] = useState<AdeThreadBinding | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const openedDeepLinkThreadRef = useRef<string | null>(null);

  useEffect(() => {
    setAdeFilter(paramAde);
  }, [paramAde]);

  const syncState = useSyncEngineState();
  const threadsQuery = useInkadeThreadBindings();
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const docsQuery = useInfiniteInkadeDocuments({}, { enabled: isConnected });

  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data ?? []), [spacesQuery.data]);
  const spaceNameById = useMemo(
    () => new Map<SpaceId, string>(activeSpaces.map((space) => [space.id, space.name])),
    [activeSpaces],
  );
  const docSpaceById = useMemo(
    () => new Map<DocumentId, SpaceId>(docsQuery.documents.map((doc) => [doc.id, doc.spaceId])),
    [docsQuery.documents],
  );
  const allBindings = useMemo(() => threadsQuery.data ?? [], [threadsQuery.data]);
  const adeScopedBindings = useMemo(
    () =>
      adeFilter
        ? allBindings.filter((b) => b.adeKind.toLowerCase() === adeFilter.toLowerCase())
        : allBindings,
    [adeFilter, allBindings],
  );
  const counts = useMemo(() => countThreadsByFilter(adeScopedBindings), [adeScopedBindings]);
  const filteredBindings = useMemo(
    () => filterAndSortThreadBindings(allBindings, activeFilter, adeFilter),
    [activeFilter, adeFilter, allBindings],
  );

  useEffect(() => {
    if (!paramThreadId || allBindings.length === 0) return;
    if (openedDeepLinkThreadRef.current === paramThreadId) return;
    const match = findThreadBindingByDeepLink(allBindings, paramThreadId, paramAde ?? undefined);
    if (match) {
      openedDeepLinkThreadRef.current = paramThreadId;
      setSelectedBinding(match);
    }
  }, [allBindings, paramAde, paramThreadId]);

  const activeSelectedBinding = useMemo(() => {
    if (!selectedBinding) return null;
    return allBindings.find((b) => b.id === selectedBinding.id) ?? selectedBinding;
  }, [allBindings, selectedBinding]);
  const segmentOptions = useMemo(() => buildThreadSegmentOptions(t, counts), [counts, t]);

  const handleRefresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      await threadsQuery.refetch();
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setRefreshing(false);
    }
  }, [showToast, t, threadsQuery]);

  return {
    activeFilter,
    setActiveFilter,
    adeFilter,
    setAdeFilter,
    setSelectedBinding,
    activeSelectedBinding,
    activeSelectedDocSpaceId: activeSelectedBinding
      ? (docSpaceById.get(activeSelectedBinding.documentId) ?? null)
      : null,
    refreshing,
    hapticsEnabled,
    activeSpaces,
    spaceNameById,
    docSpaceById,
    allBindings,
    filteredBindings,
    segmentOptions,
    threadsQuery,
    docsQuery,
    syncStatus: resolveMobileSyncDotStatus({
      isOnline,
      syncPhase: syncState?.phase,
      conflictCount: syncState?.conflictCount ?? 0,
      isSyncingQueue,
    }),
    handleRefresh,
  };
}
