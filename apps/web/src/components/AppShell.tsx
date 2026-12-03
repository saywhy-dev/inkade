import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  type DocumentId,
  type DocumentKind,
  inboxTabSchema,
  type InkadeEventPayloadMap,
  type InkadePlaceChangedPayload,
  type InkadeSaveStateChangedPayload,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { buildDispatchPrompt } from "@inkade/ade-kit";
import {
  useInkadeDocuments,
  useInkadeRealtimeSync,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import {
  type InkadeHostActions,
  type InkadeNavigationAdapter,
  type InkadeNotifier,
  InkadeViewsProvider,
  type InkadeViewsEnvironment,
  type NavigationBlockerOptions,
} from "@inkade/views/context";
import {
  useShellStyle,
  useThemePreference,
  useUserPreferences,
} from "@inkade/views/lib/preferences-store";
import {
  cn,
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  ResizeHandle,
  ScrollArea,
  useResizablePane,
} from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useBlocker, useNavigate, useRouterState } from "@tanstack/react-router";
import "@inkade/ui/katex.css";
import { WiFiOffIcon } from "@solar-icons/react/linear/wi-fi-off";
import type React from "react";
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  useCopyToClipboard,
  useLocalStorage,
  useMediaQuery,
} from "usehooks-ts";
import { useInspector } from "../hooks/use-inspector.tsx";
import { getApiBaseUrl, getStoredBearerToken } from "../lib/api.ts";
import { getAppBasePath } from "../lib/base-path.ts";
import { useEmbedBridge } from "../lib/embed-bridge.ts";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { isNativeMobileShell, postToNativeShell } from "../lib/mobile-shell.ts";
import { useWorkspaceTabsStore } from "@inkade/views/lib/workspace-tabs-store";
import { WorkspaceSplitPane } from "@inkade/views/components/WorkspaceSplitPane";
import { showErrorToast, showSuccessToast, showUndoToast } from "../lib/undo.ts";
import { DEFAULT_SETTINGS_SECTION, type SettingsSectionId } from "../pages/settings/types.ts";
import { resolveSettingsSection } from "../pages/settings/types.ts";
import type { DigitalGardenPresetSource } from "./DigitalGardenDialog.tsx";
import type { QuickCapturePrefill } from "./QuickCaptureDrawer.tsx";
import { RouteContentFallback } from "./RouteContentFallback.tsx";
import { RightRailManager } from "./shell/RightRailManager.tsx";
import { ShellDialogsRegistry } from "./shell/ShellDialogsRegistry.tsx";
import { ShellShortcutsBridge } from "./shell/ShellShortcutsBridge.tsx";
import { MobileNavChrome, TopHeaderBar } from "./TopHeaderBar.tsx";
import { SidebarHoverPeek, WorkspaceSidebar } from "./WorkspaceSidebar.tsx";
import type { SidebarMode } from "./workspace-sidebar/SidebarNavLink.tsx";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip.tsx";

const SIDEBAR_COLLAPSED_KEY = "inkade:sidebar:collapsed";

export interface AppActionsContextValue {
  readonly openNewDocumentDialog: (options?: {
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
  }) => void;
  readonly openQuickCapture: (prefill?: QuickCapturePrefill) => void;
  readonly openAskDrawer: () => void;
  readonly openCommandPalette: () => void;
  readonly openSettingsModal: (section?: SettingsSectionId) => void;
  readonly effectiveTheme: "light" | "dark";
  readonly sidebarMode: SidebarMode;
  readonly setSidebarMode: (mode: SidebarMode) => void;
  readonly docSidebarPanel: React.ReactNode | null;
  readonly setDocSidebarPanel: (panel: React.ReactNode | null) => void;
  readonly requestOpenSplitDoc: (docId: DocumentId) => void;
  readonly pendingSplitDocId: DocumentId | null;
  readonly clearPendingSplitDoc: () => void;
}

const AppActionsContext = createContext<AppActionsContextValue | null>(null);

export function useAppActions(): AppActionsContextValue {
  const ctx = useContext(AppActionsContext);
  if (!ctx) throw new Error("useAppActions must be used within AppShell");
  return ctx;
}

interface ActiveNavigationBlocker {
  readonly shouldBlock: boolean;
  readonly confirmMessage: string;
  readonly options?: NavigationBlockerOptions | undefined;
}

const EMPTY_NAVIGATION_BLOCKER: ActiveNavigationBlocker = {
  shouldBlock: false,
  confirmMessage: "",
};

const NavBlockerRegistryContext =
  createContext<React.MutableRefObject<ActiveNavigationBlocker> | null>(null);

function useRouterNavigationBlocker(
  shouldBlock: boolean,
  confirmMessage: string,
  options?: NavigationBlockerOptions,
): void {
  const registryRef = useContext(NavBlockerRegistryContext);

  useLayoutEffect(() => {
    if (!registryRef) return;
    registryRef.current = { shouldBlock, confirmMessage, options };
  }, [confirmMessage, options, registryRef, shouldBlock]);

  useEffect(() => {
    return () => {
      if (registryRef) {
        registryRef.current = EMPTY_NAVIGATION_BLOCKER;
      }
    };
  }, [registryRef]);
}

