import {
  type AdeKind,
  type AdeThreadBinding,
  type AgentSteeringMode,
  detectBindingConflicts,
  type DocumentId,
  type DocumentSummary,
  type ThreadBindingId,
  type ThreadConflictItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeProjects,
  useInkadeTasks,
  useSessionCapabilities,
} from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import {
  buildEntityTitleMap,
  computeThreadsListModel,
  getBindingEntityKey,
  type ThreadsAskView,
} from "./thread-projections.ts";
import type { ThreadsViewMode, ThreadsViewProps } from "./types.ts";
import { useThreadsMutations } from "./useThreadsMutations.ts";

function collectAvailableHostKinds(bindings: readonly AdeThreadBinding[]): AdeKind[] {
  const kinds = new Set<AdeKind>();
  for (const binding of bindings) {
    if (binding.adeKind) kinds.add(binding.adeKind);
  }
  return [...kinds].sort((a, b) => {
    if (a === "any") return -1;
    if (b === "any") return 1;
    return a.localeCompare(b);
  });
}

function filterBindingConflicts(params: {
  readonly conflicts: readonly ThreadConflictItem[];
  readonly focusedConflictEntityKey: string | null;
  readonly kindFilter: AdeKind;
  readonly searchText: string;
  readonly entityTitlesByKey: ReadonlyMap<string, string>;
}): ThreadConflictItem[] {
  const q = params.searchText.trim().toLowerCase();
  return params.conflicts.filter((conflict) => {
    if (params.focusedConflictEntityKey && conflict.entityKey !== params.focusedConflictEntityKey) {
      return false;
    }
    const matchesKind =
      params.kindFilter === "all" || conflict.bindings.some((b) => b.adeKind === params.kindFilter);
    if (!matchesKind) return false;
    if (!q) return true;
    const targetTitle =
      params.entityTitlesByKey.get(conflict.entityKey) ??
      conflict.bindings.find((b) => b.targetTitle)?.targetTitle ??
      "";
    return (
      targetTitle.toLowerCase().includes(q) ||
      conflict.bindings.some(
        (b) => b.title.toLowerCase().includes(q) || (b.lastSummary ?? "").toLowerCase().includes(q),
      )
    );
  });
}

