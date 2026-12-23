import { asDocumentId, type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  type ActiveAgentToolCall,
  type RecentAgentToolFailure,
  useInkadeSpaces,
} from "@inkade/client-runtime";
import { skipToken, useQuery } from "@tanstack/react-query";
import {
  Button,
  cn,
  ListTreeIcon,
  Tooltip,
  TooltipContent,
  TooltipCreateHandle,
  TooltipProvider,
  TooltipTrigger,
} from "@inkade/ui";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronsUpDownIcon,
  MenuIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  SearchIcon,
} from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useUnifiedWorkspaceBadges } from "../features/inbox/use-unified-badges.ts";
import {
  type AppHistoryRouter,
  getAppHistoryService,
  useAppHistory,
} from "../features/shell/app-history.ts";
import type { WorkspaceRightRailKind } from "../features/shell/route-meta.ts";
import { ConnectedSyncStatusPill } from "../features/sync/index.ts";
import { resolveRealtimeIndicator } from "./shell/realtime-indicator.ts";
import { matchRouteMeta } from "./shell/route-meta-resolver.ts";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { ActiveAgentActivityBadge } from "./top-header/ActiveAgentActivityBadge.tsx";
import { MobileNavChrome, type MobileNavChromeProps } from "./top-header/MobileNavChrome.tsx";
import { MobileViewSwitcherDrawer } from "./top-header/MobileViewSwitcherDrawer.tsx";
import { resolveMobileRouteMeta, TopHeaderBreadcrumb } from "./top-header/TopHeaderBreadcrumb.tsx";

export { MobileNavChrome, type MobileNavChromeProps };

export interface TopHeaderBarProps {
  readonly pathname: string;
  readonly searchStr: string;
  readonly isSettingsRoute: boolean;
  readonly sidebarCollapsed: boolean;
  readonly inspectorOpen: boolean;
  readonly activeRightRail?: WorkspaceRightRailKind | null | undefined;
  readonly hasDocToc?: boolean | undefined;
  readonly hasViewHeader?: boolean | undefined;
  readonly viewHeader?: React.ReactNode | undefined;
  readonly scrolled?: boolean | undefined;
  readonly scrollProgress?: number | undefined;
  readonly inspectorDoc: DocumentRecord | null;
  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly activeAgentTools?: readonly ActiveAgentToolCall[] | undefined;
  readonly recentToolFailures?: readonly RecentAgentToolFailure[] | undefined;
  readonly onDismissToolFailures?: (() => void) | undefined;
  readonly hideSidebarTrigger?: boolean | undefined;
  readonly hideQuickCapture?: boolean | undefined;
  readonly hideInspector?: boolean | undefined;
  readonly onOpenMobileNav: () => void;
  readonly onExpandSidebar: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onToggleInspector: () => void;
  readonly onToggleRightRail?: ((kind: WorkspaceRightRailKind) => void) | undefined;
  readonly onBackToWorkspace: () => void;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
}

type HeaderTooltipHandle = ReturnType<typeof TooltipCreateHandle<string>>;

function TopHeaderLeadingTriggers({
  hideSidebarTrigger,
  isSettingsRoute,
  sidebarCollapsed,
  headerTooltipHandle,
  onOpenMobileNav,
  onExpandSidebar,
  onOpenCommandPalette,
}: {
  readonly hideSidebarTrigger: boolean;
  readonly isSettingsRoute: boolean;
  readonly sidebarCollapsed: boolean;
  readonly headerTooltipHandle: HeaderTooltipHandle;
  readonly onOpenMobileNav: () => void;
  readonly onExpandSidebar: () => void;
  readonly onOpenCommandPalette: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {!hideSidebarTrigger ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.openMenu")}
          render={<Button aria-label={t("nav.openMenu")} className="shrink-0 lg:hidden" data-touch-expand="true" onClick={onOpenMobileNav} size="icon-sm" variant="ghost"><MenuIcon /></Button>}
        />
      ) : null}
      {!isSettingsRoute && !hideSidebarTrigger && sidebarCollapsed ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.expandSidebar")}
          render={<Button aria-label={t("nav.expandSidebar")} className="hidden shrink-0 lg:inline-flex" data-touch-expand="true" onClick={onExpandSidebar} size="icon-sm" variant="ghost"><PanelLeftOpenIcon /></Button>}
        />
      ) : null}
      {!isSettingsRoute ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.searchOrCommand")}
          render={<Button aria-label={t("nav.searchOrCommand")} className="shrink-0 md:hidden" data-touch-expand="true" onClick={onOpenCommandPalette} size="icon-sm" variant="ghost"><SearchIcon /></Button>}
        />
      ) : null}
    </>
  );
}

