import { type DocumentId, type DocumentRecord, type OutlineNodeId } from "@inkade/core";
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
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useSidebarCollapsed } from "../../features/shell/preferences-store.ts";
import {
  getAppHistoryService,
} from "../../features/shell/app-history.ts";
import { resolveRouteStaticData, type WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import {
  navigateBackOrFallback,
} from "../../features/shell/useWorkspaceListReturnRestore.ts";
import { usePersistedPaneWidth } from "../../features/shell/use-persisted-pane-width.ts";
import { ViewHeaderVariantProvider } from "../../features/shell/ViewHeaderBar.tsx";
import { PANE_WIDTH_BOUNDS } from "../../features/shell/workspace-commands.ts";
import { useReadOnlyMode } from "../../features/shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import { useEmbedConfig } from "../../lib/embed-config.ts";
import { lazyNamed } from "../../router/lazy-named.ts";
import { RouteContentFallback } from "../RouteContentFallback.tsx";
import { TopHeaderBar } from "../TopHeaderBar.tsx";
import { RightRailManager } from "./RightRailManager.tsx";
import { extractRouteEntityIds, navigateWorkspacePath } from "./route-meta-resolver.ts";

const LazyWorkspaceSplitPane = lazyNamed(
  () => import("../../features/shell/WorkspaceSplitPane.tsx"),
  "WorkspaceSplitPane",
);

export interface WorkspaceLayoutRightRail {
  readonly focus?: React.ReactNode | undefined;
  readonly toc?: React.ReactNode | undefined;
  readonly inspectorDocument?: DocumentRecord | null | undefined;
  readonly inspectorNodeId?: OutlineNodeId | null | undefined;
  readonly inspectorContainerRef?: { readonly current: HTMLElement | null } | undefined;
}

export interface WorkspaceLayoutProps {
  readonly header?: React.ReactNode | undefined;
  readonly rightRail?: WorkspaceLayoutRightRail | undefined;
  readonly paneManaged?: boolean | undefined;
  readonly children: React.ReactNode;
}

export function WorkspaceLayout(props: WorkspaceLayoutProps): React.ReactElement {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  if (!router) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {props.header ? <ViewHeaderVariantProvider value="inline">{props.header}</ViewHeaderVariantProvider> : null}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">{props.children}</main>
      </div>
    );
  }
  return <ConnectedWorkspaceLayout {...props} />;
}

