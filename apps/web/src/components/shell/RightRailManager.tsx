import type { AttachmentRecord, DocumentRecord, OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  ResizeHandle,
  ScrollArea,
} from "@inkade/ui";
import type React from "react";
import { Suspense, useCallback, useEffect } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import { PANE_WIDTH_BOUNDS } from "../../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useOptionalWebSyncContext } from "../../features/sync/index.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { downloadBinaryFile } from "../../lib/download.ts";
import { lazyNamed } from "../../router/lazy-named.ts";
import { RailHeader } from "./RailHeader.tsx";

const LazyDocumentInspectorPanel = lazyNamed(
  () => import("../../features/docs/DocumentInspectorPanel.tsx"),
  "DocumentInspectorPanel",
);
const LazyAskInkadePanel = lazyNamed(() => import("../ask/AskInkadePanel.tsx"), "AskInkadePanel");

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

function RightRailBody({
  activeRightRail,
  isDrawer,
  focusPanel,
  tocPanel,
  inspectorDocument,
  inspectorNodeId,
  onCloseRightRail,
  onDownloadAttachment,
}: {
  readonly activeRightRail: WorkspaceRightRailKind | null;
  readonly isDrawer: boolean;
  readonly focusPanel?: React.ReactNode | undefined;
  readonly tocPanel?: React.ReactNode | undefined;
  readonly inspectorDocument: DocumentRecord | null;
  readonly inspectorNodeId: OutlineNodeId | null;
  readonly onCloseRightRail: () => void;
  readonly onDownloadAttachment: (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const inspectorTab = useWorkspaceShellStore((s) => s.inspectorTab);
  const setInspectorTab = useWorkspaceShellStore((s) => s.setInspectorTab);
  const inspectorFocusSubTarget = useWorkspaceShellStore((s) => s.inspectorFocusSubTarget);
  const inspectorFocusSeq = useWorkspaceShellStore((s) => s.inspectorFocusSeq);

  if (activeRightRail === "inspector") {
    return (
      <Suspense fallback={null}>
        <LazyDocumentInspectorPanel
          activeTab={inspectorTab} documentId={inspectorDocument?.id ?? null} fallbackDoc={inspectorDocument}
          focusSeq={inspectorFocusSeq} focusSubTarget={inspectorFocusSubTarget} isDrawer={isDrawer}
          onActiveTabChange={setInspectorTab} onClose={onCloseRightRail}
          onDownloadAttachment={onDownloadAttachment} open selectedNodeId={inspectorNodeId}
        />
      </Suspense>
    );
  }
  if (activeRightRail === "focus" && focusPanel) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col bg-sidebar text-foreground">
        <RailHeader closeAriaLabel={t("nav.closeRightRail")} isDrawer={isDrawer} onClose={onCloseRightRail} title={t("daily.focusRailTitle")} />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{focusPanel}</div>
      </div>
    );
  }
  if (activeRightRail === "toc" && tocPanel) {
    return (
      <div className="flex h-full flex-col bg-sidebar text-foreground">
        <RailHeader closeAriaLabel={t("nav.closeRightRail")} isDrawer={isDrawer} onClose={onCloseRightRail} title={t("nav.sidebarModeDoc")} />
        <ScrollArea className="min-h-0 flex-1" scrollFade><div className="p-3.5">{tocPanel}</div></ScrollArea>
      </div>
    );
  }
  if (activeRightRail === "ask") {
    return (
      <div className="flex h-full flex-col bg-sidebar text-foreground">
        <RailHeader closeAriaLabel={t("nav.closeRightRail")} isDrawer={isDrawer} onClose={onCloseRightRail} title={t("ask.pageTitle")} />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense fallback={null}><LazyAskInkadePanel onClose={onCloseRightRail} variant="drawer" /></Suspense>
        </div>
      </div>
    );
  }
  return null;
}

