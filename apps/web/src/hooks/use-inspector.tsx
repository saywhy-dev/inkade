import type { DocumentRecord } from "@inkade/core";
import type { WorkspaceRightRailKind } from "@inkade/views";
import type React from "react";
import { createContext, useCallback, useContext, useMemo, useState } from "react";

export type InspectorTab = "threads" | "backlinks" | "revisions" | "activity";

export interface InspectorTarget {
  readonly document: DocumentRecord | null;
  readonly selectedNodeId?: string | null | undefined;
}

interface InspectorContextValue {
  readonly activeRightRail: WorkspaceRightRailKind | null;
  readonly setActiveRightRail: React.Dispatch<
    React.SetStateAction<WorkspaceRightRailKind | null>
  >;
  readonly toggleRightRail: (kind: WorkspaceRightRailKind) => void;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggleOpen: () => void;
  readonly activeTab: InspectorTab;
  readonly setActiveTab: (tab: InspectorTab) => void;
  readonly target: InspectorTarget;
  readonly setTarget: (target: InspectorTarget) => void;
  readonly openWithTab: (tab: InspectorTab) => void;
}

const InspectorContext = createContext<InspectorContextValue | null>(null);

export function InspectorProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const [activeRightRail, setActiveRightRail] = useState<WorkspaceRightRailKind | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>("threads");
  const [target, setTarget] = useState<InspectorTarget>({ document: null, selectedNodeId: null });

  const open = activeRightRail === "inspector";

  const setOpen = useCallback((next: boolean) => {
    setActiveRightRail((prev) => (next ? "inspector" : prev === "inspector" ? null : prev));
  }, []);

  const toggleRightRail = useCallback((kind: WorkspaceRightRailKind) => {
    setActiveRightRail((prev) => (prev === kind ? null : kind));
  }, []);

  const toggleOpen = useCallback(() => {
    toggleRightRail("inspector");
  }, [toggleRightRail]);

  const openWithTab = useCallback((tab: InspectorTab) => {
    setActiveTab(tab);
    setActiveRightRail("inspector");
  }, []);

  const value = useMemo<InspectorContextValue>(
    () => ({
      activeRightRail,
      setActiveRightRail,
      toggleRightRail,
      open,
      setOpen,
      toggleOpen,
      activeTab,
      setActiveTab,
      target,
      setTarget,
      openWithTab,
    }),
    [
      activeRightRail,
      toggleRightRail,
      open,
      setOpen,
      toggleOpen,
      activeTab,
      target,
      openWithTab,
    ],
  );

  return <InspectorContext.Provider value={value}>{children}</InspectorContext.Provider>;
}

export function useInspector(): InspectorContextValue {
  const ctx = useContext(InspectorContext);
  if (!ctx) {
    throw new Error("useInspector must be used within InspectorProvider");
  }
  return ctx;
}
