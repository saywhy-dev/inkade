import {
  type AdeKind,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentApprovalDecision,
  type AgentSteeringMode,
  detectBindingConflicts,
  type DocumentId,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeDocuments,
  useInkadeThreadBindings,
  useInkadeWhoami,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useReadOnlyMode } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import {
  buildDocumentTitleMap,
  computeThreadsListModel,
  type ThreadsAskView,
} from "./thread-projections.ts";
import type { ThreadsViewMode, ThreadsViewProps } from "./types.ts";

export function useThreadsWorkspace({
  readonly: readonlyProp,
  urlState,
  onUrlStateChange,
}: ThreadsViewProps = {}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;
  const queryClient = useQueryClient();

  const [searchText, setSearchTextState] = useState<string>(() => urlState?.q ?? "");
  const [askView, setAskView] = useState<ThreadsAskView>("all");
  const [selectedId, setSelectedId] = useState<ThreadBindingId | null>(null);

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

  const [focusedConflictDocId, setFocusedConflictDocId] = useState<DocumentId | null>(null);
  const [steeringDraftById, setSteeringDraftById] = useState<
    Readonly<Record<ThreadBindingId, string>>
  >({});
  const [steeringModeById, setSteeringModeById] = useState<
    Readonly<Record<ThreadBindingId, AgentSteeringMode>>
  >({});
  const [recentApprovalIds, setRecentApprovalIds] = useState<ReadonlySet<ThreadBindingId>>(
    () => new Set(),
  );

  const bindingsQuery = useInkadeThreadBindings({});
  const whoamiQuery = useInkadeWhoami();

  const scopePermission = whoamiQuery.data?.scope.permission;
  let scopeMode: "readonly" | "writable" | null = null;
  if (isReadOnly || scopePermission === "read") {
    scopeMode = "readonly";
  } else if (scopePermission) {
    scopeMode = "writable";
  }

  const availableHostKinds = useMemo(() => {
    const kinds = new Set<AdeKind>();
    for (const binding of bindingsQuery.data ?? []) {
      if (binding.adeKind) kinds.add(binding.adeKind);
    }
    return [...kinds].sort((a, b) => {
      if (a === "any") return -1;
      if (b === "any") return 1;
      return a.localeCompare(b);
    });
  }, [bindingsQuery.data]);

  const docsQuery = useInkadeDocuments({ limit: 300 });

  const invalidateThreadState = () => {
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "thread-bindings"] });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  };

  const updateBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly id: ThreadBindingId;
      readonly patch: { readonly status?: AdeThreadStatus; readonly unreadResult?: boolean };
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.threadBindings.update(vars.id, vars.patch);
    },
    onSuccess: invalidateThreadState,
    onError: (err) => inkadeNotifier.error(t("threads.updateFailed"), err),
  });

  const approveBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly id: ThreadBindingId;
      readonly approvalId?: string | undefined;
      readonly decision: AgentApprovalDecision;
      readonly note?: string | undefined;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.threadBindings.approve(vars.id, {
        ...(vars.approvalId ? { approvalId: vars.approvalId } : {}),
        decision: vars.decision,
        ...(vars.note ? { note: vars.note } : {}),
      });
    },
    onSuccess: (_data, vars) => {
      setRecentApprovalIds((prev) => new Set(prev).add(vars.id));
      invalidateThreadState();
      inkadeNotifier.success(t("agentControl.approvalSuccessToast"));
    },
    onError: (err) => {
      invalidateThreadState();
      inkadeNotifier.error(t("agentControl.approvalFailedToast"), err);
    },
  });

  const undoApprovalMutation = useMutation({
    mutationFn: async (binding: AdeThreadBinding) => {
      if (isReadOnly) throw new Error("Read-only mode");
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
    onSuccess: (_data, binding) => {
      setRecentApprovalIds((prev) => {
        const next = new Set(prev);
        next.delete(binding.id);
        return next;
      });
      invalidateThreadState();
      inkadeNotifier.success(t("agentControl.approvalUndoToast"));
    },
    onError: (err) => inkadeNotifier.error(t("agentControl.approvalFailedToast"), err),
  });

  const steerBindingMutation = useMutation({
    mutationFn: (vars: {
      readonly bindingId: ThreadBindingId;
      readonly text: string;
      readonly mode: AgentSteeringMode;
    }) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.threadBindings.steer(vars.bindingId, { text: vars.text, mode: vars.mode });
    },
    onSuccess: (_data, vars) => {
      setSteeringDraftById((prev) => ({ ...prev, [vars.bindingId]: "" }));
      invalidateThreadState();
      inkadeNotifier.success(t("agentControl.steeringSentToast"));
    },
    onError: (err) => inkadeNotifier.error(t("agentControl.steeringFailedToast"), err),
  });

  const deleteBindingMutation = useMutation({
    mutationFn: (id: ThreadBindingId) => {
      if (isReadOnly) throw new Error("Read-only mode");
      return client.threadBindings.delete(id);
    },
    onSuccess: () => {
      invalidateThreadState();
      inkadeNotifier.success(t("threads.unboundToast"));
    },
    onError: (err) => inkadeNotifier.error(t("threads.unbindFailed"), err),
  });

  const docMap = useMemo(
    () => new Map((docsQuery.data ?? []).map((d) => [d.id, d])),
    [docsQuery.data],
  );

  const docTitlesById = useMemo(
    () => buildDocumentTitleMap(docsQuery.data ?? [], bindingsQuery.data ?? []),
    [bindingsQuery.data, docsQuery.data],
  );

  const conflicts = useMemo(
    () => detectBindingConflicts(bindingsQuery.data ?? []),
    [bindingsQuery.data],
  );

  const filteredConflicts = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return conflicts.filter((conflict) => {
      if (focusedConflictDocId && conflict.documentId !== focusedConflictDocId) return false;
      const matchesKind =
        kindFilter === "all" || conflict.bindings.some((b) => b.adeKind === kindFilter);
      if (!matchesKind) return false;
      if (!q) return true;
      const docTitle =
        docTitlesById.get(conflict.documentId) ??
        conflict.bindings.find((b) => b.documentTitle)?.documentTitle ??
        docMap.get(conflict.documentId)?.title ??
        "";
      return (
        docTitle.toLowerCase().includes(q) ||
        conflict.bindings.some(
          (b) => b.title.toLowerCase().includes(q) || (b.lastSummary ?? "").toLowerCase().includes(q),
        )
      );
    });
  }, [conflicts, docMap, docTitlesById, focusedConflictDocId, kindFilter, searchText]);

  const filteredBindings = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return (bindingsQuery.data ?? [])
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
  }, [bindingsQuery.data, kindFilter, searchText, docMap]);

  const { askCounts, visibleBindings, flatRows } = useMemo(
    () =>
      computeThreadsListModel({
        filteredBindings,
        askView,
        docTitlesById,
        unboundLabel: t("threads.groupUnbound"),
      }),
    [askView, docTitlesById, filteredBindings, t],
  );

  const selectedBinding =
    visibleBindings.find((binding) => binding.id === selectedId) ??
    [...visibleBindings].sort((a, b) => (a.lastSyncedAt < b.lastSyncedAt ? 1 : -1))[0] ??
    null;

  return {
    t,
    navigation,
    scopeMode,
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
    updateBindingMutation,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
    deleteBindingMutation,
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