export function RightRailManager({
  activeRightRail, isDesktop, isSettingsRoute, hideInspector, focusPanel, tocPanel,
  inspectorDocument = null, inspectorNodeId = null, railWidth,
  onResizeDelta, onResizeStart, onResizeEnd, onResetWidth, onCloseRightRail, onMobileOpenChange,
}: RightRailManagerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const webSync = useOptionalWebSyncContext();
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);

  useEffect(() => {
    if (activeRightRail === "focus" && !focusPanel) setActiveRightRail(null);
    else if (activeRightRail === "toc" && !tocPanel) setActiveRightRail(null);
  }, [activeRightRail, focusPanel, setActiveRightRail, tocPanel]);

  const handleDownloadAttachment = useCallback(
    async (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord): Promise<void> => {
      event.preventDefault();
      try {
        if (webSync?.attachmentResolver) {
          const resolved = await webSync.attachmentResolver.resolve(att.id);
          if (resolved.status === "ready") {
            const anchor = document.createElement("a");
            anchor.href = resolved.url;
            anchor.download = att.filename;
            anchor.rel = "noopener";
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            window.setTimeout(() => resolved.release(), 1_000);
            return;
          }
        }
        const bytes = await getInkadeClient().attachments.download(att.id);
        downloadBinaryFile(bytes, att.filename, att.mimeType || "application/octet-stream");
      } catch (err) {
        inkadeNotifier.error(t("inspector.downloadAttachmentFailed"), err);
      }
    },
    [t, webSync],
  );

  if (isSettingsRoute || hideInspector) return null;

  const hasVisibleRightRail =
    activeRightRail === "inspector" || activeRightRail === "ask" ||
    (activeRightRail === "focus" && Boolean(focusPanel)) ||
    (activeRightRail === "toc" && Boolean(tocPanel));
  const onDownload = (event: React.MouseEvent<HTMLAnchorElement>, att: AttachmentRecord) => void handleDownloadAttachment(event, att);

  return (
    <>
      {hasVisibleRightRail && isDesktop ? (
        <>
          <ResizeHandle
            ariaLabel={t("nav.resizeInspectorAria")} className="hidden lg:block"
            onResizeDelta={onResizeDelta} onResizeEnd={onResizeEnd} onResizeStart={onResizeStart} onReset={onResetWidth}
            orientation="vertical" valueMax={PANE_WIDTH_BOUNDS.inspector.maxWidth} valueMin={PANE_WIDTH_BOUNDS.inspector.minWidth} valueNow={railWidth}
          />
          <aside className="hidden h-full shrink-0 flex-col bg-sidebar/55 lg:flex" data-slot="app-right-rail" style={{ width: `${railWidth}px` }}>
            <RightRailBody activeRightRail={activeRightRail} focusPanel={focusPanel} inspectorDocument={inspectorDocument} inspectorNodeId={inspectorNodeId} isDrawer={false} onCloseRightRail={onCloseRightRail} onDownloadAttachment={onDownload} tocPanel={tocPanel} />
          </aside>
        </>
      ) : null}
      <div className="lg:hidden">
        <Drawer onOpenChange={onMobileOpenChange} open={!isDesktop && hasVisibleRightRail} position="right">
          <DrawerPopup className="w-[88vw] max-w-sm overflow-hidden bg-sidebar p-0" showCloseButton={false} variant="straight">
            <DrawerHeader className="sr-only"><DrawerTitle>{t("nav.inspectorDrawerTitle")}</DrawerTitle></DrawerHeader>
            <DrawerPanel className="flex h-full flex-col p-0" scrollable={false}>
              <RightRailBody activeRightRail={activeRightRail} focusPanel={focusPanel} inspectorDocument={inspectorDocument} inspectorNodeId={inspectorNodeId} isDrawer onCloseRightRail={onCloseRightRail} onDownloadAttachment={onDownload} tocPanel={tocPanel} />
            </DrawerPanel>
          </DrawerPopup>
        </Drawer>
      </div>
    </>
  );
}