function TopHeaderTrailingActions({
  isSettingsRoute,
  hideInspector,
  hasDocToc,
  activeRightRail,
  inspectorOpen,
  recentToolFailures,
  headerTooltipHandle,
  onToggleRightRail,
  onOpenSyncSettings,
  onRetryConnection,
  onDismissToolFailures,
  onToggleInspector,
  onBackToWorkspace,
}: {
  readonly isSettingsRoute: boolean;
  readonly hideInspector: boolean;
  readonly hasDocToc: boolean;
  readonly activeRightRail?: WorkspaceRightRailKind | null | undefined;
  readonly inspectorOpen: boolean;
  readonly recentToolFailures: readonly RecentAgentToolFailure[];
  readonly headerTooltipHandle: HeaderTooltipHandle;
  readonly onToggleRightRail?: ((kind: WorkspaceRightRailKind) => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onRetryConnection?: (() => void | Promise<void>) | undefined;
  readonly onDismissToolFailures?: (() => void) | undefined;
  readonly onToggleInspector: () => void;
  readonly onBackToWorkspace: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isSettingsRoute) {
    return (
      <div className="flex shrink-0 items-center gap-1 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:2px]">
        <ConnectedSyncStatusPill onOpenSyncSettings={onOpenSyncSettings} onRetryConnection={onRetryConnection} />
        {recentToolFailures.length > 0 ? (
          <ActiveAgentActivityBadge
            activeAgentTools={[]}
            activeRunCount={0}
            onDismissFailures={onDismissToolFailures}
            recentToolFailures={recentToolFailures}
          />
        ) : null}
        <Button
          className="max-w-[8.5rem] shrink-0 transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985] sm:max-w-none"
          data-touch-expand="true"
          onClick={onBackToWorkspace}
          size="sm"
          variant="outline"
        >
          <ArrowLeftIcon className="shrink-0" />
          <span className="truncate">{t("common.backToWorkspace")}</span>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-1 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:2px]">
      {!hideInspector && hasDocToc && onToggleRightRail ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.sidebarModeDoc")}
          render={
            <Button
              aria-label={t("nav.sidebarModeDoc")} aria-pressed={activeRightRail === "toc"}
              className="hidden lg:inline-flex" data-touch-expand="true" onClick={() => onToggleRightRail("toc")}
              size="icon-sm" variant={activeRightRail === "toc" ? "secondary" : "ghost"}
            >
              <ListTreeIcon />
            </Button>
          }
        />
      ) : null}
      <ConnectedSyncStatusPill onOpenSyncSettings={onOpenSyncSettings} onRetryConnection={onRetryConnection} />
      {recentToolFailures.length > 0 ? (
        <ActiveAgentActivityBadge
          activeAgentTools={[]}
          activeRunCount={0}
          onDismissFailures={onDismissToolFailures}
          recentToolFailures={recentToolFailures}
        />
      ) : null}
      {!hideInspector ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.toggleInspector")}
          render={
            <Button
              aria-label={t("nav.toggleInspector")} aria-pressed={inspectorOpen}
              className="transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985]"
              data-touch-expand="true"
              onClick={onToggleInspector} size="icon-sm" variant={inspectorOpen ? "secondary" : "ghost"}
            >
              <PanelRightIcon />
            </Button>
          }
        />
      ) : null}
    </div>
  );
}