function filterAndSortBindings(
  bindings: readonly AdeThreadBinding[],
  kindFilter: AdeKind,
  searchText: string,
  entityTitlesByKey: ReadonlyMap<string, string>,
): AdeThreadBinding[] {
  const q = searchText.trim().toLowerCase();
  return bindings
    .filter((b) => (kindFilter === "all" ? true : b.adeKind === kindFilter))
    .filter((b) => {
      if (!q) return true;
      const targetTitle = b.targetTitle ?? entityTitlesByKey.get(getBindingEntityKey(b)) ?? "";
      return (
        b.title.toLowerCase().includes(q) ||
        (b.lastSummary ?? "").toLowerCase().includes(q) ||
        b.externalThreadId.toLowerCase().includes(q) ||
        targetTitle.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => b.lastSyncedAt.localeCompare(a.lastSyncedAt));
}

/**
 * Resolves the detail pane binding without ever swapping in a different thread than the one the
 * operator picked. A selection filtered out of `visibleBindings` resolves to `null` (empty state)
 * instead of silently rendering the newest visible thread; the newest thread is only auto-previewed
 * when nothing is selected at all.
 */
export function resolveSelectedVisibleBinding<T extends { readonly id: string; readonly lastSyncedAt: string }>(
  visibleBindings: readonly T[],
  selectedId: string | null,
): T | null {
  if (selectedId) return visibleBindings.find((binding) => binding.id === selectedId) ?? null;
  return [...visibleBindings].sort((a, b) => (a.lastSyncedAt < b.lastSyncedAt ? 1 : -1))[0] ?? null;
}

function useThreadsUrlAndFilterState({
  urlState,
  onUrlStateChange,
}: Pick<ThreadsViewProps, "urlState" | "onUrlStateChange">) {
  const { preferences, updatePreferences } = useUserPreferences();
  const [searchText, setSearchTextState] = useState<string>(() => urlState?.q ?? "");
  const [localAskView, setLocalAskView] = useState<ThreadsAskView>(() => urlState?.askView ?? "all");
  const [localSelectedId, setLocalSelectedId] = useState<ThreadBindingId | null>(
    () => urlState?.selectedId ?? null,
  );
  const [focusedConflictEntityKey, setFocusedConflictEntityKey] = useState<string | null>(null);

  const prevUrlQRef = useRef(urlState?.q);
  const prevUrlAskViewRef = useRef(urlState?.askView);
  const prevUrlSelectedIdRef = useRef(urlState?.selectedId);
  useEffect(() => {
    if (urlState?.q !== prevUrlQRef.current) {
      prevUrlQRef.current = urlState?.q;
      setSearchTextState(urlState?.q ?? "");
    }
    if (urlState?.askView !== prevUrlAskViewRef.current) {
      prevUrlAskViewRef.current = urlState?.askView;
      setLocalAskView(urlState?.askView ?? "all");
    }
    if (urlState?.selectedId !== prevUrlSelectedIdRef.current) {
      prevUrlSelectedIdRef.current = urlState?.selectedId;
      setLocalSelectedId(urlState?.selectedId ?? null);
    }
  }, [urlState?.askView, urlState?.q, urlState?.selectedId]);

  const askView: ThreadsAskView = urlState?.askView ?? localAskView;
  const selectedId: ThreadBindingId | null =
    urlState?.selectedId !== undefined ? urlState.selectedId : localSelectedId;
  const kindFilter: AdeKind = urlState?.host ?? preferences.threads.hostFilter;
  const viewMode: ThreadsViewMode = urlState?.mode ?? preferences.threads.viewMode;

  const setViewMode = (next: ThreadsViewMode): void => {
    updatePreferences({ threads: { viewMode: next } });
    onUrlStateChange?.({ mode: next });
  };
  const setKindFilter = (next: AdeKind): void => {
    updatePreferences({ threads: { hostFilter: next } });
    onUrlStateChange?.({ host: next === "all" ? undefined : next });
  };
  const setSearchText = (next: string): void => {
    setSearchTextState(next);
    onUrlStateChange?.({ q: next.trim() ? next : undefined });
  };
  const setAskView = useCallback(
    (updater: ThreadsAskView | ((prev: ThreadsAskView) => ThreadsAskView)) => {
      const next = typeof updater === "function" ? updater(askView) : updater;
      setLocalAskView(next);
      onUrlStateChange?.({ askView: next === "all" ? undefined : next });
    },
    [askView, onUrlStateChange],
  );
  const setSelectedId = useCallback(
    (next: ThreadBindingId | null) => {
      setLocalSelectedId(next);
      onUrlStateChange?.({ selectedId: next ?? undefined });
    },
    [onUrlStateChange],
  );

  return {
    updatePreferences,
    canvasWidth: preferences.layout.workspaceCanvasWidth,
    searchText,
    setSearchText,
    askView,
    setAskView,
    selectedId,
    setSelectedId,
    focusedConflictEntityKey,
    setFocusedConflictEntityKey,
    kindFilter,
    setKindFilter,
    viewMode,
    setViewMode,
  };
}

export function useThreadsWorkspace({
  readonly: readonlyProp,
  urlState,
  onUrlStateChange,
}: ThreadsViewProps = {}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const embedReadOnly = useReadOnlyMode(readonlyProp);
  const sessionCaps = useSessionCapabilities();
  const isReadOnly =
    readonlyProp !== undefined
      ? Boolean(readonlyProp)
      : embedReadOnly || sessionCaps.isOperatorReadOnly;
  const filters = useThreadsUrlAndFilterState({ urlState, onUrlStateChange });
  const [steeringDraftById, setSteeringDraftById] = useState<Readonly<Record<ThreadBindingId, string>>>({});
  const [steeringModeById, setSteeringModeById] = useState<Readonly<Record<ThreadBindingId, AgentSteeringMode>>>({});
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(() => new Set());
  const rowRefs = useRef<Map<ThreadBindingId, HTMLElement>>(new Map());
  const scrollToBindingIdRef = useRef<((id: ThreadBindingId) => void) | null>(null);

  const handleCloseDetail = useCallback(() => {
    const closingId = filters.selectedId;
    filters.setSelectedId(null);
    if (closingId) {
      scrollToBindingIdRef.current?.(closingId);
      window.requestAnimationFrame(() => rowRefs.current.get(closingId)?.focus({ preventScroll: true }));
    }
  }, [filters]);

  const bindingsQuery = useWorkspaceThreadBindings({});
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const tasksQuery = useInkadeTasks({ limit: 200 });
  const projectsQuery = useInkadeProjects();
  const mutations = useThreadsMutations({ isReadOnly, setRecentApprovalIds, setSteeringDraftById });

  const availableHostKinds = useMemo(() => collectAvailableHostKinds(bindingsQuery.data ?? []), [bindingsQuery.data]);
  const docMap = useMemo<ReadonlyMap<DocumentId, DocumentSummary>>(
    () => new Map((docsQuery.data ?? []).map((d) => [d.id, d])),
    [docsQuery.data],
  );
  const entityTitlesByKey = useMemo(
    () =>
      buildEntityTitleMap({
        docs: docsQuery.data ?? [],
        bindings: bindingsQuery.data ?? [],
        tasks: tasksQuery.data ?? [],
        projects: projectsQuery.data ?? [],
      }),
    [bindingsQuery.data, docsQuery.data, projectsQuery.data, tasksQuery.data],
  );
  const conflicts = useMemo(() => detectBindingConflicts(bindingsQuery.data ?? []), [bindingsQuery.data]);
  const filteredConflicts = useMemo(
    () =>
      filterBindingConflicts({
        conflicts,
        focusedConflictEntityKey: filters.focusedConflictEntityKey,
        kindFilter: filters.kindFilter,
        searchText: filters.searchText,
        entityTitlesByKey,
      }),
    [conflicts, entityTitlesByKey, filters.focusedConflictEntityKey, filters.kindFilter, filters.searchText],
  );
  const filteredBindings = useMemo(
    () => filterAndSortBindings(bindingsQuery.data ?? [], filters.kindFilter, filters.searchText, entityTitlesByKey),
    [bindingsQuery.data, entityTitlesByKey, filters.kindFilter, filters.searchText],
  );
  const { askCounts, visibleBindings, flatRows } = useMemo(
    () =>
      computeThreadsListModel({
        filteredBindings,
        askView: filters.askView,
        entityTitlesByKey,
        unboundLabel: t("threads.groupUnbound"),
      }),
    [entityTitlesByKey, filteredBindings, filters.askView, t],
  );
  const selectedBinding = resolveSelectedVisibleBinding(visibleBindings, filters.selectedId);

  return {
    t,
    navigation,
    isReadOnly,
    capabilities: sessionCaps.capabilities,
    ...filters,
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    recentApprovalIds,
    bindingsQuery,
    availableHostKinds,
    ...mutations,
    docMap,
    entityTitlesByKey,
    conflicts,
    filteredConflicts,
    filteredBindings,
    askCounts,
    visibleBindings,
    flatRows,
    selectedBinding,
    rowRefs,
    scrollToBindingIdRef,
    handleCloseDetail,
  };
}

export type ThreadsWorkspaceState = ReturnType<typeof useThreadsWorkspace>;
