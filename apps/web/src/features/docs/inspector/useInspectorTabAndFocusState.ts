import type { DocumentId, DocumentRevision } from "@inkade/core";
import { useEffect, useState } from "react";
import type { DispatchAdeTarget } from "../../shell/DispatchAdeDialog.tsx";
import type { InspectorFocusSubTarget, InspectorPrimaryTab } from "../../shell/route-meta.ts";
import type { InspectorActivityFilter } from "./InspectorActivityThreadsTab.tsx";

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
  const [internalTab, setInternalTab] = useState<InspectorPrimaryTab>("properties");
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = (next: InspectorPrimaryTab): void => {
    setInternalTab(next);
    onActiveTabChange?.(next);
  };

  const [activityFilter, setActivityFilter] = useState<InspectorActivityFilter>("all");
  const [selectedRevision, setSelectedRevision] = useState<DocumentRevision | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);

  useEffect(() => {
    setSelectedRevision(null);
  }, [documentId]);

  useEffect(() => {
    if (!focusSubTarget) return;
    if (focusSubTarget === "share") onOpenShare();
    else if (focusSubTarget === "revisions") setActivityFilter("revisions");
    else if (focusSubTarget === "all") setActivityFilter("all");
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
