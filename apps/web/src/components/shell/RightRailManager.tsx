import type { AttachmentRecord, DocumentRecord, OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  ResizeHandle,
  ScrollArea,
} from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { lazy, Suspense, useCallback, useEffect } from "react";
import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { getInkadeClient, getStoredBearerToken } from "../../lib/api.ts";
import { showErrorToast } from "../../lib/undo.ts";

const LazyDocumentInspectorPanel = lazy(() =>
  import("../../features/docs/DocumentInspectorPanel.tsx").then((mod) => ({
    default: mod.DocumentInspectorPanel,
  })),
);

const LazyAskInkadePanel = lazy(() =>
  import("../ask/AskInkadePanel.tsx").then((mod) => ({
    default: mod.AskInkadePanel,
  })),
);

export interface RightRailManagerProps {
  readonly activeRightRail: WorkspaceRightRailKind | null;
  readonly isDesktop: boolean;
  readonly isSettingsRoute: boolean;
  readonly hideInspector: boolean;
  readonly focusPanel?: React.ReactNode | undefined;
  readonly tocPanel?: React.ReactNode | undefined;
  readonly inspectorDocument?: DocumentRecord | null | undefined;
  readonly inspectorNodeId?: OutlineNodeId | null | undefined;
  readonly railWidth: number;
  readonly onResizeDelta: (delta: number) => void;
  readonly onResizeStart: () => void;
  readonly onResizeEnd: () => void;
  readonly onResetWidth: () => void;
  readonly onCloseRightRail: () => void;
  readonly onMobileOpenChange: (open: boolean) => void;
}

export function RightRailManager({
  activeRightRail,
  isDesktop,
  isSettingsRoute,
  hideInspector,
  focusPanel,
  tocPanel,
  inspectorDocument = null,
  inspectorNodeId = null,
  railWidth,
  onResizeDelta,
  onResizeStart,
  onResizeEnd,
  onResetWidth,
  onCloseRightRail,
  onMobileOpenChange,
}: RightRailManagerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const inspectorTab = useWorkspaceShellStore((s) => s.inspectorTab);
  const setInspectorTab = useWorkspaceShellStore((s) => s.setInspectorTab);
  const inspectorFocusSubTarget = useWorkspaceShellStore((s) => s.inspectorFocusSubTarget);
  const inspectorFocusSeq = useWorkspaceShellStore((s) => s.inspectorFocusSeq);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);

  // Clear route-scoped rail modes ("focus", "toc") declaratively when the route owning them unmounts.
  useEffect(() => {
    if (activeRightRail === "focus" && !focusPanel) {
      setActiveRightRail(null);
    } else if (activeRightRail === "toc" && !tocPanel) {
      setActiveRightRail(null);
    }
  }, [activeRightRail, focusPanel, setActiveRightRail, tocPanel]);

  const handleDownloadAttachment = useCallback(
    async (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord): Promise<void> => {
      if (!getStoredBearerToken()) {
        return;
      }
      event.preventDefault();
      try {
        const bytes = await getInkadeClient().attachments.download(att.id);
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: att.mimeType || "application/octet-stream" });
        const blobUrl = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = blobUrl;
        anchor.download = att.filename;
        anchor.click();
        URL.revokeObjectURL(blobUrl);
      } catch (err) {
        showErrorToast(t("inspector.downloadAttachmentFailed"), err);
      }
    },
    [t],
  );

  if (isSettingsRoute || hideInspector) {
    return null;
  }

  const hasVisibleRightRail =
    (activeRightRail === "inspector") ||
    (activeRightRail === "ask") ||
    (activeRightRail === "focus" && Boolean(focusPanel)) ||
    (activeRightRail === "toc" && Boolean(tocPanel));

  const renderContent = (isDrawer: boolean): React.ReactNode => {
    if (activeRightRail === "inspector") {
      return (
        <Suspense fallback={null}>
          <LazyDocumentInspectorPanel
            activeTab={inspectorTab}
            documentId={inspectorDocument?.id ?? null}
            fallbackDoc={inspectorDocument}
            focusSeq={inspectorFocusSeq}
            focusSubTarget={inspectorFocusSubTarget}
            isDrawer={isDrawer}
            onActiveTabChange={setInspectorTab}
            onClose={onCloseRightRail}
            onDownloadAttachment={(event, att) => void handleDownloadAttachment(event, att)}
            open
            selectedNodeId={inspectorNodeId}
          />
        </Suspense>
      );
    }
    if (activeRightRail === "focus" && focusPanel) {
      return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{focusPanel}</div>;
    }
    if (activeRightRail === "toc" && tocPanel) {
      return (
        <div className="flex h-full flex-col bg-sidebar text-foreground">
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3.5">
            <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t("nav.sidebarModeDoc")}
            </p>
            <Button
              aria-label={t("nav.closeRightRail")}
              onClick={onCloseRightRail}
              size="icon-xs"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          </div>
          <ScrollArea className="min-h-0 flex-1" scrollFade>
            <div className="p-2.5">{tocPanel}</div>
          </ScrollArea>
        </div>
      );
    }
    if (activeRightRail === "ask") {
      return (
        <Suspense fallback={null}>
          <LazyAskInkadePanel onClose={onCloseRightRail} variant="drawer" />
        </Suspense>
      );
    }
    return null;
  };

  return (
    <>
      {hasVisibleRightRail && isDesktop ? (
        <>
          <ResizeHandle
            ariaLabel={t("nav.resizeInspectorAria")}
            className="hidden lg:block"
            onResizeDelta={onResizeDelta}
            onResizeEnd={onResizeEnd}
            onResizeStart={onResizeStart}
            onReset={onResetWidth}
            orientation="vertical"
            valueMax={460}
            valueMin={300}
            valueNow={railWidth}
          />
          <aside
            className="hidden h-full shrink-0 flex-col border-l border-border/60 bg-sidebar/55 lg:flex"
            data-slot="app-right-rail"
            style={{ width: `${railWidth}px` }}
          >
            {renderContent(false)}
          </aside>
        </>
      ) : null}

      <div className="lg:hidden">
        <Drawer
          onOpenChange={onMobileOpenChange}
          open={!isDesktop && hasVisibleRightRail}
          position="right"
        >
          <DrawerPopup
            className="w-[88vw] max-w-sm overflow-hidden bg-sidebar p-0"
            showCloseButton={false}
            variant="straight"
          >
            <DrawerHeader className="sr-only">
              <DrawerTitle>{t("nav.inspectorDrawerTitle")}</DrawerTitle>
            </DrawerHeader>
            <DrawerPanel className="flex h-full flex-col p-0" scrollable={false}>
              {renderContent(true)}
            </DrawerPanel>
          </DrawerPopup>
        </Drawer>
      </div>
    </>
  );
}