export function AppShell(): React.ReactElement {
  return <AppShellInner />;
}

function AppShellInner(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navBlockStateRef = useRef<ActiveNavigationBlocker>(EMPTY_NAVIGATION_BLOCKER);
  const bypassNavBlockerRef = useRef(false);
  const [leavingSavePending, setLeavingSavePending] = useState(false);

  const blocker = useBlocker({
    shouldBlockFn: () =>
      navBlockStateRef.current.shouldBlock && !bypassNavBlockerRef.current,
    withResolver: true,
    enableBeforeUnload: false,
  });

  const resetBypassFlagOnNextFrame = useCallback(() => {
    const clear = (): void => {
      bypassNavBlockerRef.current = false;
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(clear);
    } else if (typeof queueMicrotask === "function") {
      queueMicrotask(clear);
    } else {
      setTimeout(clear, 0);
    }
  }, []);

  const handleUnsavedKeepEditing = useCallback(() => {
    if (blocker.status === "blocked") {
      blocker.reset();
    }
  }, [blocker]);

  const handleUnsavedDiscardAndLeave = useCallback(() => {
    if (blocker.status !== "blocked") return;
    navBlockStateRef.current.options?.onDiscardAndLeave?.();
    bypassNavBlockerRef.current = true;
    blocker.proceed();
    resetBypassFlagOnNextFrame();
  }, [blocker, resetBypassFlagOnNextFrame]);

  const handleUnsavedSaveAndLeave = useCallback(() => {
    const saveAndLeave = navBlockStateRef.current.options?.onSaveAndLeave;
    if (!saveAndLeave || blocker.status !== "blocked") return;
    setLeavingSavePending(true);
    void Promise.resolve(saveAndLeave())
      .then((ok) => {
        if (!ok) {
          if (blocker.status === "blocked") {
            blocker.reset();
          }
          return;
        }
        bypassNavBlockerRef.current = true;
        blocker.proceed();
        resetBypassFlagOnNextFrame();
      })
      .finally(() => {
        setLeavingSavePending(false);
      });
  }, [blocker, resetBypassFlagOnNextFrame]);

  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const {
    activeRightRail,
    setActiveRightRail,
    toggleRightRail,
    open: inspectorOpen,
    toggleOpen: toggleInspector,
    setOpen: setInspectorOpen,
    target: inspectorTarget,
    setTarget: setInspectorTarget,
    openWithTab: openInspectorTab,
  } = useInspector();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isDesktop = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isAtLeast1440 = useMediaQuery("(min-width: 1440px)");
  const { effectiveTheme, toggleLightDark, setPreference: setThemePreference } =
    useThemePreference();
  const { shellStyle } = useShellStyle();
  const embedConfig = useEmbedConfig();
  const isSettingsRoute = pathname === "/settings" || pathname.startsWith("/settings/");

  const [, copyToClipboard] = useCopyToClipboard();
  const [sidebarCollapsed, setSidebarCollapsed] = useLocalStorage<boolean>(
    SIDEBAR_COLLAPSED_KEY,
    false,
    {
      serializer: (v) => (v ? "true" : "false"),
      deserializer: (raw) => raw === "true" || raw === "1",
    },
  );
  const [peekOpen, setPeekOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsModalSection, setSettingsModalSection] =
    useState<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [quickCapturePrefill, setQuickCapturePrefill] = useState<QuickCapturePrefill | null>(null);
  const [headerSlotElement, setHeaderSlotElement] = useState<HTMLElement | null>(null);
  const [desktopRailEl, setDesktopRailEl] = useState<HTMLElement | null>(null);
  const [mobileRailEl, setMobileRailEl] = useState<HTMLElement | null>(null);
  const [savedViewDialogOpen, setSavedViewDialogOpen] = useState(false);
  const [gardenDialog, setGardenDialog] = useState<{
    readonly open: boolean;
    readonly presetSource?: DigitalGardenPresetSource | null | undefined;
  }>({ open: false });
  const { preferences: userPrefs, updatePreferences } = useUserPreferences();
  const enableWorkspaceTabs = userPrefs.layout.enableWorkspaceTabs;
  const splitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const splitMode = useWorkspaceTabsStore((s) => s.splitMode);
  const splitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitPrimaryRatio = useWorkspaceTabsStore((s) => s.splitPrimaryRatio);
  const setSplitMode = useWorkspaceTabsStore((s) => s.setSplitMode);
  const setSplitDocId = useWorkspaceTabsStore((s) => s.setSplitDocId);
  const setSplitPrimaryRatio = useWorkspaceTabsStore((s) => s.setSplitPrimaryRatio);
  const closeSplit = useWorkspaceTabsStore((s) => s.closeSplit);
  const sidebarMode: SidebarMode = userPrefs.layout.sidebarMode;
  const setSidebarMode = useCallback(
    (next: SidebarMode) => {
      updatePreferences({ layout: { sidebarMode: next } });
    },
    [updatePreferences],
  );
  const [docSidebarPanel, setDocSidebarPanel] = useState<React.ReactNode | null>(null);
  const [pendingSplitDocId, setPendingSplitDocId] = useState<DocumentId | null>(null);
  const [mainScrolled, setMainScrolled] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);

  const [newDocDialog, setNewDocDialog] = useState<{
    readonly open: boolean;
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
  }>({ open: false });
  const [spaceDialog, setSpaceDialog] = useState<{
    readonly open: boolean;
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }>({ open: false });

  const sidebarPane = useResizablePane({
    storageKey: "inkade:pane:sidebar:v2",
    defaultWidth: 244,
    minWidth: 224,
    maxWidth: 320,
    side: "left",
  });
  const inspectorPane = useResizablePane({
    storageKey: "inkade:pane:inspector",
    defaultWidth: 336,
    minWidth: 300,
    maxWidth: 460,
    side: "right",
  });

  useEffect(() => {
    if (!pathname.startsWith("/daily")) {
      setActiveRightRail((prev) => (prev === "focus" ? null : prev));
    }
    if (!pathname.startsWith("/docs/") || !docSidebarPanel) {
      setActiveRightRail((prev) => (prev === "toc" ? null : prev));
    }
  }, [docSidebarPanel, pathname, setActiveRightRail]);

  useEffect(() => {
    if (isDesktop && splitOpen && !isAtLeast1440) {
      setActiveRightRail(null);
    }
  }, [isAtLeast1440, isDesktop, setActiveRightRail, splitOpen]);

  useEffect(() => {
    setMainScrolled(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [pathname]);

  const queryClient = useQueryClient();
  const realtimeToken = getStoredBearerToken();
  const shellEventHandlerRef = useRef<
    ((payload: InkadeEventPayloadMap["embed.shell_event"]) => void) | null
  >(null);
  const realtime = useInkadeRealtimeSync(queryClient, {
    enabled: true,
    baseUrl: getAppBasePath(),
    credentials: "include",
    ...(realtimeToken ? { token: realtimeToken } : {}),
    onEvent: (event) => {
      if (event.type === "embed.shell_event") {
        shellEventHandlerRef.current?.(event.payload);
      }
    },
  });
  const spacesQuery = useInkadeSpaces();
  const savedViewsQuery = useInkadeSavedViews();

  const openSettingsModal = useCallback((section?: SettingsSectionId) => {
    if (section) setSettingsModalSection(section);
    setSettingsModalOpen(true);
  }, []);

  const navigateToRawPath = useCallback(
    (targetPath: string) => {
      void navigate({ to: targetPath as never });
    },
    [navigate],
  );

  const openNewDocumentDialog = useCallback(
    (options?: { readonly spaceId?: SpaceId | undefined; readonly kind?: DocumentKind | undefined }) => {
      setNewDocDialog({ open: true, spaceId: options?.spaceId, kind: options?.kind });
    },
    [],
  );
  const handleMobileNavOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setQuickCaptureOpen(false);
        if (!isDesktop) setActiveRightRail(null);
      }
      setMobileNavOpen(next);
    },
    [isDesktop, setActiveRightRail],
  );
  const handleMobileRightRailOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setMobileNavOpen(false);
        setQuickCaptureOpen(false);
      } else {
        setActiveRightRail(null);
      }
    },
    [setActiveRightRail],
  );
  const handleToggleInspector = useCallback(() => {
    if (!isDesktop && activeRightRail !== "inspector") {
      setMobileNavOpen(false);
      setQuickCaptureOpen(false);
    }
    toggleInspector();
  }, [activeRightRail, isDesktop, toggleInspector]);
  const handleToggleRightRail = useCallback(
    (kind: Parameters<typeof toggleRightRail>[0]) => {
      if (!isDesktop && activeRightRail !== kind) {
        setMobileNavOpen(false);
        setQuickCaptureOpen(false);
      }
      toggleRightRail(kind);
    },
    [activeRightRail, isDesktop, toggleRightRail],
  );
  const handleQuickCaptureOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setMobileNavOpen(false);
        setActiveRightRail((prev) => (prev === "ask" || !isDesktop ? null : prev));
      }
      setQuickCaptureOpen(next);
      if (!next) setQuickCapturePrefill(null);
    },
    [isDesktop, setActiveRightRail],
  );
  const openQuickCapture = useCallback(
    (prefill?: QuickCapturePrefill) => {
      if (
        isNativeMobileShell() &&
        postToNativeShell({
          kind: "open_native_capture",
          ...(prefill?.target ? { target: prefill.target } : {}),
          ...(prefill?.text ? { text: prefill.text } : {}),
          ...(prefill?.sourceUrl ? { url: prefill.sourceUrl } : {}),
          ...(prefill?.title ? { title: prefill.title } : {}),
        })
      ) {
        return;
      }
      setMobileNavOpen(false);
      if (!isDesktop) setActiveRightRail(null);
      setQuickCapturePrefill(prefill ?? null);
      setQuickCaptureOpen(true);
    },
    [isDesktop, setActiveRightRail],
  );
  const openAskDrawer = useCallback(() => {
    if (!isDesktop) {
      setMobileNavOpen(false);
      setQuickCaptureOpen(false);
    }
    setActiveRightRail("ask");
  }, [isDesktop, setActiveRightRail]);
  const openCommandPalette = useCallback(() => setCommandOpen(true), []);
  const requestOpenSplitDoc = useCallback(
    (docId: DocumentId) => {
      if (isDesktop) {
        setActiveRightRail(null);
        useWorkspaceTabsStore.getState().openSplitDoc(docId);
        return;
      }
      setPendingSplitDocId(docId);
    },
    [isDesktop, setActiveRightRail],
  );
  const clearPendingSplitDoc = useCallback(() => {
    setPendingSplitDocId(null);
  }, []);
  const closeDrawers = useCallback(() => {
    setMobileNavOpen(false);
    setPeekOpen(false);
  }, []);

  const actionsValue = useMemo<AppActionsContextValue>(
    () => ({
      openNewDocumentDialog,
      openQuickCapture,
      openAskDrawer,
      openCommandPalette,
      openSettingsModal,
      effectiveTheme,
      sidebarMode,
      setSidebarMode,
      docSidebarPanel,
      setDocSidebarPanel,
      requestOpenSplitDoc,
      pendingSplitDocId,
      clearPendingSplitDoc,
    }),
    [openNewDocumentDialog, openQuickCapture, openAskDrawer, openCommandPalette, openSettingsModal, effectiveTheme, sidebarMode, setSidebarMode, docSidebarPanel, requestOpenSplitDoc, pendingSplitDocId, clearPendingSplitDoc],
  );

  const renderSidebar = (mode: "desktop" | "peek" | "drawer") => (
    <WorkspaceSidebar
      effectiveTheme={effectiveTheme}
      fixedWidth={mode === "desktop" ? sidebarPane.width : undefined}
      isDrawer={mode === "drawer"}
      isPeek={mode === "peek"}
      isSettingsRoute={isSettingsRoute}
      onCloseDrawers={closeDrawers}
      onOpenCommandPalette={() => { closeDrawers(); setCommandOpen(true); }}
      onOpenNewDoc={openNewDocumentDialog}
      onOpenOnboarding={() => { closeDrawers(); setOnboardingOpen(true); }}
      onOpenSavedViewDialog={() => setSavedViewDialogOpen(true)}
      onOpenSettingsModal={() => openSettingsModal()}
      onOpenShortcuts={() => setShortcutsOpen(true)}
      onOpenSpaceDialog={(opts) => setSpaceDialog({ open: true, ...opts })}
      onSetSidebarCollapsed={setSidebarCollapsed}
      onToggleTheme={toggleLightDark}
      pathname={pathname}
      realtimeState={realtime.state}
      reconnectAttempt={realtime.reconnectAttempt}
      searchStr={searchStr}
    />
  );

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const savedViews = savedViewsQuery.data ?? [];

  const hideSidebar = embedConfig.hideSidebar;
  const hideTopbar = embedConfig.hideTopbar;
  const hideInspector = embedConfig.hideInspector;
  const hideMobileNav = embedConfig.hideMobileNav;
  const hideQuickCapture =
    embedConfig.hideQuickCapture || embedConfig.hideFab || embedConfig.readonly;

  const showDesktopSidebar = !isSettingsRoute && !hideSidebar && !sidebarCollapsed;
  const isInsetDesktop =
    shellStyle === "inset" && !isSettingsRoute && !embedConfig.embed;
  const isPaneManagedRoute =
    pathname === "/library" ||
    pathname === "/tasks" ||
    pathname === "/daily" ||
    pathname.startsWith("/daily/") ||
    pathname === "/inbox" ||
    pathname === "/threads" ||
    pathname === "/ask" ||
    pathname === "/graph" ||
    pathname.startsWith("/spaces/") ||
    pathname.startsWith("/docs/");

  useEffect(() => {
    if (embedConfig.themeOverride) {
      setThemePreference(embedConfig.themeOverride);
    }
  }, [embedConfig.themeOverride, setThemePreference]);

  const [reportedSaveState, setReportedSaveState] = useState<InkadeSaveStateChangedPayload>({
    state: "saved",
    leaveLosesWork: false,
  });
  const [reportedPlace, setReportedPlace] = useState<InkadePlaceChangedPayload | null>(null);

  const embedBridge = useEmbedBridge({
    enabled: embedConfig.embed,
    currentPath: pathname,
    onNavigatePath: (nextPath) => {
      void navigate({ to: nextPath as never });
    },
    onGotoAnchor: (anchor) => {
      void navigate({
        to: "/docs/$docId",
        params: { docId: asDocumentId(anchor.documentId) },
        search: {
          ...(anchor.headingSlug ? { heading: anchor.headingSlug } : {}),
          ...(anchor.nodeId ? { nodeId: asOutlineNodeId(anchor.nodeId) } : {}),
          ...(anchor.highlightId ? { highlight: asHighlightId(anchor.highlightId) } : {}),
        },
      });
    },
  });

  const embedSummaryQuery = useInkadeWorkspaceSummary({ enabled: embedConfig.embed });

  const embedDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: embedConfig.embed });

  const {
    emitRouteChanged,
    emitStatusChanged,
    emitSaveStateChanged,
    emitPlaceChanged,
    handleServerShellEvent,
    canCopyClipboard,
    canOpenExternalUrl,
    canOpenThread,
    canSpawnThread,
    hostInfo,
    requestCopy,
    requestOpenThread,
    requestOpenUrl,
    requestSpawnThread,
  } = embedBridge;
  shellEventHandlerRef.current = handleServerShellEvent;

  useEffect(() => {
    if (!pathname.startsWith("/docs/")) {
      setReportedSaveState({ state: "saved", leaveLosesWork: false });
      setReportedPlace(null);
    }
  }, [pathname]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const effectiveSaveState: InkadeSaveStateChangedPayload = embedConfig.readonly
      ? { state: "readonly", leaveLosesWork: false }
      : realtime.state === "reconnecting"
        ? { state: "reconnecting", leaveLosesWork: reportedSaveState.leaveLosesWork }
        : reportedSaveState;
    emitSaveStateChanged(effectiveSaveState);
  }, [
    embedConfig.embed,
    embedConfig.readonly,
    emitSaveStateChanged,
    realtime.state,
    reportedSaveState,
  ]);

  useEffect(() => {
    if (!embedConfig.embed || !reportedPlace) return;
    emitPlaceChanged(reportedPlace);
  }, [embedConfig.embed, emitPlaceChanged, reportedPlace]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const docId = pathname.startsWith("/docs/")
      ? decodeURIComponent(pathname.slice("/docs/".length).split("/")[0] ?? "")
      : undefined;
    const spaceId = pathname.startsWith("/spaces/")
      ? decodeURIComponent(pathname.slice("/spaces/".length).split("/")[0] ?? "")
      : undefined;
    const dailyDate =
      pathname === "/daily"
        ? new Date().toISOString().slice(0, 10)
        : pathname.startsWith("/daily/")
          ? decodeURIComponent(pathname.slice("/daily/".length).split("/")[0] ?? "")
          : undefined;
    emitRouteChanged({
      path: pathname,
      ...(docId ? { documentId: docId } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(dailyDate ? { dailyDate } : {}),
    });
  }, [emitRouteChanged, embedConfig.embed, pathname]);

  const embedUnreadDocsCount = useMemo(
    () => (embedDocsQuery.data ?? []).filter((d) => d.trashedAt === null && d.unreadAgentUpdate).length,
    [embedDocsQuery.data],
  );
  const embedWaitingCount = embedSummaryQuery.data?.attentionThreadsCount ?? 0;

  useEffect(() => {
    if (!embedConfig.embed) return;
    emitStatusChanged({
      waitingCount: embedWaitingCount,
      unreadDocsCount: embedUnreadDocsCount,
      activeToolCalls: realtime.activeTools.length,
    });
  }, [
    emitStatusChanged,
    embedConfig.embed,
    embedUnreadDocsCount,
    embedWaitingCount,
    realtime.activeTools.length,
  ]);

  const viewsNavigation = useMemo<InkadeNavigationAdapter>(
    () => ({
      openDocument: (documentId, options) => {
        void navigate({
          to: "/docs/$docId",
          params: { docId: documentId },
          ...(options?.nodeId ||
          options?.heading ||
          options?.highlight ||
          options?.page ||
          options?.annotation
            ? {
                search: {
                  ...(options.nodeId ? { nodeId: options.nodeId } : {}),
                  ...(options.heading ? { heading: options.heading } : {}),
                  ...(options.highlight ? { highlight: options.highlight } : {}),
                  ...(options.page ? { page: options.page } : {}),
                  ...(options.annotation ? { annotation: options.annotation } : {}),
                },
              }
            : {}),
        });
      },
      openDaily: (date, options) => {
        if (date) {
          void navigate({
            to: "/daily/$date",
            params: { date },
            search: options?.nodeId ? { nodeId: options.nodeId } : {},
          });
        } else {
          void navigate({ to: "/daily" });
        }
      },
      openSpace: (spaceId) => {
        void navigate({ to: "/spaces/$spaceId", params: { spaceId } });
      },
      openLibrary: (filter) => {
        void navigate({
          to: "/library",
          search: {
            ...(filter?.spaceId ? { spaceId: filter.spaceId } : {}),
            ...(filter?.kind ? { kind: filter.kind } : {}),
            ...(filter?.tag ? { tag: filter.tag } : {}),
            ...(filter?.pinnedOnly ? { pinnedOnly: true } : {}),
            ...(filter?.unreadOnly ? { unreadOnly: true } : {}),
            ...(filter?.viewId ? { viewId: filter.viewId } : {}),
          },
        });
      },
      openThreads: (filter) => {
        if (filter?.conflictMode && typeof window !== "undefined") {
          window.sessionStorage.setItem("inkade:threads:initial-mode", "conflicts");
        }
        void navigate({
          to: "/threads",
          search: filter?.conflictMode ? { mode: "conflicts" } : {},
        });
      },
      openTasks: () => {
        void navigate({ to: "/tasks" });
      },
      openInbox: (options) => {
        const parsed = options?.tab ? inboxTabSchema.safeParse(options.tab) : null;
        const tab = parsed?.success ? parsed.data : undefined;
        void navigate({ to: "/inbox", search: tab ? { tab } : {} });
      },
      openTrash: () => {
        void navigate({ to: "/trash" });
      },
      openAsk: () => {
        void navigate({ to: "/ask" });
      },
      openGraph: () => {
        void navigate({ to: "/graph" });
      },
      openConnect: () => {
        void navigate({ to: "/connect" });
      },
      openSettings: (section) => {
        void navigate({
          to: "/settings/$section",
          params: { section: resolveSettingsSection(section) },
        });
      },
      useNavigationBlocker: useRouterNavigationBlocker,
    }),
    [navigate],
  );

  const viewsHostActions = useMemo<InkadeHostActions>(
    () => ({
      openNewDocument: openNewDocumentDialog,
      openQuickCapture,
      openCreateSpace: (options) =>
        setSpaceDialog({
          open: true,
          ...(options?.defaultParentId !== undefined
            ? { defaultParentId: options.defaultParentId }
            : {}),
        }),
      openEditSpace: (spaceId) => {
        const editingSpace = spaces.find((s) => s.id === spaceId) ?? null;
        setSpaceDialog({ open: true, editingSpace });
      },
      openInspectorTab,
      setInspectorOpen,
      toggleInspector,
      setActiveRightRail,
      toggleRightRail,
      setSidebarMode,
      syncInspectorTarget: setInspectorTarget,
      registerDocSidebarPanel: setDocSidebarPanel,
      requestOpenSplitDoc,
      workspaceSplitManaged: isDesktop && !embedConfig.embed && !isSettingsRoute,
      pendingSplitDocId,
      clearPendingSplitDoc,
      copyText: async (text) => {
        if (embedConfig.embed && canCopyClipboard) {
          return requestCopy(text);
        }
        return copyToClipboard(text);
      },
      openExternalUrl: (url) => {
        if (embedConfig.embed && canOpenExternalUrl) {
          void requestOpenUrl(url);
          return;
        }
        if (typeof window !== "undefined") {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      },
      reportSaveState: setReportedSaveState,
      reportPlace: setReportedPlace,
      ...(embedConfig.embed && canSpawnThread
        ? {
            dispatchThread: async (target) => {
              const prompt = buildDispatchPrompt({
                adeKind: hostInfo?.hostId ?? "any",
                document: {
                  id: target.documentId,
                  title: target.documentTitle,
                  kind: target.nodeId ? "outline" : "article",
                },
                node: target.nodeId
                  ? { id: target.nodeId, contentMarkdown: target.excerpt, checked: false }
                  : null,
                selectionAnchor: target.selectionAnchor,
                excerpt: target.excerpt,
              });
              const title =
                target.defaultTitle?.trim() ||
                (target.nodeId || target.selectionAnchor
                  ? target.excerpt.replace(/\s+/g, " ").trim().slice(0, 80)
                  : "") ||
                target.documentTitle;
              await requestSpawnThread({
                documentId: target.documentId,
                documentTitle: target.documentTitle,
                ...(target.nodeId !== undefined ? { nodeId: target.nodeId } : {}),
                ...(target.selectionAnchor !== undefined
                  ? { selectionAnchor: target.selectionAnchor }
                  : {}),
                prompt,
                title,
              });
            },
          }
        : {}),
      ...(embedConfig.embed && canOpenThread
        ? {
            openThread: async (binding) => {
              await requestOpenThread(binding);
            },
          }
        : {}),
    }),
    [
      canCopyClipboard,
      canOpenExternalUrl,
      canOpenThread,
      canSpawnThread,
      clearPendingSplitDoc,
      copyToClipboard,
      embedConfig.embed,
      hostInfo?.hostId,
      isDesktop,
      isSettingsRoute,
      openInspectorTab,
      pendingSplitDocId,
      requestCopy,
      requestOpenThread,
      requestOpenUrl,
      requestSpawnThread,
      openNewDocumentDialog,
      openQuickCapture,
      requestOpenSplitDoc,
      setInspectorOpen,
      setActiveRightRail,
      toggleRightRail,
      setInspectorTarget,
      setSidebarMode,
      spaces,
      toggleInspector,
    ],
  );

  const viewsNotifier = useMemo<InkadeNotifier>(
    () => ({
      success: showSuccessToast,
      error: showErrorToast,
      withUndo: showUndoToast,
    }),
    [],
  );

  const viewsEnvironment = useMemo<InkadeViewsEnvironment>(
    () => ({
      effectiveTheme,
      inspectorOpen: !hideInspector && inspectorOpen,
      activeRightRail: hideInspector ? null : activeRightRail,
      headerSlotElement: isMdUp && !hideTopbar && !isSettingsRoute ? headerSlotElement : null,
      rightRailSlotElement: isDesktop ? desktopRailEl : mobileRailEl,
      readonly: embedConfig.readonly,
      density: embedConfig.density,
      embed: embedConfig.embed,
      hostId: embedBridge.hostInfo?.hostId ?? embedConfig.hostId,
      canSpawnThreadHost: embedConfig.embed && embedBridge.canSpawnThread,
      canOpenThreadHost: embedConfig.embed && embedBridge.canOpenThread,
      documentBaseUrl: getApiBaseUrl(),
    }),
    [
      activeRightRail,
      desktopRailEl,
      effectiveTheme,
      embedBridge.canOpenThread,
      embedBridge.canSpawnThread,
      embedBridge.hostInfo?.hostId,
      embedConfig.density,
      embedConfig.embed,
      embedConfig.hostId,
      embedConfig.readonly,
      headerSlotElement,
      hideInspector,
      hideTopbar,
      inspectorOpen,
      isDesktop,
      isMdUp,
      isSettingsRoute,
      mobileRailEl,
    ],
  );

  return (
    <NavBlockerRegistryContext.Provider value={navBlockStateRef}>
      <InkadeViewsProvider
        environment={viewsEnvironment}
        hostActions={viewsHostActions}
        navigation={viewsNavigation}
        notifier={viewsNotifier}
      >
      <AppActionsContext.Provider value={actionsValue}>
        <div
        className={cn(
          "inkade-shell-root flex h-svh w-full overflow-hidden text-foreground",
          embedBridge.connected && "inkade-host-bridge",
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
              <DrawerHeader className="sr-only"><DrawerTitle>{t("nav.navMenu")}</DrawerTitle></DrawerHeader>
              <DrawerContent className="h-full">{renderSidebar("drawer")}</DrawerContent>
            </DrawerPopup>
          </Drawer>
        ) : null}

        <div
          className={cn(
            "flex min-w-0 flex-1 overflow-hidden",
            isInsetDesktop && "lg:rounded-xl lg:border lg:border-border lg:bg-background",
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {realtime.state === "reconnecting" ? (
              <div className="flex items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1 text-xs text-warning-foreground" role="status">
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

            {!hideTopbar ? (
              <TopHeaderBar
                activeAgentTools={realtime.activeTools}
                activeRightRail={activeRightRail}
                hasDocToc={Boolean(docSidebarPanel) && pathname.startsWith("/docs/")}
                hideInspector={hideInspector}
                hideQuickCapture={hideQuickCapture}
                hideSidebarTrigger={hideSidebar}
                inspectorDoc={inspectorTarget.document}
                inspectorOpen={inspectorOpen}
                isSettingsRoute={isSettingsRoute}
                onBackToWorkspace={() => void navigate({ to: "/daily" })}
                onExpandSidebar={() => setSidebarCollapsed(false)}
                onHeaderSlotRef={setHeaderSlotElement}
                onOpenCommandPalette={() => setCommandOpen(true)}
                onOpenMobileNav={() => handleMobileNavOpenChange(true)}
                onOpenQuickCapture={() => openQuickCapture()}
                onToggleInspector={handleToggleInspector}
                onToggleRightRail={handleToggleRightRail}
                pathname={pathname}
                realtimeState={realtime.state}
                reconnectAttempt={realtime.reconnectAttempt}
                scrolled={mainScrolled}
                searchStr={searchStr}
                sidebarCollapsed={sidebarCollapsed}
              />
            ) : null}

            {(() => {
              const primaryDocId = pathname.startsWith("/docs/")
                ? asDocumentId(decodeURIComponent(pathname.slice("/docs/".length).split("/")[0] ?? ""))
                : null;
              const mainElement = isPaneManagedRoute ? (
                <main
                  className={cn(
                    "flex min-h-0 flex-1 flex-col overflow-hidden",
                    hideMobileNav ? "pb-0" : "pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0",
                  )}
                >
                  <Suspense fallback={<RouteContentFallback />}>
                    <Outlet />
                  </Suspense>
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
                        hideMobileNav
                          ? "pb-4"
                          : isSettingsRoute
                            ? "pb-20 md:pb-0"
                            : "pb-20 md:pb-6",
                      )}
                    >
                      <Suspense fallback={<RouteContentFallback />}>
                        <Outlet />
                      </Suspense>
                    </div>
                  </ScrollArea>
                </main>
              );

              const showWorkspaceSplit =
                isDesktop && splitOpen && !embedConfig.embed && !isSettingsRoute;
              if (!showWorkspaceSplit) {
                return mainElement;
              }

              return (
                <Group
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
                >
                  <Panel
                    className="flex min-h-0 min-w-0 flex-col"
                    defaultSize={`${splitPrimaryRatio}%`}
                    id="primary"
                    minSize="35%"
                  >
                    {mainElement}
                  </Panel>
                  <Separator
                    aria-label={t("document.splitPaneHeader")}
                    className="hidden w-1.5 shrink-0 cursor-col-resize bg-border/60 transition-colors hover:bg-primary/40 focus-visible:outline-none lg:block"
                  />
                  <Panel
                    className="hidden min-h-0 min-w-0 flex-col lg:flex"
                    defaultSize={`${100 - splitPrimaryRatio}%`}
                    id="split"
                    maxSize="65%"
                    minSize="25%"
                  >
                    <WorkspaceSplitPane
                      isPrimaryDailyToday={pathname === "/daily"}
                      onChangeSplitDocId={(nextId) => setSplitDocId(nextId)}
                      onChangeSplitMode={(nextMode) => setSplitMode(nextMode)}
                      onClose={closeSplit}
                      onSwapPrimary={(targetDocId) => {
                        if (primaryDocId && primaryDocId !== targetDocId) {
                          setSplitDocId(primaryDocId);
                          setSplitMode("doc");
                        }
                        void navigate({ to: "/docs/$docId", params: { docId: targetDocId } });
                      }}
                      primaryDocumentId={primaryDocId}
                      splitDocId={splitDocId}
                      splitMode={splitMode}
                    />
                  </Panel>
                </Group>
              );
            })()}
          </div>

          <RightRailManager
            activeRightRail={activeRightRail}
            docSidebarPanel={docSidebarPanel}
            hideInspector={hideInspector}
            isDesktop={isDesktop}
            isSettingsRoute={isSettingsRoute}
            onCloseRightRail={() => setActiveRightRail(null)}
            onDesktopContainerChange={setDesktopRailEl}
            onMobileContainerChange={setMobileRailEl}
            onMobileOpenChange={handleMobileRightRailOpenChange}
            onResetWidth={inspectorPane.resetWidth}
            onResizeDelta={inspectorPane.resizeByDelta}
            onResizeEnd={() => inspectorPane.setIsResizing(false)}
            onResizeStart={() => inspectorPane.setIsResizing(true)}
            railWidth={inspectorPane.width}
          />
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
        onOpenGardenDialog={(presetSource) => setGardenDialog({ open: true, presetSource })}
        onOpenQuickCapture={() => openQuickCapture()}
        onOpenSettingsModal={openSettingsModal}
        onOpenShortcuts={() => setShortcutsOpen((prev) => !prev)}
        onOpenSplitFromEvent={(docId) => requestOpenSplitDoc(asDocumentId(docId))}
        onSetRightRail={setActiveRightRail}
        onSetSidebarCollapsed={setSidebarCollapsed}
        onToggleCommandPalette={() => setCommandOpen((prev) => !prev)}
        onToggleRightRail={handleToggleRightRail}
        onToggleSettingsModal={() => setSettingsModalOpen((prev) => !prev)}
        pathname={pathname}
        searchStr={searchStr}
        sidebarCollapsed={sidebarCollapsed}
      />

      <ShellDialogsRegistry
        blockerBlocked={blocker.status === "blocked"}
        commandOpen={commandOpen}
        effectiveTheme={effectiveTheme}
        gardenDialog={gardenDialog}
        hasSaveAndLeave={Boolean(navBlockStateRef.current.options?.onSaveAndLeave)}
        leavingSavePending={leavingSavePending}
        newDocDialog={newDocDialog}
        onCommandOpenChange={setCommandOpen}
        onDiscardAndLeave={handleUnsavedDiscardAndLeave}
        onGardenDialogOpenChange={(open) =>
          setGardenDialog((prev) => ({
            open,
            ...(open ? { presetSource: prev.presetSource } : {}),
          }))
        }
        onKeepEditing={handleUnsavedKeepEditing}
        onNavigateDocument={(docId) => void navigate({ to: "/docs/$docId", params: { docId } })}
        onNavigateRoute={(to) => void navigate({ to: to as never })}
        onNewDocDialogOpenChange={(open) => setNewDocDialog((prev) => ({ ...prev, open }))}
        onOnboardingOpenChange={setOnboardingOpen}
        onOpenAskDrawer={openAskDrawer}
        onOpenNewDocument={() => openNewDocumentDialog()}
        onOpenQuickCapture={() => openQuickCapture()}
        onOpenSettings={openSettingsModal}
        onQuickCaptureOpenChange={handleQuickCaptureOpenChange}
        onSaveAndLeave={handleUnsavedSaveAndLeave}
        onSavedViewDialogOpenChange={setSavedViewDialogOpen}
        onSettingsModalOpenChange={setSettingsModalOpen}
        onShortcutsOpenChange={setShortcutsOpen}
        onSpaceDialogOpenChange={(open) => setSpaceDialog((prev) => ({ ...prev, open }))}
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
        unsavedConfirmMessage={navBlockStateRef.current.confirmMessage}
      />
        </AppActionsContext.Provider>
      </InkadeViewsProvider>
    </NavBlockerRegistryContext.Provider>
  );
}
