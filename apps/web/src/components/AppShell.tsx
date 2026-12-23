import type { EffectiveTheme } from "@inkade/core";
import { SHELL_STYLES } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { useInkadeSpaces } from "@inkade/client-runtime";
import {
  cn,
  Drawer,
  DrawerHeader,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  ResizeHandle,
  Spinner,
} from "@inkade/ui";
import { invalidateSessionCaches } from "../lib/query-invalidation.ts";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { Suspense, useCallback, useEffect, useMemo } from "react";
import {
  disposeAppMirrorSchedulerRuntime,
  useAppMirrorSchedulerRuntime,
} from "../features/desktop/mirror-scheduler-runtime.ts";
import { TaskReminderPollerHost } from "../features/tasks/TaskReminderPollerHost.tsx";
import { useMediaQuery } from "usehooks-ts";
import { GlobalStatusBannerHost } from "../features/shell/GlobalStatusBannerHost.tsx";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import {
  PreferencesServerSyncBridge,
  useShellStyle,
  useSidebarCollapsed,
  useThemePreference,
  useUserPreferences,
} from "../features/shell/preferences-store.ts";
import { usePersistedPaneWidth } from "../features/shell/use-persisted-pane-width.ts";
import { SearchShortcutOwnerProvider } from "../features/shell/SearchShortcutOwnerContext.tsx";
import { PANE_WIDTH_BOUNDS } from "../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { useWebSyncActions, WorkspaceSyncOverlays } from "../features/sync/index.ts";
import { useWorkspaceSyncBannerActions } from "../features/sync/WorkspaceSyncOverlays.tsx";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { sessionConnectivityStore } from "../lib/session-connectivity-store.ts";
import { lazyNamed } from "../router/lazy-named.ts";
import { useOptionalAuthRetryOnline } from "./auth/AuthGateSupport.tsx";
import { RouteContentFallback } from "./RouteContentFallback.tsx";
import {
  navigateWorkspacePath,
  type WorkspacePathNavigationOptions,
} from "./shell/route-meta-resolver.ts";
import { ShellDialogsRegistry } from "./shell/ShellDialogsRegistry.tsx";
import { ShellShortcutsBridge } from "./shell/ShellShortcutsBridge.tsx";
import { UniversalDropzoneProvider } from "./shell/UniversalDropzoneProvider.tsx";
import { useAppShellLifecycle } from "./shell/useAppShellLifecycle.ts";
import { ViewErrorBoundary } from "./shell/ViewErrorBoundary.tsx";
import { WorkspaceLayout } from "./shell/WorkspaceLayout.tsx";
import { MobileNavChrome } from "./TopHeaderBar.tsx";
import { SidebarHoverPeek, WorkspaceSidebar } from "./WorkspaceSidebar.tsx";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip.tsx";

const LazySignInView = lazyNamed(() => import("./auth/SignInView.tsx"), "SignInView");

export function AppShell(): React.ReactElement {
  return <AppShellInner />;
}