function WorkspaceMainCanvas({
  paneManaged,
  hideMobileNav,
  isSettingsRoute,
  showWorkspaceSplit,
  pathname,
  primaryDocId,
  mainScrollRef,
  onScrolledChange,
  children,
}: {
  readonly paneManaged: boolean;
  readonly hideMobileNav: boolean;
  readonly isSettingsRoute: boolean;
  readonly showWorkspaceSplit: boolean;
  readonly pathname: string;
  readonly primaryDocId: DocumentId | null;
  readonly mainScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onScrolledChange: (scrolled: boolean) => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter();
  const splitMode = useWorkspaceTabsStore((s) => s.splitMode);
  const splitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitPrimaryRatio = useWorkspaceTabsStore((s) => s.splitPrimaryRatio);
  const setSplitMode = useWorkspaceTabsStore((s) => s.setSplitMode);
  const setSplitDocId = useWorkspaceTabsStore((s) => s.setSplitDocId);
  const setSplitPrimaryRatio = useWorkspaceTabsStore((s) => s.setSplitPrimaryRatio);
  const closeSplit = useWorkspaceTabsStore((s) => s.closeSplit);

  let nonManagedPaddingClass = "pb-[calc(var(--inkade-mobile-nav-h)+1rem+env(safe-area-inset-bottom,0px))] md:pb-6";
  if (hideMobileNav) nonManagedPaddingClass = "pb-4";
  else if (isSettingsRoute) nonManagedPaddingClass = "pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:pb-0";

  const isReadOnly = useReadOnlyMode();
  const mainElement = paneManaged ? (
    <main className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", hideMobileNav ? "pb-0" : "pb-[calc(var(--inkade-mobile-nav-h)+0.75rem+env(safe-area-inset-bottom,0px))] md:pb-0")}>
      {children}
    </main>
  ) : (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" onViewportScroll={(e) => onScrolledChange(e.currentTarget.scrollTop > 4)} overscrollContain viewportRef={mainScrollRef}>
        <div className={cn("min-h-full", nonManagedPaddingClass)}>{children}</div>
      </ScrollArea>
    </main>
  );

  const trackSplitHandleSheen = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.height <= 0) return;
    const center = rect.top + rect.height / 2;
    const offset = Math.max(-rect.height / 2, Math.min(rect.height / 2, event.clientY - center));
    event.currentTarget.style.setProperty("--inkade-resize-offset", `${Math.round(offset)}px`);
  };

  if (!showWorkspaceSplit) return mainElement;
  return (
    <ResizablePanelGroup
      className="flex min-h-0 flex-1 overflow-hidden"
      defaultLayout={{ primary: splitPrimaryRatio, split: 100 - splitPrimaryRatio }}
      onLayoutChanged={(layout) => {
        const nextPrimary = layout.primary;
        if (typeof nextPrimary === "number" && Number.isFinite(nextPrimary)) setSplitPrimaryRatio(nextPrimary);
      }}
      orientation="horizontal" variant="nested"
    >
      <ResizablePanel className="flex min-h-0 min-w-0 flex-col" defaultSize={`${splitPrimaryRatio}%`} id="primary" minSize="35%">
        {mainElement}
      </ResizablePanel>
      <ResizableHandle
        aria-label={t("document.splitPaneHeader")}
        className="hidden shrink-0 overflow-visible after:absolute after:inset-y-0 after:-inset-x-1 after:z-10 after:content-[''] focus-visible:outline-none lg:flex"
        onFocus={(event) => {
          event.currentTarget.style.removeProperty("--inkade-resize-offset");
        }}
        onPointerEnter={trackSplitHandleSheen}
        onPointerMove={trackSplitHandleSheen}
      >
        <span aria-hidden="true" className="inkade-resize-rail" data-orientation="vertical" data-slot="resize-handle-rail">
          <span className="inkade-resize-sheen" data-orientation="vertical" data-slot="resize-handle-grip" />
        </span>
      </ResizableHandle>
      <ResizablePanel className="hidden min-h-0 min-w-0 flex-col lg:flex" defaultSize={`${100 - splitPrimaryRatio}%`} id="split" maxSize="65%" minSize="25%">
        <Suspense fallback={<RouteContentFallback />}>
          <LazyWorkspaceSplitPane
            isPrimaryDailyToday={pathname === "/daily"}
            onChangeSplitDocId={(nextId) => setSplitDocId(nextId)}
            onChangeSplitMode={(nextMode) => setSplitMode(nextMode)}
            onClose={closeSplit}
            onSwapPrimary={(targetDocId) => {
              if (primaryDocId && primaryDocId !== targetDocId) { setSplitDocId(primaryDocId); setSplitMode("doc"); }
              void router.navigate({ to: "/docs/$docId", params: { docId: targetDocId } });
            }}
            primaryDocumentId={primaryDocId} readOnly={isReadOnly} splitDocId={splitDocId} splitMode={splitMode}
          />
        </Suspense>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function useWorkspaceRailHandlers(params: {
  readonly isDesktop: boolean;
  readonly isAtLeast1440: boolean;
  readonly splitOpen: boolean;
}) {
  const { isDesktop, isAtLeast1440, splitOpen } = params;
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);
  const toggleInspector = useWorkspaceShellStore((s) => s.toggleInspector);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);
  const closeSplit = useWorkspaceTabsStore((s) => s.closeSplit);

  useEffect(() => {
    if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== null) setActiveRightRail(null);
  }, [activeRightRail, isAtLeast1440, isDesktop, setActiveRightRail, splitOpen]);

  const handleMobileRightRailOpenChange = useCallback((next: boolean) => {
    if (next) { setMobileNavOpen(false); setQuickCaptureOpen(false); } else setActiveRightRail(null);
  }, [setActiveRightRail, setMobileNavOpen, setQuickCaptureOpen]);

  const handleToggleInspector = useCallback(() => {
    if (!isDesktop && activeRightRail !== "inspector") { setMobileNavOpen(false); setQuickCaptureOpen(false); }
    else if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== "inspector") closeSplit();
    toggleInspector();
  }, [activeRightRail, closeSplit, isAtLeast1440, isDesktop, setMobileNavOpen, setQuickCaptureOpen, splitOpen, toggleInspector]);

  const handleToggleRightRail = useCallback((kind: WorkspaceRightRailKind) => {
    if (!isDesktop && activeRightRail !== kind) { setMobileNavOpen(false); setQuickCaptureOpen(false); }
    else if (isDesktop && splitOpen && !isAtLeast1440 && activeRightRail !== kind) closeSplit();
    toggleRightRail(kind);
  }, [activeRightRail, closeSplit, isAtLeast1440, isDesktop, setMobileNavOpen, setQuickCaptureOpen, splitOpen, toggleRightRail]);

  return { activeRightRail, setActiveRightRail, handleMobileRightRailOpenChange, handleToggleInspector, handleToggleRightRail };
}

