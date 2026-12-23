import {
  asDocumentId,
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { useCallback, useEffect, useMemo } from "react";
import { useWorkspaceShellStore, type DispatchThreadTarget } from "../shell/workspace-shell-store.ts";
import type { useAppNavigation } from "../shell/navigation.ts";
import { getBindingAnchorNodeId } from "./inbox-binding-helpers.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { isArchivableBindingInboxItem, isDocBackedInboxItem } from "./inbox-kind-registry.ts";
import type { useInboxAgentControl } from "./useInboxAgentControl.ts";
import type { useInboxTriageMutations } from "./useInboxTriageMutations.ts";

/**
 * Single `E`/right-click dismiss contract shared by rows, empty states, and the detail pane.
 * Each inbox kind maps to exactly one destructive affordance and is guarded by its own pending flag.
 */
export function useInboxDismissItem(params: {
  readonly isReadOnly: boolean;
  readonly agentControl: ReturnType<typeof useInboxAgentControl>;
  readonly archiveOutMutation: ReturnType<typeof useInboxTriageMutations>["archiveOutMutation"];
}) {
  const { agentControl, archiveOutMutation, isReadOnly } = params;
  return useCallback(
    (item: UnifiedInboxEntry): void => {
      if (isReadOnly) return;
      if (item.kind === "briefing_failed") {
        if (!agentControl.dismissBriefingMutation.isPending) {
          agentControl.dismissBriefingMutation.mutate(item.briefingRun.id);
        }
        return;
      }
      if (isArchivableBindingInboxItem(item)) {
        if (!agentControl.archiveBindingMutation.isPending) {
          agentControl.archiveBindingMutation.mutate(item.binding.id);
        }
        return;
      }
      if (isDocBackedInboxItem(item)) {
        if (!archiveOutMutation.isPending) archiveOutMutation.mutate(item.doc);
      }
    },
    [agentControl, archiveOutMutation, isReadOnly],
  );
}

/** Dispatch to ADE resolves the owning document for both doc-backed and thread-backed rows. */
export function useInboxDispatchItem() {
  return useCallback((item: UnifiedInboxEntry): void => {
    const target = resolveDispatchTarget(item);
    if (!target) return;
    useWorkspaceShellStore.getState().openDispatchAdeDialog(target);
  }, []);
}

function resolveDispatchTarget(item: UnifiedInboxEntry): DispatchThreadTarget | null {
  if (item.kind === "digest" || item.kind === "clip") {
    return {
      target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: item.doc.id },
      spaceId: item.doc.spaceId,
      title: item.doc.title,
      excerpt: item.doc.excerpt,
    };
  }
  if (!("binding" in item)) return null;
  return {
    target: item.binding.target,
    spaceId: item.binding.spaceId,
    title: item.binding.targetTitle || item.title,
    nodeId: getBindingAnchorNodeId(item.binding) ?? undefined,
    excerpt: item.subtitle,
  };
}

/** `[[wikilink]]` resolution inside inbox bodies; trashed documents never match. */
export function useInboxOpenWikilink(params: {
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly allDocs: readonly DocumentSummary[];
}) {
  const { allDocs, navigation } = params;
  return useMemo(
    () => (targetSlugOrTitle: string) => {
      const matched = findWorkspaceDocByTarget(
        allDocs.filter((d) => d.trashedAt === null),
        targetSlugOrTitle,
        (doc) => resolveDocumentDisplayTitle(doc),
      );
      if (matched) navigation.openSidePeek(asDocumentId(matched.id));
    },
    [allDocs, navigation],
  );
}

/**
 * Keeps exactly one selected row: while loading the URL wins, otherwise the first visible row is
 * adopted on desktop and cleared on mobile where the detail pane is a separate route.
 */
export function useInboxSelectionSync(params: {
  readonly isLoading: boolean;
  readonly filteredItems: readonly UnifiedInboxEntry[];
  readonly selectedItemId: string | null;
  readonly effectiveUrlItemId: string | null | undefined;
  readonly isMdUp: boolean;
  readonly setSelectedItemId: (itemId: string | null) => void;
  readonly setLocalSelectedItemId: (itemId: string | null) => void;
}) {
  const {
    effectiveUrlItemId,
    filteredItems,
    isLoading,
    isMdUp,
    selectedItemId,
    setLocalSelectedItemId,
    setSelectedItemId,
  } = params;

  useEffect(() => {
    if (isLoading && !effectiveUrlItemId) return;
    if (filteredItems.length === 0) {
      setSelectedItemId(null);
      return;
    }
    const keepsCurrent = filteredItems.some((item) => item.id === selectedItemId);
    if (selectedItemId && keepsCurrent) return;
    setSelectedItemId(isMdUp ? (filteredItems[0]?.id ?? null) : null);
  }, [
    effectiveUrlItemId,
    filteredItems,
    isMdUp,
    isLoading,
    selectedItemId,
    setLocalSelectedItemId,
    setSelectedItemId,
  ]);
}
