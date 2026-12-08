import type { AdeThreadBinding } from "@inkade/core";
import { useCallback, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import type { InspectorOpenTarget } from "../shell/route-meta.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";

export function useDocumentOverlayState(isReadOnly: boolean) {
  const [findOpen, setFindOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (!isReadOnly) dispatchOrOpenThreadDialog(target, setDispatchTarget);
    },
    [isReadOnly],
  );
  const openBindingTarget = useCallback((binding: AdeThreadBinding) => openBindingInHostOrTab(binding), []);
  const openInspectorTarget = useCallback(
    (target: InspectorOpenTarget = "properties") => useWorkspaceShellStore.getState().openInspectorTab(target),
    [],
  );
  const handleOpenThreadsTab = useCallback(() => openInspectorTarget("threads"), [openInspectorTarget]);

  return {
    findOpen,
    setFindOpen,
    dispatchTarget,
    setDispatchTarget,
    mobileTocOpen,
    setMobileTocOpen,
    shareOpen,
    setShareOpen,
    presentationOpen,
    setPresentationOpen,
    typographyOpen,
    setTypographyOpen,
    openDispatch,
    openBindingTarget,
    openInspectorTarget,
    handleOpenThreadsTab,
  };
}
