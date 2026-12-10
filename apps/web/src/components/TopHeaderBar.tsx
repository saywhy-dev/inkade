import { type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { type ActiveAgentToolCall, useInkadeSpaces } from "@inkade/sdk/react";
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
  ChevronsUpDownIcon,
  MenuIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PlusIcon,
  SearchIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useUnifiedWorkspaceBadges } from "../features/inbox/use-unified-badges.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import type { WorkspaceRightRailKind } from "../features/shell/route-meta.ts";
import { ConnectedSyncStatusPill } from "../features/sync/index.ts";
import { resolveRealtimeIndicator } from "./shell/realtime-indicator.ts";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { ActiveAgentActivityBadge } from "./top-header/ActiveAgentActivityBadge.tsx";
import { MobileNavChrome, type MobileNavChromeProps } from "./top-header/MobileNavChrome.tsx";
import { MobileViewSwitcherSheet } from "./top-header/MobileViewSwitcherSheet.tsx";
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
  effectiveHideQuickCapture,
  activeAgentTools,
  activeRunCount,
  headerTooltipHandle,
  onToggleRightRail,
  onOpenSyncSettings,
  onOpenQuickCapture,
  onToggleInspector,
  onBackToWorkspace,
}: {
  readonly isSettingsRoute: boolean;
  readonly hideInspector: boolean;
  readonly hasDocToc: boolean;
  readonly activeRightRail?: WorkspaceRightRailKind | null | undefined;
  readonly inspectorOpen: boolean;
  readonly effectiveHideQuickCapture: boolean;
  readonly activeAgentTools: readonly ActiveAgentToolCall[];
  readonly activeRunCount: number;
  readonly headerTooltipHandle: HeaderTooltipHandle;
  readonly onToggleRightRail?: ((kind: WorkspaceRightRailKind) => void) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onOpenQuickCapture: () => void;
  readonly onToggleInspector: () => void;
  readonly onBackToWorkspace: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isSettingsRoute) {
    return (
      <div className="flex shrink-0 items-center gap-1 [--inkade-touch-expand-block-pad:8px] [--inkade-touch-expand-inline-pad:2px]">
        <ConnectedSyncStatusPill onOpenSyncSettings={onOpenSyncSettings} />
        <ActiveAgentActivityBadge activeAgentTools={activeAgentTools} activeRunCount={activeRunCount} />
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
      {(activeRunCount > 0 || !effectiveHideQuickCapture) && (
        <span aria-hidden="true" className="mx-1 hidden h-4 w-px shrink-0 bg-border @[36rem]/topbar:inline-block" />
      )}
      <ConnectedSyncStatusPill onOpenSyncSettings={onOpenSyncSettings} />
      <ActiveAgentActivityBadge activeAgentTools={activeAgentTools} activeRunCount={activeRunCount} />
      {!effectiveHideQuickCapture ? (
        <TooltipTrigger
          handle={headerTooltipHandle}
          payload={t("nav.quickCaptureAria")}
          render={
            <Button
              aria-label={t("nav.quickCapture")}
              className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
              data-touch-expand="true"
              onClick={onOpenQuickCapture} size="sm" variant="ghost"
            >
              <PlusIcon />
              <span className="hidden @[36rem]/topbar:inline">{t("nav.quickCapture")}</span>
            </Button>
          }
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

export function TopHeaderBar({
  pathname, searchStr, isSettingsRoute, sidebarCollapsed, inspectorOpen, activeRightRail,
  hasDocToc = false, hasViewHeader = false, viewHeader, scrolled = false, scrollProgress,
  inspectorDoc, realtimeState, reconnectAttempt, activeAgentTools = [], hideSidebarTrigger = false,
  hideQuickCapture = false, hideInspector = false, onOpenMobileNav, onExpandSidebar,
  onOpenCommandPalette, onOpenQuickCapture, onToggleInspector, onToggleRightRail,
  onBackToWorkspace, onOpenSyncSettings,
}: TopHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isReadOnly = useReadOnlyMode();
  const headerTooltipHandle = useMemo(() => TooltipCreateHandle<string>(), []);
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const effectiveHideQuickCapture =
    hideQuickCapture || isReadOnly || pathname === "/inbox" || pathname.startsWith("/inbox/") || pathname.startsWith("/docs/");

  useEffect(() => { headerTooltipHandle.close(); }, [headerTooltipHandle, pathname, searchStr]);

  const spacesQuery = useInkadeSpaces();
  const docsQuery = useActiveWorkspaceDocuments();
  const badges = useUnifiedWorkspaceBadges();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const docs = docsQuery.allDocs;
  const mobileCurrentRoute = useMemo(
    () => resolveMobileRouteMeta({ pathname, searchStr, isSettingsRoute, spaces, docs, inspectorDoc, t }),
    [docs, inspectorDoc, isSettingsRoute, pathname, searchStr, spaces, t],
  );
  const realtimeIndicator = resolveRealtimeIndicator(realtimeState, reconnectAttempt, t);
  const resolvedScrollOpacity = scrollProgress !== undefined ? Math.min(1, Math.max(0, scrollProgress)) : undefined;
  const activeRunCount = activeAgentTools.length + badges.runningThreadsCount;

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
          <nav
            aria-label={t("nav.breadcrumbAria")}
            className={cn("min-w-0 shrink-0 overflow-hidden pl-0.5", hasViewHeader ? "max-w-[75%] md:w-0 md:flex-none md:p-0" : "max-w-[60%] md:max-w-[38%]")}
          >
            {!hasViewHeader ? (
              <div className="hidden min-w-0 items-center md:flex">
                <TopHeaderBreadcrumb docs={docs} inspectorDoc={inspectorDoc} isSettingsRoute={isSettingsRoute} pathname={pathname} searchStr={searchStr} spaces={spaces} />
              </div>
            ) : null}
            <button
              className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md border border-border/65 bg-muted/45 px-1.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent sm:gap-1.5 sm:px-2 md:hidden"
              data-slot="mobile-view-switcher-trigger" data-touch-expand="true" onClick={() => setMobileSwitcherOpen(true)} type="button"
            >
              <span className="sr-only">{t("nav.mobileViewSwitcherAria")}</span>
              {mobileCurrentRoute.icon}
              <span className="min-w-0 truncate">{mobileCurrentRoute.label}</span>
              {mobileCurrentRoute.meta ? <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{mobileCurrentRoute.meta}</span> : null}
              {activeAgentTools.length > 0 && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />}
              <ChevronsUpDownIcon className="size-3 shrink-0 opacity-60" />
            </button>
          </nav>
          {!isSettingsRoute ? (
            <div className="hidden min-w-0 flex-1 items-center justify-between gap-2 md:flex" data-slot="topbar-page-slot">{viewHeader}</div>
          ) : (
            <div className="flex-1" />
          )}
        </div>
        <TopHeaderTrailingActions
          activeAgentTools={activeAgentTools} activeRightRail={activeRightRail} activeRunCount={activeRunCount}
          effectiveHideQuickCapture={effectiveHideQuickCapture} hasDocToc={hasDocToc}
          headerTooltipHandle={headerTooltipHandle} hideInspector={hideInspector} inspectorOpen={inspectorOpen}
          isSettingsRoute={isSettingsRoute} onBackToWorkspace={onBackToWorkspace}
          onOpenQuickCapture={onOpenQuickCapture} onOpenSyncSettings={onOpenSyncSettings}
          onToggleInspector={onToggleInspector} onToggleRightRail={onToggleRightRail}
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
      <MobileViewSwitcherSheet
        activeAgentTools={activeAgentTools} exceptionsCount={badges.inboxExceptionsCount}
        isSettingsRoute={isSettingsRoute} onOpenChange={setMobileSwitcherOpen} open={mobileSwitcherOpen}
        pathname={pathname} realtimeState={realtimeState} realtimeStatusText={realtimeIndicator.statusText}
        recentBatchesCount={badges.totalUnreadDigestCount}
      />
    </TooltipProvider>
  );
}