function ConnectedWorkspaceLayout({ header, rightRail, paneManaged: paneManagedProp, children }: WorkspaceLayoutProps): React.ReactElement {
  const router = useRouter();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const matches = useRouterState({ select: (s) => s.matches });
  const routeMeta = useMemo(() => resolveRouteStaticData(matches), [matches]);
  const paneManaged = paneManagedProp ?? routeMeta.paneManaged;
  const isSettingsRoute = Boolean(routeMeta.isSettings);

  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isAtLeast1440 = useMediaQuery(INKADE_MEDIA_QUERIES.min1440);
  const embedConfig = useEmbedConfig();
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();
  const realtimeState = useWorkspaceShellStore((s) => s.realtimeState);
  const reconnectAttempt = useWorkspaceShellStore((s) => s.reconnectAttempt);
  const activeAgentTools = useWorkspaceShellStore((s) => s.activeAgentTools);
  const recentAgentToolFailures = useWorkspaceShellStore((s) => s.recentAgentToolFailures);
  const dismissAgentToolFailures = useWorkspaceShellStore((s) => s.dismissAgentToolFailures);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const splitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const inspectorPane = usePersistedPaneWidth({ pane: "inspector", ...PANE_WIDTH_BOUNDS.inspector, side: "right" });

  const [mainScrolled, setMainScrolled] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setMainScrolled(false);
    if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
  }, [pathname]);

  const showWorkspaceSplit = isDesktop && splitOpen && !embedConfig.embed && !isSettingsRoute;
  const rail = useWorkspaceRailHandlers({ isDesktop, isAtLeast1440, splitOpen });
  const effectiveActiveRightRail = !isDesktop || !showWorkspaceSplit || isAtLeast1440 ? rail.activeRightRail : null;
  const showDesktopEmbeddedHeader = !embedConfig.hideTopbar && !isSettingsRoute && isMdUp && Boolean(header);
  const showInlineHeader = Boolean(header) && (embedConfig.hideTopbar || !isMdUp);
  const primaryDocId = routeMeta.tabKind === "doc" ? extractRouteEntityIds({ pathname, matches }).docId : null;

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!embedConfig.hideTopbar ? (
          <TopHeaderBar
            activeAgentTools={activeAgentTools} activeRightRail={effectiveActiveRightRail} hasDocToc={Boolean(rightRail?.toc)}
            hasViewHeader={routeMeta.hasViewHeader} hideInspector={embedConfig.hideInspector}
            hideQuickCapture={embedConfig.hideQuickCapture || embedConfig.readonly} hideSidebarTrigger={embedConfig.hideSidebar}
            inspectorDoc={rightRail?.inspectorDocument ?? null} inspectorOpen={!embedConfig.hideInspector && effectiveActiveRightRail === "inspector"}
            isSettingsRoute={isSettingsRoute}
            onBackToWorkspace={() => {
              const service = getAppHistoryService(router);
              const fallback = (): void => {
                void router.navigate({ to: "/daily" });
              };
              if (service) {
                service.exitSettings(fallback, (target) =>
                  navigateWorkspacePath(router, target, { replace: true }),
                );
              } else {
                navigateBackOrFallback(router, fallback);
              }
            }}
            onDismissToolFailures={dismissAgentToolFailures}
            onExpandSidebar={() => setSidebarCollapsed(false)} onOpenCommandPalette={() => setCommandOpen(true)}
            onOpenMobileNav={() => setMobileNavOpen(true)} onOpenQuickCapture={() => openQuickCapture()}
            onOpenSyncSettings={() => {
              getAppHistoryService(router)?.recordSettingsReturnTarget(
                `${pathname}${searchStr}`,
              );
              void router.navigate({ to: "/settings", search: { section: "sync" } });
            }}
            onToggleInspector={rail.handleToggleInspector} onToggleRightRail={rail.handleToggleRightRail}
            pathname={pathname} realtimeState={realtimeState} recentToolFailures={recentAgentToolFailures}
            reconnectAttempt={reconnectAttempt}
            scrolled={mainScrolled} searchStr={searchStr} sidebarCollapsed={sidebarCollapsed}
            viewHeader={showDesktopEmbeddedHeader ? <ViewHeaderVariantProvider value="embedded">{header}</ViewHeaderVariantProvider> : undefined}
          />
        ) : null}
        {showInlineHeader ? <ViewHeaderVariantProvider value="inline">{header}</ViewHeaderVariantProvider> : null}
        <WorkspaceMainCanvas
          hideMobileNav={embedConfig.hideMobileNav} isSettingsRoute={isSettingsRoute} mainScrollRef={mainScrollRef}
          onScrolledChange={setMainScrolled} paneManaged={paneManaged} pathname={pathname}
          primaryDocId={primaryDocId} showWorkspaceSplit={showWorkspaceSplit}
        >
          {children}
        </WorkspaceMainCanvas>
      </div>
      <RightRailManager
        activeRightRail={effectiveActiveRightRail} focusPanel={rightRail?.focus} hideInspector={embedConfig.hideInspector}
        inspectorContainerRef={rightRail?.inspectorContainerRef}
        inspectorDocument={rightRail?.inspectorDocument} inspectorNodeId={rightRail?.inspectorNodeId}
        isDesktop={isDesktop} isSettingsRoute={isSettingsRoute} onCloseRightRail={() => rail.setActiveRightRail(null)}
        onMobileOpenChange={rail.handleMobileRightRailOpenChange} onResetWidth={inspectorPane.resetWidth}
        onResizeDelta={inspectorPane.resizeByDelta} onResizeEnd={() => inspectorPane.setIsResizing(false)}
        onResizeStart={() => inspectorPane.setIsResizing(true)} railWidth={inspectorPane.width} tocPanel={rightRail?.toc}
      />
    </div>
  );
}
