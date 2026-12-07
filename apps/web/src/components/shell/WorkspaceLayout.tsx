import { type DocumentRecord, type OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  INKADE_MEDIA_QUERIES,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
} from "@inkade/ui";
import { type AnyRouter, useRouter, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useSidebarCollapsed } from "../../features/shell/preferences-store.ts";
import { resolveRouteStaticData, type WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import { usePersistedPaneWidth } from "../../features/shell/use-persisted-pane-width.ts";
import { ViewHeaderVariantProvider } from "../../features/shell/ViewHeaderBar.tsx";
import { PANE_WIDTH_BOUNDS } from "../../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import { WorkspaceSyncOverlays } from "../../features/sync/index.ts";
import { useEmbedConfig } from "../../lib/embed-config.ts";
import { RouteContentFallback } from "../RouteContentFallback.tsx";
import { TopHeaderBar } from "../TopHeaderBar.tsx";
import { RightRailManager } from "./RightRailManager.tsx";
import { extractRouteEntityIds } from "./route-meta-resolver.ts";

const LazyWorkspaceSplitPane = lazy(() =>
  import("../../features/shell/WorkspaceSplitPane.tsx").then((mod) => ({
    default: mod.WorkspaceSplitPane,
  })),
);

export interface WorkspaceLayoutRightRail {
  readonly focus?: React.ReactNode | undefined;
  readonly toc?: React.ReactNode | undefined;
  readonly inspectorDocument?: DocumentRecord | null | undefined;
  readonly inspectorNodeId?: OutlineNodeId | null | undefined;
}

export interface WorkspaceLayoutProps {
  readonly header?: React.ReactNode | undefined;
  readonly rightRail?: WorkspaceLayoutRightRail | undefined;
  readonly paneManaged?: boolean | undefined;
  readonly children: React.ReactNode;
}

/**
 * Declarative shell layout wrapper rendered by route views (with header & rightRail props)
 * or by AppShell for non-viewHeader pages. Eliminates portal injection and route leak patches.
 */
export function WorkspaceLayout(props: WorkspaceLayoutProps): React.ReactElement {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  if (!router) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {props.header ? (
          <ViewHeaderVariantProvider value="inline">{props.header}</ViewHeaderVariantProvider>
        ) : null}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">{props.children}</main>
      </div>
    );
  }
  return <ConnectedWorkspaceLayout {...props} />;
}