function TopHeaderHistoryButtons({
  canGoBack,
  canGoForward,
  backLabel,
  forwardLabel,
  headerTooltipHandle,
  onGoBack,
  onGoForward,
}: {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly backLabel: string | null;
  readonly forwardLabel: string | null;
  readonly headerTooltipHandle: HeaderTooltipHandle;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const backTooltip = backLabel
    ? t("nav.historyBackTo", { label: backLabel })
    : t("nav.historyBack");
  const forwardTooltip = forwardLabel
    ? t("nav.historyForwardTo", { label: forwardLabel })
    : t("nav.historyForward");

  return (
    <div className="flex shrink-0 items-center gap-0.5" data-slot="topbar-history-controls">
      <TooltipTrigger
        handle={headerTooltipHandle}
        payload={backTooltip}
        render={
          <Button
            aria-label={backTooltip}
            className="shrink-0"
            data-testid="topbar-history-back"
            data-touch-expand="true"
            disabled={!canGoBack}
            onClick={onGoBack}
            size="icon-xs"
            variant="ghost"
          >
            <ArrowLeftIcon />
          </Button>
        }
      />
      <TooltipTrigger
        handle={headerTooltipHandle}
        payload={forwardTooltip}
        render={
          <Button
            aria-label={forwardTooltip}
            className="shrink-0"
            data-testid="topbar-history-forward"
            data-touch-expand="true"
            disabled={!canGoForward}
            onClick={onGoForward}
            size="icon-xs"
            variant="ghost"
          >
            <ArrowRightIcon />
          </Button>
        }
      />
    </div>
  );
}

export function TopHeaderBar({
  pathname, searchStr, isSettingsRoute, sidebarCollapsed, inspectorOpen, activeRightRail,
  hasDocToc = false, hasViewHeader = false, viewHeader, scrolled = false, scrollProgress,
  inspectorDoc, realtimeState, reconnectAttempt, activeAgentTools = [], recentToolFailures = [], hideSidebarTrigger = false,
  hideInspector = false, onOpenMobileNav, onExpandSidebar,
  onOpenCommandPalette, onToggleInspector, onToggleRightRail,
  onBackToWorkspace, onOpenSyncSettings, onRetryConnection, onDismissToolFailures,
}: TopHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const appHistory = useAppHistory(router);
  const historyService = getAppHistoryService(router);
  const headerTooltipHandle = useMemo(() => TooltipCreateHandle<string>(), []);
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);

  useEffect(() => { headerTooltipHandle.close(); }, [headerTooltipHandle, pathname, searchStr]);

  const spacesQuery = useInkadeSpaces();
  const docsQuery = useActiveWorkspaceDocuments();
  const badges = useUnifiedWorkspaceBadges();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const docs = docsQuery.allDocs;
  const routeDocId = useMemo(
    () => matchRouteMeta({ pathname, searchStr, isSettingsRoute }).entities.docId,
    [isSettingsRoute, pathname, searchStr],
  );
  const routeDocQuery = useQuery({
    queryKey: routeDocId ? inkadeQueryKeys.document(asDocumentId(routeDocId)) : ["__route_doc_none__"],
    queryFn: skipToken,
  });
  const activeDocMissing = Boolean(routeDocId) && routeDocQuery.isError;
  const mobileCurrentRoute = useMemo(
    () =>
      resolveMobileRouteMeta({
        pathname,
        searchStr,
        isSettingsRoute,
        spaces,
        docs,
        inspectorDoc,
        docMissing: activeDocMissing,
        t,
      }),
    [activeDocMissing, docs, inspectorDoc, isSettingsRoute, pathname, searchStr, spaces, t],
  );

  useEffect(() => {
    if (!historyService) return;
    if (mobileCurrentRoute.label && mobileCurrentRoute.label !== t("common.loading")) {
      historyService.setCurrentLabel(mobileCurrentRoute.label);
    }
  }, [historyService, mobileCurrentRoute.label, pathname, searchStr, t]);

  const realtimeIndicator = resolveRealtimeIndicator(realtimeState, reconnectAttempt, t);
  const resolvedScrollOpacity = scrollProgress !== undefined ? Math.min(1, Math.max(0, scrollProgress)) : undefined;
  const isDailyRoute = pathname === "/daily" || pathname.startsWith("/daily/");

  return (
    <TooltipProvider closeDelay={0} delay={80}>
      <header
        className={cn(
          "@container/topbar sticky top-0 z-[var(--z-sticky)] flex h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-1.5 border-b border-[var(--inkade-divider)] bg-background/95 px-2 backdrop-blur-sm @[40rem]/topbar:gap-2 @[40rem]/topbar:px-5",
          isSettingsRoute && "md:hidden",
        )}
        data-slot="app-topbar"
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:1px] sm:gap-1.5 sm:[--inkade-touch-expand-inline-pad:3px]">
          <TopHeaderLeadingTriggers
            headerTooltipHandle={headerTooltipHandle} hideSidebarTrigger={hideSidebarTrigger}
            isSettingsRoute={isSettingsRoute} onExpandSidebar={onExpandSidebar}
            onOpenCommandPalette={onOpenCommandPalette} onOpenMobileNav={onOpenMobileNav}
            sidebarCollapsed={sidebarCollapsed}
          />
          {!isSettingsRoute ? (
            <TopHeaderHistoryButtons
              backLabel={appHistory.backLabel}
              canGoBack={appHistory.canGoBack}
              canGoForward={appHistory.canGoForward}
              forwardLabel={appHistory.forwardLabel}
              headerTooltipHandle={headerTooltipHandle}
              onGoBack={() => {
                historyService?.goBack();
              }}
              onGoForward={() => {
                historyService?.goForward();
              }}
            />
          ) : null}
          <nav
            aria-label={t("nav.breadcrumbAria")}
            className={cn(
              "min-w-0 shrink-0 overflow-hidden pl-0.5",
              hasViewHeader ? "max-w-[75%] md:w-0 md:flex-none md:p-0" : "max-w-[60%] md:max-w-[38%]",
              hasViewHeader && isDailyRoute && "hidden",
            )}
          >
            {!hasViewHeader ? (
              <div className="hidden min-w-0 items-center md:flex">
                <TopHeaderBreadcrumb docMissing={activeDocMissing} docs={docs} inspectorDoc={inspectorDoc} isSettingsRoute={isSettingsRoute} pathname={pathname} searchStr={searchStr} spaces={spaces} />
              </div>
            ) : null}
            {!(hasViewHeader && isDailyRoute) ? (
              <button
                className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md border border-border/65 bg-muted/45 px-1.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent sm:gap-1.5 sm:px-2 md:hidden"
                data-slot="mobile-view-switcher-trigger" data-touch-expand="true" onClick={() => setMobileSwitcherOpen(true)} type="button"
              >
                <span className="sr-only">{t("nav.mobileViewSwitcherAria")}</span>
                {mobileCurrentRoute.icon}
                <span className="min-w-0 truncate">{mobileCurrentRoute.label}</span>
                {mobileCurrentRoute.meta ? <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{mobileCurrentRoute.meta}</span> : null}
                <ChevronsUpDownIcon className="size-3 shrink-0 opacity-60" />
              </button>
            ) : null}
          </nav>
          {!isSettingsRoute ? (
            <div className="hidden min-w-0 flex-1 items-center justify-between gap-2 md:flex" data-slot="topbar-page-slot">{viewHeader}</div>
          ) : (
            <div className="flex-1" />
          )}
        </div>
        <TopHeaderTrailingActions
          activeRightRail={activeRightRail}
          hasDocToc={hasDocToc}
          headerTooltipHandle={headerTooltipHandle}
          hideInspector={hideInspector}
          inspectorOpen={inspectorOpen}
          isSettingsRoute={isSettingsRoute}
          onBackToWorkspace={onBackToWorkspace}
          onDismissToolFailures={onDismissToolFailures}
          onOpenSyncSettings={onOpenSyncSettings}
          onRetryConnection={onRetryConnection}
          onToggleInspector={onToggleInspector}
          onToggleRightRail={onToggleRightRail}
          recentToolFailures={recentToolFailures}
        />
        <Tooltip handle={headerTooltipHandle}>
          {({ payload }) => <TooltipContent side="bottom"><span>{typeof payload === "string" ? payload : ""}</span></TooltipContent>}
        </Tooltip>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-full h-2.5 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]"
          data-slot="top-header-optical-fade"
          style={{
            opacity: resolvedScrollOpacity ?? (scrolled ? 1 : 0),
            background: "linear-gradient(to bottom, color-mix(in srgb, var(--foreground) 4%, transparent), transparent)",
          }}
        />
      </header>
      <MobileViewSwitcherDrawer
        activeAgentTools={activeAgentTools} exceptionsCount={badges.inboxExceptionsCount}
        isSettingsRoute={isSettingsRoute} onOpenChange={setMobileSwitcherOpen} open={mobileSwitcherOpen}
        pathname={pathname} realtimeState={realtimeState} realtimeStatusText={realtimeIndicator.statusText}
        recentBatchesCount={badges.totalUnreadDigestCount}
      />
    </TooltipProvider>
  );
}
