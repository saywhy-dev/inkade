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
  cn,
} from "@inkade/ui";
import type { WorkspaceRightRailKind } from "@inkade/views";
import { CloseIcon } from "@solar-icons/react/linear/close";
import type React from "react";
import { AskInkadePanel } from "../ask/AskInkadePanel.tsx";
import { InspectorPanel } from "../InspectorPanel.tsx";

export interface RightRailManagerProps {
  readonly activeRightRail: WorkspaceRightRailKind | null;
  readonly isDesktop: boolean;
  readonly isSettingsRoute: boolean;
  readonly hideInspector: boolean;
  readonly docSidebarPanel: React.ReactNode | null;
  readonly railWidth: number;
  readonly onResizeDelta: (delta: number) => void;
  readonly onResizeStart: () => void;
  readonly onResizeEnd: () => void;
  readonly onResetWidth: () => void;
  readonly onCloseRightRail: () => void;
  readonly onMobileOpenChange: (open: boolean) => void;
  readonly onDesktopContainerChange: (el: HTMLElement | null) => void;
  readonly onMobileContainerChange: (el: HTMLElement | null) => void;
}

export function RightRailManager({
  activeRightRail,
  isDesktop,
  isSettingsRoute,
  hideInspector,
  docSidebarPanel,
  railWidth,
  onResizeDelta,
  onResizeStart,
  onResizeEnd,
  onResetWidth,
  onCloseRightRail,
  onMobileOpenChange,
  onDesktopContainerChange,
  onMobileContainerChange,
}: RightRailManagerProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (isSettingsRoute || hideInspector) {
    return null;
  }

  const isPortalKind = activeRightRail === "focus" || activeRightRail === "comments";
  const hasVisibleRightRail =
    activeRightRail !== null && (activeRightRail !== "toc" || Boolean(docSidebarPanel));

  const renderContent = (isDrawer: boolean) => {
    if (activeRightRail === "inspector") {
      return <InspectorPanel isDrawer={isDrawer} />;
    }
    if (activeRightRail === "toc" && docSidebarPanel) {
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
            <div className="p-2.5">{docSidebarPanel}</div>
          </ScrollArea>
        </div>
      );
    }
    if (activeRightRail === "ask") {
      return <AskInkadePanel onClose={onCloseRightRail} variant="drawer" />;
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
            <div
              className={cn(
                "min-h-0 flex-1 overflow-hidden",
                isPortalKind ? "flex flex-col" : "hidden",
              )}
              ref={onDesktopContainerChange}
            />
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
              <div
                className={cn(
                  "min-h-0 flex-1 overflow-hidden",
                  isPortalKind ? "flex flex-col" : "hidden",
                )}
                ref={onMobileContainerChange}
              />
            </DrawerPanel>
          </DrawerPopup>
        </Drawer>
      </div>
    </>
  );
}
