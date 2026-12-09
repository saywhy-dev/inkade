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
  useInkadeThreadBindings,
  useInkadeWhoami,
} from "@inkade/sdk/react";
import { useMemo, useState } from "react";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import {
  buildDocumentTitleMap,
  computeThreadsListModel,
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
  readonly focusedConflictDocId: DocumentId | null;
  readonly kindFilter: AdeKind;
  readonly searchText: string;
  readonly docTitlesById: ReadonlyMap<string, string>;
  readonly docMap: ReadonlyMap<DocumentId, DocumentSummary>;
}): ThreadConflictItem[] {
  const q = params.searchText.trim().toLowerCase();
  return params.conflicts.filter((conflict) => {
    if (params.focusedConflictDocId && conflict.documentId !== params.focusedConflictDocId) return false;
    const matchesKind =
      params.kindFilter === "all" || conflict.bindings.some((b) => b.adeKind === params.kindFilter);
    if (!matchesKind) return false;
    if (!q) return true;
    const docTitle =
      params.docTitlesById.get(conflict.documentId) ??
      conflict.bindings.find((b) => b.documentTitle)?.documentTitle ??
      params.docMap.get(conflict.documentId)?.title ??
      "";
    return (
      docTitle.toLowerCase().includes(q) ||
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
  docMap: ReadonlyMap<DocumentId, DocumentSummary>,
): AdeThreadBinding[] {
  const q = searchText.trim().toLowerCase();
  return bindings
    .filter((b) => (kindFilter === "all" ? true : b.adeKind === kindFilter))
    .filter((b) => {
      if (!q) return true;
      const docTitle = b.documentTitle ?? docMap.get(b.documentId)?.title ?? "";
      return (
        b.title.toLowerCase().includes(q) ||
        (b.lastSummary ?? "").toLowerCase().includes(q) ||
        b.externalThreadId.toLowerCase().includes(q) ||
        docTitle.toLowerCase().includes(q)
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

export function useThreadsWorkspace({
  readonly: readonlyProp,
  urlState,
  onUrlStateChange,
}: ThreadsViewProps = {}) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

  const [searchText, setSearchTextState] = useState<string>(() => urlState?.q ?? "");
  const [askView, setAskView] = useState<ThreadsAskView>("all");
  const [selectedId, setSelectedId] = useState<ThreadBindingId | null>(null);
  const [focusedConflictDocId, setFocusedConflictDocId] = useState<DocumentId | null>(null);
  const [steeringDraftById, setSteeringDraftById] = useState<Readonly<Record<ThreadBindingId, string>>>({});
  const [steeringModeById, setSteeringModeById] = useState<Readonly<Record<ThreadBindingId, AgentSteeringMode>>>({});
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(() => new Set());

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

  const bindingsQuery = useInkadeThreadBindings({});
  const whoamiQuery = useInkadeWhoami();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const mutations = useThreadsMutations({ isReadOnly, setRecentApprovalIds, setSteeringDraftById });

  const availableHostKinds = useMemo(() => collectAvailableHostKinds(bindingsQuery.data ?? []), [bindingsQuery.data]);
  const docMap = useMemo(() => new Map((docsQuery.data ?? []).map((d) => [d.id, d])), [docsQuery.data]);
  const docTitlesById = useMemo(
    () => buildDocumentTitleMap(docsQuery.data ?? [], bindingsQuery.data ?? []),
    [bindingsQuery.data, docsQuery.data],
  );
  const conflicts = useMemo(() => detectBindingConflicts(bindingsQuery.data ?? []), [bindingsQuery.data]);
  const filteredConflicts = useMemo(
    () => filterBindingConflicts({ conflicts, focusedConflictDocId, kindFilter, searchText, docTitlesById, docMap }),
    [conflicts, docMap, docTitlesById, focusedConflictDocId, kindFilter, searchText],
  );
  const filteredBindings = useMemo(
    () => filterAndSortBindings(bindingsQuery.data ?? [], kindFilter, searchText, docMap),
    [bindingsQuery.data, kindFilter, searchText, docMap],
  );
  const { askCounts, visibleBindings, flatRows } = useMemo(
    () => computeThreadsListModel({ filteredBindings, askView, docTitlesById, unboundLabel: t("threads.groupUnbound") }),
    [askView, docTitlesById, filteredBindings, t],
  );
  const selectedBinding = resolveSelectedVisibleBinding(visibleBindings, selectedId);

  return {
    t,
    navigation,
    isReadOnly,
    scopePermission: whoamiQuery.data?.scope.permission,
    updatePreferences,
    canvasWidth,
    viewMode,
    setViewMode,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    askView,
    setAskView,
    selectedId,
    setSelectedId,
    setFocusedConflictDocId,
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    recentApprovalIds,
    bindingsQuery,
    availableHostKinds,
    ...mutations,
    docMap,
    docTitlesById,
    conflicts,
    filteredConflicts,
    filteredBindings,
    askCounts,
    visibleBindings,
    flatRows,
    selectedBinding,
  };
}

export type ThreadsWorkspaceState = ReturnType<typeof useThreadsWorkspace>;
