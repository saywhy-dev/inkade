import { isDocumentSavedView } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSavedViews, useInkadeSpaces } from "@inkade/sdk/react";
import {
  cn,
  Drawer,
  DrawerHeader,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  ResizeHandle,
} from "@inkade/ui";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { WiFiOffIcon } from "@solar-icons/react/linear/wi-fi-off";
import type React from "react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import {
  PreferencesServerSyncBridge,
  useShellStyle,
  useSidebarCollapsed,
  useThemePreference,
  useUserPreferences,
} from "../features/shell/preferences-store.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { usePersistedPaneWidth } from "../features/shell/use-persisted-pane-width.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { RouteContentFallback } from "./RouteContentFallback.tsx";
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

const LazyDispatchAdeDialog = lazy(() =>
  import("../features/shell/DispatchAdeDialog.tsx").then((mod) => ({
    default: mod.DispatchAdeDialog,
  })),
);

function AppShellInner(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const navigation = useAppNavigation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });

  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { effectiveTheme, toggleLightDark } = useThemePreference();
  const { shellStyle } = useShellStyle();
  const embedConfig = useEmbedConfig();
  const { preferences: userPrefs } = useUserPreferences();
  const enableWorkspaceTabs = userPrefs.layout.enableWorkspaceTabs;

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
    defaultWidth: 244,
    minWidth: 224,
    maxWidth: 320,
    side: "left",
  });

  const peekOpen = useWorkspaceShellStore((s) => s.peekOpen);
  const setPeekOpen = useWorkspaceShellStore((s) => s.setPeekOpen);
  const mobileNavOpen = useWorkspaceShellStore((s) => s.mobileNavOpen);
  const setMobileNavOpen = useWorkspaceShellStore((s) => s.setMobileNavOpen);
  const commandOpen = useWorkspaceShellStore((s) => s.commandOpen);
  const setCommandOpen = useWorkspaceShellStore((s) => s.setCommandOpen);
  const shortcutsOpen = useWorkspaceShellStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useWorkspaceShellStore((s) => s.setShortcutsOpen);
  const onboardingOpen = useWorkspaceShellStore((s) => s.onboardingOpen);
  const setOnboardingOpen = useWorkspaceShellStore((s) => s.setOnboardingOpen);
  const savedViewDialogOpen = useWorkspaceShellStore((s) => s.savedViewDialogOpen);
  const setSavedViewDialogOpen = useWorkspaceShellStore((s) => s.setSavedViewDialogOpen);
  const settingsModalOpen = useWorkspaceShellStore((s) => s.settingsModalOpen);
  const setSettingsModalOpen = useWorkspaceShellStore((s) => s.setSettingsModalOpen);
  const settingsModalSection = useWorkspaceShellStore((s) => s.settingsModalSection);
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const quickCaptureOpen = useWorkspaceShellStore((s) => s.quickCaptureOpen);
  const setQuickCaptureOpen = useWorkspaceShellStore((s) => s.setQuickCaptureOpen);
  const quickCapturePrefill = useWorkspaceShellStore((s) => s.quickCapturePrefill);
  const openQuickCapture = useWorkspaceShellStore((s) => s.openQuickCapture);
  const spaceDialog = useWorkspaceShellStore((s) => s.spaceDialog);
  const setSpaceDialogOpen = useWorkspaceShellStore((s) => s.setSpaceDialogOpen);
  const openCreateSpaceDialog = useWorkspaceShellStore((s) => s.openCreateSpaceDialog);
  const openEditSpaceDialog = useWorkspaceShellStore((s) => s.openEditSpaceDialog);
  const gardenDialog = useWorkspaceShellStore((s) => s.gardenDialog);
  const setGardenDialogOpen = useWorkspaceShellStore((s) => s.setGardenDialogOpen);
  const dispatchDialogTarget = useWorkspaceShellStore((s) => s.dispatchDialogTarget);
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const [hasOpenedDispatchDialog, setHasOpenedDispatchDialog] = useState(
    () => dispatchDialogTarget !== null,
  );
  useEffect(() => {
    if (dispatchDialogTarget !== null) {
      setHasOpenedDispatchDialog(true);
    }
  }, [dispatchDialogTarget]);
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const setActiveRightRail = useWorkspaceShellStore((s) => s.setActiveRightRail);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);

  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const savedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isDocumentSavedView),
    [savedViewsQuery.data],
  );

  const navigateToRawPath = useCallback(
    (targetPath: string) => {
      void navigate({ to: targetPath as never });
    },
    [navigate],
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

  const outletContent = (
    <ViewErrorBoundary
      onGoToday={() => void navigate({ to: "/daily" })}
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
                valueMax={320}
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
              <WiFiOffIcon className="size-3.5 shrink-0" />
              <span>{t("nav.realtimeFatalBanner")}</span>
            </div>
          ) : realtime.state === "reconnecting" ? (
            <div
              className="flex items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1 text-xs text-warning-text"
              role="status"
            >
              <WiFiOffIcon className="size-3.5" />
              <span>{t("nav.realtimeBanner", { attempt: realtime.reconnectAttempt })}</span>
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

          {routeMeta.hasViewHeader ? (
            outletContent
          ) : (
            <WorkspaceLayout paneManaged={routeMeta.paneManaged}>{outletContent}</WorkspaceLayout>
          )}
        </div>

        {!hideMobileNav ? (
          <MobileNavChrome
            hideQuickCapture={hideQuickCapture}
            isSettingsRoute={isSettingsRoute}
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
        onNavigate={(to) => void navigate({ to: to as never })}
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
        blockerBlocked={blockerBlocked}
        commandOpen={commandOpen}
        effectiveTheme={effectiveTheme}
        gardenDialog={gardenDialog}
        hasSaveAndLeave={hasSaveAndLeave}
        leavingSavePending={leavingSavePending}
        onCommandOpenChange={setCommandOpen}
        onDiscardAndLeave={handleUnsavedDiscardAndLeave}
        onGardenDialogOpenChange={setGardenDialogOpen}
        onKeepEditing={handleUnsavedKeepEditing}
        onNavigateRoute={(to) => void navigate({ to: to as never })}
        onOnboardingOpenChange={setOnboardingOpen}
        onOpenAskDrawer={() => {
          if (!isDesktop) {
            setMobileNavOpen(false);
            setQuickCaptureOpen(false);
          }
          setActiveRightRail("ask");
        }}
        onOpenNewDocument={() => navigation.openNewDocument?.()}
        onOpenQuickCapture={() => openQuickCapture()}
        onOpenSettings={openSettingsModal}
        onQuickCaptureOpenChange={setQuickCaptureOpen}
        onSaveAndLeave={handleUnsavedSaveAndLeave}
        onSavedViewDialogOpenChange={setSavedViewDialogOpen}
        onSettingsModalOpenChange={setSettingsModalOpen}
        onShortcutsOpenChange={setShortcutsOpen}
        onSpaceDialogOpenChange={setSpaceDialogOpen}
        onToggleTheme={toggleLightDark}
        onboardingOpen={onboardingOpen}
        quickCaptureOpen={quickCaptureOpen}
        quickCapturePrefill={quickCapturePrefill}
        savedViewDialogOpen={savedViewDialogOpen}
        savedViewsCount={savedViews.length}
        settingsModalOpen={settingsModalOpen}
        settingsModalSection={settingsModalSection}
        shortcutsOpen={shortcutsOpen}
        spaceDialog={spaceDialog}
        spaces={spaces}
        unsavedConfirmMessage={unsavedConfirmMessage}
      />

      {hasOpenedDispatchDialog || dispatchDialogTarget !== null ? (
        <Suspense fallback={null}>
          <LazyDispatchAdeDialog
            onClose={() => openDispatchAdeDialog(null)}
            target={dispatchDialogTarget}
          />
        </Suspense>
      ) : null}
    </UniversalDropzoneProvider>
  );
}
