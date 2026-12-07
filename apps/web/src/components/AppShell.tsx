import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/sdk/react";
import {
  cn,
  Drawer,
  DrawerHeader,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  ResizeHandle,
} from "@inkade/ui";
import { WifiOffIcon } from "@inkade/ui/icons";
import { Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { Suspense, useCallback, useMemo } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import {
  PreferencesServerSyncBridge,
  useShellStyle,
  useSidebarCollapsed,
  useThemePreference,
  useUserPreferences,
} from "../features/shell/preferences-store.ts";
import { usePersistedPaneWidth } from "../features/shell/use-persisted-pane-width.ts";
import { PANE_WIDTH_BOUNDS } from "../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { useOptionalWebSyncContext, WorkspaceSyncOverlays } from "../features/sync/index.ts";
import { isAuthOfflineFallbackActive } from "../lib/auth-reachability.ts";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { RouteContentFallback } from "./RouteContentFallback.tsx";
import { navigateWorkspacePath } from "./shell/route-meta-resolver.ts";
import { ShellDialogsRegistry } from "./shell/ShellDialogsRegistry.tsx";
import { ShellShortcutsBridge } from "./shell/ShellShortcutsBridge.tsx";
import { UniversalDropzoneProvider } from "./shell/UniversalDropzoneProvider.tsx";
import { useAppShellLifecycle } from "./shell/useAppShellLifecycle.ts";
import { ViewErrorBoundary } from "./shell/ViewErrorBoundary.tsx";
import { WorkspaceLayout } from "./shell/WorkspaceLayout.tsx";
import { MobileNavChrome } from "./TopHeaderBar.tsx";
import { SidebarHoverPeek, WorkspaceSidebar } from "./WorkspaceSidebar.tsx";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip.tsx";

export function AppShell(): React.ReactElement {
  return <AppShellInner />;
}

function AppShellInner(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter();
  const navigate = useNavigate();
  const navigation = useAppNavigation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });

  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { shellStyle } = useShellStyle();
  const embedConfig = useEmbedConfig();
  const webSync = useOptionalWebSyncContext();
  const enableWorkspaceTabs = useUserPreferences().preferences.layout.enableWorkspaceTabs;

  const {
    routeMeta,
    realtime,
    blockerBlocked,
    leavingSavePending,
    unsavedConfirmMessage,
    hasSaveAndLeave,
    handleUnsavedKeepEditing,
    handleUnsavedDiscardAndLeave,
    handleUnsavedSaveAndLeave,
  } = useAppShellLifecycle(embedConfig);

  const isSettingsRoute = Boolean(routeMeta.isSettings);
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();

  const sidebarPane = usePersistedPaneWidth({
    pane: "sidebar",
    ...PANE_WIDTH_BOUNDS.sidebar,
    side: "left",
  });

  const peekOpen = useWorkspaceShellStore((s) => s.peekOpen);
  const setPeekOpen = useWorkspaceShellStore((s) => s.setPeekOpen);
  const mobileNavOpen = useWorkspaceShellStore((s) => s.mobileNavOpen);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const setOnboardingOpen = useWorkspaceShellStore((s) => s.setOnboardingOpen);
  const setSavedViewDialogOpen = useWorkspaceShellStore((s) => s.setSavedViewDialogOpen);
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const setSettingsModalOpen = useWorkspaceShellStore((s) => s.setSettingsModalOpen);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const openCreateSpaceDialog = useWorkspaceShellStore((s) => s.openCreateSpaceDialog);
  const openEditSpaceDialog = useWorkspaceShellStore((s) => s.openEditSpaceDialog);
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);

  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);

  const navigateToRawPath = useCallback(
    (targetPath: string) => {
      navigateWorkspacePath(router, targetPath);
    },
    [router],
  );

  const handleMobileNavOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setQuickCaptureOpen(false);
        if (!isDesktop) setActiveRightRail(null);
      }
      setMobileNavOpen(next);
    },
    [isDesktop, setActiveRightRail, setMobileNavOpen, setQuickCaptureOpen],
  );

  const handleToggleRightRail = useCallback(
    (kind: Parameters<typeof toggleRightRail>[0]) => {
      if (!isDesktop && activeRightRail !== kind) {
        setMobileNavOpen(false);
        setQuickCaptureOpen(false);
      }
      toggleRightRail(kind);
    },
    [activeRightRail, isDesktop, setMobileNavOpen, setQuickCaptureOpen, toggleRightRail],
  );

  const closeDrawers = useCallback(() => {
    setMobileNavOpen(false);
    setPeekOpen(false);
  }, [setMobileNavOpen, setPeekOpen]);

  const hideSidebar = embedConfig.hideSidebar;
  const hideTopbar = embedConfig.hideTopbar;
  const hideMobileNav = embedConfig.hideMobileNav;
  const hideQuickCapture = embedConfig.hideQuickCapture || embedConfig.readonly;

  const showDesktopSidebar = !isSettingsRoute && !hideSidebar && !sidebarCollapsed;
  const isInsetDesktop = shellStyle === "inset" && !isSettingsRoute && !embedConfig.embed;

  const renderSidebar = (mode: "desktop" | "peek" | "drawer") => (
    <WorkspaceSidebar
      effectiveTheme={effectiveTheme}
      fixedWidth={mode === "desktop" ? sidebarPane.width : undefined}
      isDrawer={mode === "drawer"}
      isPeek={mode === "peek"}
      isSettingsRoute={isSettingsRoute}
      onCloseDrawers={closeDrawers}
      onOpenCommandPalette={() => {
        closeDrawers();
        setCommandOpen(true);
      }}
      onOpenNewDoc={(options) => navigation.openNewDocument?.(options)}
      onOpenOnboarding={() => {
        closeDrawers();
        setOnboardingOpen(true);
      }}
      onOpenSavedViewDialog={() => setSavedViewDialogOpen(true)}
      onOpenSettingsModal={() => openSettingsModal()}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onOpenSpaceDialog={(opts) => {
        if (opts.editingSpace) {
          openEditSpaceDialog(opts.editingSpace);
          return;
        }
        openCreateSpaceDialog({ defaultParentId: opts.defaultParentId });
      }}
      onSetSidebarCollapsed={setSidebarCollapsed}
      onToggleTheme={toggleLightDark}
      pathname={pathname}
      realtimeState={realtime.state}
      reconnectAttempt={realtime.reconnectAttempt}
      searchStr={searchStr}
    />
  );

  const handleReloadApp = useCallback((): void | Promise<void> => {
    if (webSync) {
      return webSync.applyPwaUpdateSafely();
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
    return undefined;
  }, [webSync]);

  const outletContent = (
    <ViewErrorBoundary
      onGoToday={() => void navigate({ to: "/daily" })}
      onReloadApp={handleReloadApp}
      resetKey={`${pathname}${searchStr}`}
    >
      <Suspense fallback={<RouteContentFallback />}>
        <Outlet />
      </Suspense>
    </ViewErrorBoundary>
  );

  return (
    <UniversalDropzoneProvider
      disabled={embedConfig.embed || embedConfig.readonly}
      onOpenDocument={(docId) => navigation.openDocument(docId)}
      spaces={spaces}
    >
      <PreferencesServerSyncBridge />
      <div
        className={cn(
          "inkade-shell-root flex h-svh w-full overflow-hidden text-foreground",
          isInsetDesktop ? "bg-[var(--studio-ground,var(--sidebar))] lg:p-1.5" : "bg-background",
        )}
      >
        {!isSettingsRoute && !hideSidebar ? (
          <>
            <aside
              aria-hidden={sidebarCollapsed || undefined}
              className={cn(
                "hidden h-full shrink-0 overflow-hidden lg:block",
                sidebarPane.isResizing
                  ? "transition-none"
                  : "transition-[width,opacity] duration-[var(--duration-fast)] ease-[var(--ease-link)]",
                sidebarCollapsed ? "pointer-events-none opacity-0" : "opacity-100",
              )}
              data-slot="app-sidebar"
              inert={sidebarCollapsed ? true : undefined}
              style={{ width: sidebarCollapsed ? "0px" : `${sidebarPane.width}px` }}
            >
              {renderSidebar("desktop")}
            </aside>
            {showDesktopSidebar ? (
              <ResizeHandle
                ariaLabel={t("nav.resizeSidebarAria")}
                className={cn("hidden lg:block", isInsetDesktop && "lg:w-1 lg:bg-transparent")}
                onResizeDelta={sidebarPane.resizeByDelta}
                onResizeEnd={() => sidebarPane.setIsResizing(false)}
                onResizeStart={() => sidebarPane.setIsResizing(true)}
                onReset={sidebarPane.resetWidth}
                orientation="vertical"
                valueMax={PANE_WIDTH_BOUNDS.sidebar.maxWidth}
                valueMin={200}
                valueNow={sidebarPane.width}
              />
            ) : null}
          </>
        ) : null}

        <SidebarHoverPeek
          enabled={!isSettingsRoute && !hideSidebar && sidebarCollapsed && isDesktop}
          onOpenChange={setPeekOpen}
          open={peekOpen}
        >
          {renderSidebar("peek")}
        </SidebarHoverPeek>

        {!hideSidebar && !hideMobileNav ? (
          <Drawer onOpenChange={handleMobileNavOpenChange} open={mobileNavOpen} position="left">
            <DrawerPopup
              className="w-[82vw] max-w-80 overflow-hidden bg-sidebar p-0"
              showCloseButton={false}
              variant="straight"
            >
              <DrawerHeader className="sr-only">
                <DrawerTitle>{t("nav.navMenu")}</DrawerTitle>
              </DrawerHeader>
              <div className="min-h-0 flex-1 overflow-hidden">{renderSidebar("drawer")}</div>
            </DrawerPopup>
          </Drawer>
        ) : null}

        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col overflow-hidden",
            isInsetDesktop && "lg:rounded-xl lg:border lg:border-border lg:bg-background",
          )}
        >
          {realtime.state === "fatal" ? (
            <div
              className="flex items-center justify-center gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1 text-xs text-destructive-text"
              role="alert"
            >
              <WifiOffIcon className="size-3.5 shrink-0" />
              <span>{t("nav.realtimeFatalBanner")}</span>
            </div>
          ) : null}
          {realtime.state === "reconnecting" &&
          webSync?.snapshot.syncState.online !== false &&
          !isAuthOfflineFallbackActive() &&
          (typeof navigator === "undefined" || navigator.onLine !== false) ? (
            <div
              className="flex items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1 text-xs text-warning-text"
              role="status"
            >
              <WifiOffIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {t("nav.realtimeBanner", { attempt: realtime.reconnectAttempt })}
              </span>
            </div>
          ) : null}

          {!hideTopbar && !isSettingsRoute ? (
            <WorkspaceTabStrip
              enabled={enableWorkspaceTabs}
              isDesktop={isDesktop}
              onNavigatePath={navigateToRawPath}
              onOpenCommandPalette={() => setCommandOpen(true)}
              pathname={pathname}
              searchStr={searchStr}
            />
          ) : null}

          <WorkspaceSyncOverlays
            onOpenRelogin={() => void router.navigate({ to: "/settings", search: { section: "account" } })}
            onOpenSyncSettings={() => void router.navigate({ to: "/settings", search: { section: "sync" } })}
          />

          {routeMeta.hasViewHeader ? (
            outletContent
          ) : (
            <WorkspaceLayout paneManaged={routeMeta.paneManaged}>{outletContent}</WorkspaceLayout>
          )}
        </div>

        {!hideMobileNav && !isSettingsRoute ? (
          <MobileNavChrome
            hideQuickCapture={hideQuickCapture}
            onOpenQuickCapture={() => openQuickCapture()}
            pathname={pathname}
          />
        ) : null}
      </div>

      <ShellShortcutsBridge
        enableWorkspaceTabs={enableWorkspaceTabs}
        hideQuickCapture={hideQuickCapture}
        isDesktop={isDesktop}
        isSettingsRoute={isSettingsRoute}
        onNavigate={navigateToRawPath}
        onNavigateRawPath={navigateToRawPath}
        onOpenQuickCapture={() => openQuickCapture()}
        onOpenShortcuts={() => setShortcutsOpen((prev) => !prev)}
        onSetSidebarCollapsed={setSidebarCollapsed}
        onToggleCommandPalette={() => setCommandOpen((prev) => !prev)}
        onToggleRightRail={handleToggleRightRail}
        onToggleSettingsModal={() => setSettingsModalOpen((prev) => !prev)}
        pathname={pathname}
        searchStr={searchStr}
        sidebarCollapsed={sidebarCollapsed}
      />

      <ShellDialogsRegistry
        unsavedBlocker={{
          blocked: blockerBlocked,
          leavingSavePending,
          confirmMessage: unsavedConfirmMessage,
          hasSaveAndLeave,
          onKeepEditing: handleUnsavedKeepEditing,
          onDiscardAndLeave: handleUnsavedDiscardAndLeave,
          onSaveAndLeave: handleUnsavedSaveAndLeave,
        }}
      />
    </UniversalDropzoneProvider>
  );
}
