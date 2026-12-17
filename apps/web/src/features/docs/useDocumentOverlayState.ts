import type { AdeThreadBinding } from "@inkade/core";
import { useCallback, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import type { InspectorOpenTarget } from "../shell/route-meta.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { ShareExpiryPreset } from "./inspector/helpers.ts";

export function useDocumentOverlayState(isReadOnly: boolean) {
  const [findOpen, setFindOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareExpiry, setShareExpiry] = useState<ShareExpiryPreset>("7d");
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [backlinksExpanded, setBacklinksExpanded] = useState(false);

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (!isReadOnly) dispatchOrOpenThreadDialog(target, setDispatchTarget);
    },
    [isReadOnly],
  );
  const openBindingTarget = useCallback((binding: AdeThreadBinding) => openBindingInHostOrTab(binding), []);
  const openInspectorTarget = useCallback(
    (target: InspectorOpenTarget = "outline") => useWorkspaceShellStore.getState().openInspectorTab(target),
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
    shareExpiry,
    setShareExpiry,
    presentationOpen,
    setPresentationOpen,
    typographyOpen,
    setTypographyOpen,
    backlinksExpanded,
    setBacklinksExpanded,
    openDispatch,
    openBindingTarget,
    openInspectorTarget,
    handleOpenThreadsTab,
  };
}