function AppShellGlobalBanner({
  embed,
  onRetryRealtime,
}: {
  readonly embed: boolean;
  readonly onRetryRealtime: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const syncActions = useWorkspaceSyncBannerActions();
  const retryAuthOnline = useOptionalAuthRetryOnline();

  const handleRetryConnection = useCallback(async () => {
    await retryAuthOnline?.();
    const { phase } = sessionConnectivityStore.getState();
    if (phase === "reconnecting" || phase === "server_unreachable") {
      onRetryRealtime();
    }
    if (syncActions && phase !== "offline_local") {
      if (syncActions.isDegraded) {
        await syncActions.retryStart();
      } else {
        await syncActions.triggerSyncNow();
      }
    }
  }, [onRetryRealtime, retryAuthOnline, syncActions]);

  const handleOpenSyncSettings = useCallback(() => {
    void navigate({ to: "/settings/$section", params: { section: "sync" } });
  }, [navigate]);

  const handleInPlaceReloginSuccess = useCallback(
    async (close: () => void) => {
      sessionConnectivityStore.resetAfterRelogin();
      void invalidateSessionCaches(queryClient, { whoami: true });
      try {
        await syncActions?.resumeAfterRelogin();
      } catch (err) {
        inkadeNotifier.error(t("common.unknownError"), err);
      } finally {
        close();
      }
    },
    [queryClient, syncActions, t],
  );

  if (embed) return null;

  return (
    <GlobalStatusBannerHost
      onApplyPwaUpdate={syncActions?.applyPwaUpdateSafely}
      onDismissPwa={syncActions?.dismissPwaUpdate}
      onDismissSafariItp={syncActions?.dismissSafariItp}
      onExportEscapeZip={syncActions?.exportEscapeZip}
      onIgnoreDomainMigration={syncActions?.ignoreDomainMigration}
      onMigrateDomain={syncActions?.migrateFromPreviousNamespace}
      onOpenSyncSettings={handleOpenSyncSettings}
      onRetryConnection={handleRetryConnection}
      renderReauthContent={({ close }) => (
        <Suspense fallback={<div className="flex items-center justify-center py-8"><Spinner className="size-5" size="md" /></div>}>
          <LazySignInView
            allowSignup={false}
            compact
            embedded
            onAuthenticated={() => handleInPlaceReloginSuccess(close)}
            preserveSessionOnRelogin
          />
        </Suspense>
      )}
    />
  );
}

function AppShellSidebarChrome({
  isSettingsRoute,
  hideSidebar,
  hideMobileNav,
  sidebarCollapsed,
  isDesktop,
  isInsetDesktop,
  sidebarPane,
  peekOpen,
  setPeekOpen,
  mobileNavOpen,
  onMobileNavOpenChange,
  renderSidebar,
}: {
  readonly isSettingsRoute: boolean;
  readonly hideSidebar: boolean;
  readonly hideMobileNav: boolean;
  readonly sidebarCollapsed: boolean;
  readonly isDesktop: boolean;
  readonly isInsetDesktop: boolean;
  readonly sidebarPane: ReturnType<typeof usePersistedPaneWidth>;
  readonly peekOpen: boolean;
  readonly setPeekOpen: (open: boolean) => void;
  readonly mobileNavOpen: boolean;
  readonly onMobileNavOpenChange: (open: boolean) => void;
  readonly renderSidebar: (mode: "desktop" | "peek" | "drawer") => React.ReactElement;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const showDesktopSidebar = !isSettingsRoute && !hideSidebar && !sidebarCollapsed;

  return (
    <>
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
        <Drawer onOpenChange={onMobileNavOpenChange} open={mobileNavOpen} position="left">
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
    </>
  );
}

function useAppShellSidebarRenderer(params: {
  readonly effectiveTheme: EffectiveTheme;
  readonly sidebarWidth: number;
  readonly isSettingsRoute: boolean;
  readonly pathname: string;
  readonly searchStr: string;
  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly closeDrawers: () => void;
  readonly setSidebarCollapsed: (collapsed: boolean) => void;
  readonly toggleLightDark: () => void;
}) {
  const navigation = useAppNavigation();
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const setOnboardingOpen = useWorkspaceShellStore((s) => s.setOnboardingOpen);
  const setSavedViewDialogOpen = useWorkspaceShellStore((s) => s.setSavedViewDialogOpen);
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const openCreateSpaceDialog = useWorkspaceShellStore((s) => s.openCreateSpaceDialog);
  const openEditSpaceDialog = useWorkspaceShellStore((s) => s.openEditSpaceDialog);

  return (mode: "desktop" | "peek" | "drawer") => (
    <WorkspaceSidebar
      effectiveTheme={params.effectiveTheme}
      fixedWidth={mode === "desktop" ? params.sidebarWidth : undefined}
      isDrawer={mode === "drawer"}
      isPeek={mode === "peek"}
      isSettingsRoute={params.isSettingsRoute}
      onCloseDrawers={params.closeDrawers}
      onOpenCommandPalette={() => { params.closeDrawers(); setCommandOpen(true); }}
      onOpenNewDoc={(options) => navigation.openNewDocument?.(options)}
      onOpenOnboarding={() => { params.closeDrawers(); setOnboardingOpen(true); }}
      onOpenQuickCapture={() => { params.closeDrawers(); openQuickCapture(); }}
      onOpenSavedViewDialog={() => setSavedViewDialogOpen(true)}
      onOpenSettingsModal={() => openSettingsModal()}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onOpenSpaceDialog={(opts) => {
        if (opts.editingSpace) { openEditSpaceDialog(opts.editingSpace); return; }
        openCreateSpaceDialog({ defaultParentId: opts.defaultParentId });
      }}
      onSetSidebarCollapsed={params.setSidebarCollapsed}
      onToggleTheme={params.toggleLightDark}
      pathname={params.pathname}
      realtimeState={params.realtimeState}
      reconnectAttempt={params.reconnectAttempt}
      searchStr={params.searchStr}
    />
  );
}

function AppShellInner(): React.ReactElement {
  const router = useRouter();
  const navigate = useNavigate();
  const navigation = useAppNavigation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { shellStyle } = useShellStyle();
  const embedConfig = useEmbedConfig();
  const webSync = useWebSyncActions();
  const enableWorkspaceTabs = useUserPreferences().preferences.layout.enableWorkspaceTabs;
  // Owned by the app shell, never by the settings route: closing settings must not stop it.
  useAppMirrorSchedulerRuntime();
  useEffect(() => () => disposeAppMirrorSchedulerRuntime(), []);
  const lifecycle = useAppShellLifecycle(embedConfig);
  const isSettingsRoute = Boolean(lifecycle.routeMeta.isSettings);
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed();
  const sidebarPane = usePersistedPaneWidth({ pane: "sidebar", ...PANE_WIDTH_BOUNDS.sidebar, side: "left" });

  const peekOpen = useWorkspaceShellStore((s) => s.peekOpen);
  const setPeekOpen = useWorkspaceShellStore((s) => s.setPeekOpen);
  const mobileNavOpen = useWorkspaceShellStore((s) => s.mobileNavOpen);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const setSettingsModalOpen = useWorkspaceShellStore((s) => s.setSettingsModalOpen);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);

  const spacesQuery = useInkadeSpaces();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const navigateToRawPath = useCallback(
    (targetPath: string, options?: WorkspacePathNavigationOptions) =>
      navigateWorkspacePath(router, targetPath, options),
    [router],
  );
  const handleMobileNavOpenChange = useCallback((next: boolean) => {
    if (next) { setQuickCaptureOpen(false); if (!isDesktop) setActiveRightRail(null); }
    setMobileNavOpen(next);
  }, [isDesktop, setActiveRightRail, setMobileNavOpen, setQuickCaptureOpen]);
  const handleToggleRightRail = useCallback((kind: Parameters<typeof toggleRightRail>[0]) => {
    if (!isDesktop && activeRightRail !== kind) { setMobileNavOpen(false); setQuickCaptureOpen(false); }
    toggleRightRail(kind);
  }, [activeRightRail, isDesktop, setMobileNavOpen, setQuickCaptureOpen, toggleRightRail]);
  const closeDrawers = useCallback(() => { setMobileNavOpen(false); setPeekOpen(false); }, [setMobileNavOpen, setPeekOpen]);
  const handleReloadApp = useCallback((): void | Promise<void> => {
    if (webSync) return webSync.applyPwaUpdateSafely();
    if (typeof window !== "undefined") window.location.reload();
    return undefined;
  }, [webSync]);

  const hideQuickCapture = embedConfig.hideQuickCapture || embedConfig.readonly;
  const isInsetDesktop =
    shellStyle === SHELL_STYLES.byKey.Inset && !isSettingsRoute && !embedConfig.embed;
  const renderSidebar = useAppShellSidebarRenderer({
    effectiveTheme, sidebarWidth: sidebarPane.width, isSettingsRoute, pathname, searchStr,
    realtimeState: lifecycle.realtime.state, reconnectAttempt: lifecycle.realtime.reconnectAttempt,
    closeDrawers, setSidebarCollapsed, toggleLightDark,
  });

  const outletContent = (
    <ViewErrorBoundary onGoToday={() => void navigate({ to: "/daily" })} onReloadApp={handleReloadApp} resetKey={`${pathname}${searchStr}`}>
      <Suspense fallback={<RouteContentFallback />}><Outlet /></Suspense>
    </ViewErrorBoundary>
  );

  return (
    <HotkeysProvider scope="shell">
      <UniversalDropzoneProvider disabled={embedConfig.embed || embedConfig.readonly} onOpenDocument={(docId) => navigation.openDocument(docId)} spaces={spaces}>
        <PreferencesServerSyncBridge />
        <TaskReminderPollerHost enabled={!embedConfig.embed && !embedConfig.readonly} />
        <HotkeysProvider scope="workspace">
          <SearchShortcutOwnerProvider>
            <div className={cn("inkade-shell-root flex h-svh w-full overflow-hidden text-foreground", isInsetDesktop ? "bg-[var(--studio-ground,var(--sidebar))] lg:p-1.5" : "bg-background")}>
            <AppShellSidebarChrome
              hideMobileNav={embedConfig.hideMobileNav} hideSidebar={embedConfig.hideSidebar} isDesktop={isDesktop}
              isInsetDesktop={isInsetDesktop} isSettingsRoute={isSettingsRoute} mobileNavOpen={mobileNavOpen}
              onMobileNavOpenChange={handleMobileNavOpenChange} peekOpen={peekOpen} renderSidebar={renderSidebar}
              setPeekOpen={setPeekOpen} sidebarCollapsed={sidebarCollapsed} sidebarPane={sidebarPane}
            />
            <div className={cn("flex min-w-0 flex-1 flex-col overflow-hidden", isInsetDesktop && "lg:rounded-xl lg:border lg:border-border lg:bg-background")}>
              <AppShellGlobalBanner embed={embedConfig.embed} onRetryRealtime={lifecycle.retryRealtime} />
              {!embedConfig.hideTopbar && !isSettingsRoute ? (
                <WorkspaceTabStrip enabled={enableWorkspaceTabs} isDesktop={isDesktop} onNavigatePath={navigateToRawPath} onOpenCommandPalette={() => setCommandOpen(true)} pathname={pathname} searchStr={searchStr} />
              ) : null}
              <WorkspaceSyncOverlays />
              {lifecycle.routeMeta.hasViewHeader ? outletContent : <WorkspaceLayout paneManaged={lifecycle.routeMeta.paneManaged}>{outletContent}</WorkspaceLayout>}
            </div>
            {!embedConfig.hideMobileNav && !isSettingsRoute ? (
              <MobileNavChrome hideQuickCapture={hideQuickCapture} onOpenQuickCapture={() => openQuickCapture()} pathname={pathname} />
            ) : null}
          </div>
          <ShellShortcutsBridge
            enableWorkspaceTabs={enableWorkspaceTabs} hideQuickCapture={hideQuickCapture} isDesktop={isDesktop}
            isSettingsRoute={isSettingsRoute} onNavigate={navigateToRawPath} onNavigateRawPath={navigateToRawPath}
            onOpenQuickCapture={() => openQuickCapture()} onOpenShortcuts={() => setShortcutsOpen((prev) => !prev)}
            onSetSidebarCollapsed={setSidebarCollapsed} onToggleCommandPalette={() => setCommandOpen((prev) => !prev)}
            onToggleRightRail={handleToggleRightRail} onToggleSettingsModal={() => setSettingsModalOpen((prev) => !prev)}
            pathname={pathname} searchStr={searchStr} sidebarCollapsed={sidebarCollapsed}
          />
          </SearchShortcutOwnerProvider>
        </HotkeysProvider>
        <ShellDialogsRegistry
          unsavedBlocker={{
            blocked: lifecycle.blockerBlocked, leavingSavePending: lifecycle.leavingSavePending,
            confirmMessage: lifecycle.unsavedConfirmMessage, hasSaveAndLeave: lifecycle.hasSaveAndLeave,
            onKeepEditing: lifecycle.handleUnsavedKeepEditing, onDiscardAndLeave: lifecycle.handleUnsavedDiscardAndLeave,
            onSaveAndLeave: lifecycle.handleUnsavedSaveAndLeave,
          }}
        />
      </UniversalDropzoneProvider>
    </HotkeysProvider>
  );
}