function ConnectedWorkspaceLayout({
  header,
  rightRail,
  paneManaged: paneManagedProp,
  children,
}: WorkspaceLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const matches = useRouterState({ select: (s) => s.matches });
  const routeMeta = useMemo(() => resolveRouteStaticData(matches), [matches]);

  const paneManaged = paneManagedProp ?? routeMeta.paneManaged;
  const isSettingsRoute = Boolean(routeMeta.isSettings);

  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isAtLeast1440 = useMediaQuery("(min-width: 1440px)");
  const embedConfig = useEmbedConfig();

  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();

  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);
  const toggleInspector = useWorkspaceShellStore((s) => s.toggleInspector);
  const realtimeState = useWorkspaceShellStore((s) => s.realtimeState);
  const reconnectAttempt = useWorkspaceShellStore((s) => s.reconnectAttempt);
  const activeAgentTools = useWorkspaceShellStore((s) => s.activeAgentTools);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);

  const splitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const splitMode = useWorkspaceTabsStore((s) => s.splitMode);
  const splitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitPrimaryRatio = useWorkspaceTabsStore((s) => s.splitPrimaryRatio);
  const setSplitMode = useWorkspaceTabsStore((s) => s.setSplitMode);
  const setSplitDocId = useWorkspaceTabsStore((s) => s.setSplitDocId);
  const setSplitPrimaryRatio = useWorkspaceTabsStore((s) => s.setSplitPrimaryRatio);
  const closeSplit = useWorkspaceTabsStore((s) => s.closeSplit);

  const inspectorPane = usePersistedPaneWidth({
    pane: "inspector",
    ...PANE_WIDTH_BOUNDS.inspector,
    side: "right",
  });

  const [mainScrolled, setMainScrolled] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMainScrolled(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [pathname]);

  const showWorkspaceSplit =
    isDesktop && splitOpen && !embedConfig.embed && !isSettingsRoute;
  const canRenderDesktopRightRail = isDesktop && (!showWorkspaceSplit || isAtLeast1440);
  const effectiveActiveRightRail =
    !isDesktop || canRenderDesktopRightRail ? activeRightRail : null;

  useEffect(() => {
    if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== null) {
      setActiveRightRail(null);
    }
  }, [activeRightRail, isAtLeast1440, isDesktop, setActiveRightRail, splitOpen]);

  const handleMobileRightRailOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setMobileNavOpen(false);
        setQuickCaptureOpen(false);
      } else {
        setActiveRightRail(null);
      }
    },
    [setActiveRightRail, setMobileNavOpen, setQuickCaptureOpen],
  );

  const handleToggleInspector = useCallback(() => {
    if (!isDesktop && activeRightRail !== "inspector") {
      setMobileNavOpen(false);
      setQuickCaptureOpen(false);
    } else if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== "inspector") {
      closeSplit();
    }
    toggleInspector();
  }, [activeRightRail, closeSplit, isAtLeast1440, isDesktop, setMobileNavOpen, setQuickCaptureOpen, splitOpen, toggleInspector]);

  const handleToggleRightRail = useCallback(
    (kind: WorkspaceRightRailKind) => {
      if (!isDesktop && activeRightRail !== kind) {
        setMobileNavOpen(false);
        setQuickCaptureOpen(false);
      } else if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== kind) {
        closeSplit();
      }
      toggleRightRail(kind);
    },
    [activeRightRail, closeSplit, isAtLeast1440, isDesktop, setMobileNavOpen, setQuickCaptureOpen, splitOpen, toggleRightRail],
  );

  const hideSidebar = embedConfig.hideSidebar;
  const hideTopbar = embedConfig.hideTopbar;
  const hideInspector = embedConfig.hideInspector;
  const hideMobileNav = embedConfig.hideMobileNav;
  const hideQuickCapture = embedConfig.hideQuickCapture || embedConfig.readonly;

  const hasDocToc = Boolean(rightRail?.toc);
  const showDesktopEmbeddedHeader = !hideTopbar && !isSettingsRoute && isMdUp && Boolean(header);
  const showInlineHeader = Boolean(header) && (hideTopbar || !isMdUp);

  const primaryDocId =
    routeMeta.tabKind === "doc"
      ? extractRouteEntityIds({ pathname, matches }).docId
      : null;

  let nonManagedPaddingClass = "pb-[calc(var(--inkade-mobile-nav-h)+1rem+env(safe-area-inset-bottom,0px))] md:pb-6";
  if (hideMobileNav) {
    nonManagedPaddingClass = "pb-4";
  } else if (isSettingsRoute) {
    nonManagedPaddingClass = "pb-[calc(var(--inkade-mobile-nav-h)+1rem+env(safe-area-inset-bottom,0px))] md:pb-0";
  }

  const mainElement = paneManaged ? (
    <main
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden",
        hideMobileNav
          ? "pb-0"
          : "pb-[calc(var(--inkade-mobile-nav-h)+0.75rem+env(safe-area-inset-bottom,0px))] md:pb-0",
      )}
    >
      {children}
    </main>
  ) : (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ScrollArea
        className="min-h-0 flex-1"
        onViewportScroll={(e) => setMainScrolled(e.currentTarget.scrollTop > 4)}
        overscrollContain
        viewportRef={mainScrollRef}
      >
        <div
          className={cn(
            "min-h-full",
            nonManagedPaddingClass,
          )}
        >
          {children}
        </div>
      </ScrollArea>
    </main>
  );

  const workspaceBody = showWorkspaceSplit ? (
    <ResizablePanelGroup
      className="flex min-h-0 flex-1 overflow-hidden"
      defaultLayout={{
        primary: splitPrimaryRatio,
        split: 100 - splitPrimaryRatio,
      }}
      onLayoutChanged={(layout) => {
        const nextPrimary = layout.primary;
        if (typeof nextPrimary === "number" && Number.isFinite(nextPrimary)) {
          setSplitPrimaryRatio(nextPrimary);
        }
      }}
      orientation="horizontal"
      variant="nested"
    >
      <ResizablePanel
        className="flex min-h-0 min-w-0 flex-col"
        defaultSize={`${splitPrimaryRatio}%`}
        id="primary"
        minSize="35%"
      >
        {mainElement}
      </ResizablePanel>
      <ResizableHandle
        aria-label={t("document.splitPaneHeader")}
        className="hidden shrink-0 after:absolute after:inset-y-0 after:-inset-x-1 after:z-10 after:content-[''] focus-visible:outline-none lg:flex"
      />
      <ResizablePanel
        className="hidden min-h-0 min-w-0 flex-col lg:flex"
        defaultSize={`${100 - splitPrimaryRatio}%`}
        id="split"
        maxSize="65%"
        minSize="25%"
      >
        <Suspense fallback={<RouteContentFallback />}>
          <LazyWorkspaceSplitPane
            isPrimaryDailyToday={pathname === "/daily"}
            onChangeSplitDocId={(nextId) => setSplitDocId(nextId)}
            onChangeSplitMode={(nextMode) => setSplitMode(nextMode)}
            onClose={closeSplit}
            onSwapPrimary={(targetDocId) => {
              if (primaryDocId && primaryDocId !== targetDocId) {
                setSplitDocId(primaryDocId);
                setSplitMode("doc");
              }
              void router.navigate({ to: "/docs/$docId", params: { docId: targetDocId } });
            }}
            primaryDocumentId={primaryDocId}
            splitDocId={splitDocId}
            splitMode={splitMode}
          />
        </Suspense>
      </ResizablePanel>
    </ResizablePanelGroup>
  ) : (
    mainElement
  );

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!hideTopbar ? (
          <TopHeaderBar
            activeAgentTools={activeAgentTools}
            activeRightRail={effectiveActiveRightRail}
            hasDocToc={hasDocToc}
            hasViewHeader={routeMeta.hasViewHeader}
            hideInspector={hideInspector}
            hideQuickCapture={hideQuickCapture}
            hideSidebarTrigger={hideSidebar}
            inspectorDoc={rightRail?.inspectorDocument ?? null}
            inspectorOpen={!hideInspector && effectiveActiveRightRail === "inspector"}
            isSettingsRoute={isSettingsRoute}
            onBackToWorkspace={() => void router.navigate({ to: "/daily" })}
            onExpandSidebar={() => setSidebarCollapsed(false)}
            onOpenCommandPalette={() => setCommandOpen(true)}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onOpenQuickCapture={() => openQuickCapture()}
            onOpenSyncSettings={() =>
              void router.navigate({ to: "/settings", search: { section: "sync" } })
            }
            onToggleInspector={handleToggleInspector}
            onToggleRightRail={handleToggleRightRail}
            pathname={pathname}
            realtimeState={realtimeState}
            reconnectAttempt={reconnectAttempt}
            scrolled={mainScrolled}
            searchStr={searchStr}
            sidebarCollapsed={sidebarCollapsed}
            viewHeader={
              showDesktopEmbeddedHeader ? (
                <ViewHeaderVariantProvider value="embedded">{header}</ViewHeaderVariantProvider>
              ) : undefined
            }
          />
        ) : null}

        {showInlineHeader ? (
          <ViewHeaderVariantProvider value="inline">{header}</ViewHeaderVariantProvider>
        ) : null}

        <WorkspaceSyncOverlays
          onOpenRelogin={() => void router.navigate({ to: "/settings", search: { section: "account" } })}
          onOpenSyncSettings={() => void router.navigate({ to: "/settings", search: { section: "sync" } })}
        />

        {workspaceBody}
      </div>

      <RightRailManager
        activeRightRail={effectiveActiveRightRail}
        focusPanel={rightRail?.focus}
        hideInspector={hideInspector}
        inspectorDocument={rightRail?.inspectorDocument}
        inspectorNodeId={rightRail?.inspectorNodeId}
        isDesktop={isDesktop}
        isSettingsRoute={isSettingsRoute}
        onCloseRightRail={() => setActiveRightRail(null)}
        onMobileOpenChange={handleMobileRightRailOpenChange}
        onResetWidth={inspectorPane.resetWidth}
        onResizeDelta={inspectorPane.resizeByDelta}
        onResizeEnd={() => inspectorPane.setIsResizing(false)}
        onResizeStart={() => inspectorPane.setIsResizing(true)}
        railWidth={inspectorPane.width}
        tocPanel={rightRail?.toc}
      />
    </div>
  );
}
