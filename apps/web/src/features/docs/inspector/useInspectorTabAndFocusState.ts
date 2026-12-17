import type { DocumentId, DocumentRevision } from "@inkade/core";
import { useEffect, useRef, useState } from "react";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../../shell/route-meta.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import type { InspectorActivityFilter } from "./InspectorActivityThreadsTab.tsx";

export type CanonicalInspectorTab = "outline" | "annotations" | "relations" | "activity";

function normalizeInspectorTab(
  tab: InspectorPrimaryTab | undefined,
  focusSubTarget: InspectorFocusSubTarget | null,
): CanonicalInspectorTab {
  if (tab === "outline" || tab === "annotations" || tab === "relations" || tab === "activity") {
    return tab;
  }
  if (
    focusSubTarget === "share" ||
    focusSubTarget === "threads" ||
    focusSubTarget === "revisions" ||
    focusSubTarget === "all"
  ) {
    return "activity";
  }
  return "outline";
}

export function useInspectorTabAndFocusState({
  documentId,
  controlledTab,
  onActiveTabChange,
  focusSubTarget,
  focusSeq,
  onOpenShare,
}: {
  readonly documentId: DocumentId | null;
  readonly controlledTab?: InspectorPrimaryTab | undefined;
  readonly onActiveTabChange?: ((tab: InspectorPrimaryTab) => void) | undefined;
  readonly focusSubTarget: InspectorFocusSubTarget | null;
  readonly focusSeq: number;
  readonly onOpenShare: () => void;
}) {
  const [internalTab, setInternalTab] = useState<CanonicalInspectorTab>(() =>
    normalizeInspectorTab(controlledTab, focusSubTarget),
  );
  const isControlled = controlledTab !== undefined && onActiveTabChange !== undefined;
  const activeTab = isControlled
    ? normalizeInspectorTab(controlledTab, focusSubTarget)
    : internalTab;
  const setActiveTab = (next: InspectorPrimaryTab): void => {
    const normalized = normalizeInspectorTab(next, focusSubTarget);
    setInternalTab(normalized);
    onActiveTabChange?.(normalized);
  };

  const [activityFilter, setActivityFilter] = useState<InspectorActivityFilter>("all");
  const [selectedRevision, setSelectedRevision] = useState<DocumentRevision | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const handledFocusSeqRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedRevision(null);
  }, [documentId]);

  useEffect(() => {
    if (!focusSubTarget) return;
    if (handledFocusSeqRef.current === focusSeq) return;
    handledFocusSeqRef.current = focusSeq;
    if (focusSubTarget === "share") {
      setInternalTab("activity");
      onOpenShare();
    } else if (focusSubTarget === "revisions") {
      setInternalTab("activity");
      setActivityFilter("revisions");
    }
    else if (focusSubTarget === "threads") setActivityFilter("all");
    else if (focusSubTarget === "all") setActivityFilter("all");
    useWorkspaceShellStore.getState().clearInspectorFocusSubTarget();
  }, [focusSubTarget, focusSeq, onOpenShare]);

  return {
    activeTab,
    setActiveTab,
    activityFilter,
    setActivityFilter,
    selectedRevision,
    setSelectedRevision,
    dispatchTarget,
    setDispatchTarget,
  };
}
