import { type DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  type ActiveAgentToolCall,
  useInkadeDocuments,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import {
  Button,
  cn,
  Tooltip,
  TooltipCreateHandle,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
  ListTreeIcon,
} from "@inkade/ui";
import type { WorkspaceRightRailKind } from "@inkade/views";
import { useUnifiedWorkspaceBadges } from "@inkade/views/lib/use-unified-badges";
import { useNavigate } from "@tanstack/react-router";
import { AddIcon } from "@solar-icons/react/linear/add";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { ChevronsUpDownIcon } from "@solar-icons/react/linear/chevrons-up-down";
import { HamburgerMenuIcon } from "@solar-icons/react/linear/hamburger-menu";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { PanelLeftOpenIcon } from "@solar-icons/react/linear/panel-left-open";
import { PanelRightIcon } from "@solar-icons/react/linear/panel-right";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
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
  readonly scrolled?: boolean | undefined;
  readonly scrollProgress?: number | undefined;
  readonly inspectorDoc: DocumentRecord | null;
  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly activeAgentTools?: readonly ActiveAgentToolCall[] | undefined;
  readonly hideSidebarTrigger?: boolean | undefined;
  readonly hideQuickCapture?: boolean | undefined;
  readonly hideInspector?: boolean | undefined;
  readonly onHeaderSlotRef?: ((el: HTMLElement | null) => void) | undefined;
  readonly onOpenMobileNav: () => void;
  readonly onExpandSidebar: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onToggleInspector: () => void;
  readonly onToggleRightRail?: ((kind: WorkspaceRightRailKind) => void) | undefined;
  readonly onBackToWorkspace: () => void;
}

export function TopHeaderBar({
  pathname,
  searchStr,
  isSettingsRoute,
  sidebarCollapsed,
  inspectorOpen,
  activeRightRail,
  hasDocToc = false,
  scrolled = false,
  scrollProgress,
  inspectorDoc,
  realtimeState,
  reconnectAttempt,
  activeAgentTools = [],
  hideSidebarTrigger = false,
  hideQuickCapture = false,
  hideInspector = false,
  onHeaderSlotRef,
  onOpenMobileNav,
  onExpandSidebar,
  onOpenCommandPalette,
  onOpenQuickCapture,
  onToggleInspector,
  onToggleRightRail,
  onBackToWorkspace,
}: TopHeaderBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const headerRef = useRef<HTMLElement | null>(null);
  const headerTooltipHandle = useMemo(() => TooltipCreateHandle<string>(), []);
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const effectiveHideQuickCapture =
    hideQuickCapture ||
    pathname === "/inbox" ||
    pathname.startsWith("/inbox/") ||
    pathname.startsWith("/docs/");

  useEffect(() => {
    headerTooltipHandle.close();
  }, [headerTooltipHandle, pathname, searchStr]);

  useEffect(() => {
    const onOpenReview = (): void => {
      void navigate({ to: "/inbox", search: { tab: "digest" } });
    };
    window.addEventListener("inkade:open-review-center", onOpenReview);
    return () => window.removeEventListener("inkade:open-review-center", onOpenReview);
  }, [navigate]);

  useEffect(() => {
    const headerEl = headerRef.current;
    if (!headerEl) return;
    if (scrollProgress !== undefined) {
      const clamped = Math.min(1, Math.max(0, scrollProgress));
      headerEl.style.setProperty("--header-scroll-opacity", String(clamped));
      return;
    }

    const scrollContainer = headerEl.nextElementSibling;
    if (!(scrollContainer instanceof HTMLElement)) {
      headerEl.style.setProperty("--header-scroll-opacity", scrolled ? "1" : "0");
      return;
    }

    let rafId: number | null = null;
    const syncScroll = (): void => {
      rafId = null;
      const ratio = Math.min(1, Math.max(0, scrollContainer.scrollTop / 24));
      headerEl.style.setProperty("--header-scroll-opacity", String(ratio));
    };

    const scheduleSync = (): void => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(syncScroll);
    };

    syncScroll();
    scrollContainer.addEventListener("scroll", scheduleSync, { passive: true });
    return () => {
      scrollContainer.removeEventListener("scroll", scheduleSync);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [pathname, scrollProgress, scrolled]);

  const spacesQuery = useInkadeSpaces();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const badges = useUnifiedWorkspaceBadges();
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const docs = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const exceptionsCount = badges.inboxExceptionsCount;

  const mobileCurrentRoute = useMemo(
    () =>
      resolveMobileRouteMeta({
        pathname,
        searchStr,
        isSettingsRoute,
        spaces,
        docs,
        inspectorDoc,
        t,
      }),
    [docs, inspectorDoc, isSettingsRoute, pathname, searchStr, spaces, t],
  );

  const realtimeStatusText =
    realtimeState === "connected"
      ? t("nav.realtimeConnected")
      : realtimeState === "reconnecting"
        ? t("nav.realtimeReconnecting", { attempt: reconnectAttempt })
        : t("nav.realtimeConnecting");

  const resolvedScrollOpacity =
    scrollProgress !== undefined
      ? Math.min(1, Math.max(0, scrollProgress))
      : undefined;
  const activeRunCount = activeAgentTools.length + badges.runningThreadsCount;
  const isPageSlotRoute =
    !isSettingsRoute &&
    (pathname === "/daily" ||
      pathname.startsWith("/daily/") ||
      pathname === "/tasks" ||
      pathname === "/inbox" ||
      pathname === "/library" ||
      pathname.startsWith("/spaces/") ||
      pathname.startsWith("/docs/") ||
      pathname === "/threads");

  return (
    <TooltipProvider closeDelay={0} delay={80}>
      <header
        className={cn(
          "sticky top-0 z-20 flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-2 backdrop-blur-sm sm:px-3 lg:px-5",
          isSettingsRoute && "md:hidden",
        )}
        data-slot="app-topbar"
        ref={headerRef}
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 sm:gap-1.5">
          {!hideSidebarTrigger ? (
            <TooltipTrigger
              handle={headerTooltipHandle}
              payload={t("nav.openMenu")}
              render={
                <Button
                  aria-label={t("nav.openMenu")}
                  className="shrink-0 lg:hidden"
                  onClick={onOpenMobileNav}
                  size="icon-sm"
                  variant="ghost"
                >
                  <HamburgerMenuIcon />
                </Button>
              }
            />
          ) : null}
          {!isSettingsRoute && !hideSidebarTrigger && sidebarCollapsed ? (
            <TooltipTrigger
              handle={headerTooltipHandle}
              payload={t("nav.expandSidebar")}
              render={
                <Button
                  aria-label={t("nav.expandSidebar")}
                  className="hidden shrink-0 lg:inline-flex"
                  onClick={onExpandSidebar}
                  size="icon-sm"
                  variant="ghost"
                >
                  <PanelLeftOpenIcon />
                </Button>
              }
            />
          ) : null}
          {!isSettingsRoute ? (
            <TooltipTrigger
              handle={headerTooltipHandle}
              payload={t("nav.searchOrCommand")}
              render={
                <Button
                  aria-label={t("nav.searchOrCommand")}
                  className="shrink-0 md:hidden"
                  onClick={onOpenCommandPalette}
                  size="icon-sm"
                  variant="ghost"
                >
                  <MagnifierIcon />
                </Button>
              }
            />
          ) : null}
          <nav
            aria-label={t("nav.breadcrumbAria")}
            className={cn(
              "min-w-0 shrink-0 overflow-hidden pl-0.5",
              isPageSlotRoute ? "max-w-[75%] md:w-0 md:flex-none md:p-0" : "max-w-[60%] md:max-w-[38%]",
            )}
          >
            {!isPageSlotRoute ? (
              <div className="hidden min-w-0 items-center md:flex">
                <TopHeaderBreadcrumb
                  docs={docs}
                  inspectorDoc={inspectorDoc}
                  isSettingsRoute={isSettingsRoute}
                  pathname={pathname}
                  searchStr={searchStr}
                  spaces={spaces}
                />
              </div>
            ) : null}
            <button
              aria-label={t("nav.mobileViewSwitcherAria")}
              className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md border border-border/65 bg-muted/45 px-1.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent sm:gap-1.5 sm:px-2 md:hidden"
              data-slot="mobile-view-switcher-trigger"
              onClick={() => setMobileSwitcherOpen(true)}
              type="button"
            >
              {mobileCurrentRoute.icon}
              <span className="min-w-0 truncate">{mobileCurrentRoute.label}</span>
              {mobileCurrentRoute.meta ? (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {mobileCurrentRoute.meta}
                </span>
              ) : null}
              {activeAgentTools.length > 0 && (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                />
              )}
              <ChevronsUpDownIcon className="size-3 shrink-0 opacity-60" />
            </button>
          </nav>

          {!isSettingsRoute ? (
            <div
              className="hidden min-w-0 flex-1 items-center justify-between gap-2 md:flex"
              data-slot="topbar-page-slot"
              ref={onHeaderSlotRef}
            />
          ) : (
            <div className="flex-1" />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isSettingsRoute ? (
            <>
              {activeRunCount > 0 ? (
                <span
                  aria-label={
                    activeAgentTools.length > 0
                      ? t("nav.agentToolAria", { count: activeAgentTools.length })
                      : t("nav.activeAgentRunning", { count: activeRunCount })
                  }
                  className="hidden items-center gap-1.5 px-1.5 text-[11px] font-medium text-muted-foreground sm:inline-flex"
                  data-slot="topbar-agent-activity"
                  role="status"
                  title={
                    activeAgentTools[0]
                      ? activeAgentTools[0].tokenName
                        ? t("nav.agentToolActiveWithToken", {
                            token: activeAgentTools[0].tokenName,
                            tool: activeAgentTools[0].toolName,
                          })
                        : t("nav.agentToolActive", { tool: activeAgentTools[0].toolName })
                      : t("nav.activeAgentRunning", { count: activeRunCount })
                  }
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-emerald-500 animate-pulse"
                    data-motion-essential="pulse"
                  />
                  <span className="tabular-nums">{activeRunCount}</span>
                </span>
              ) : null}
              <Button
                className="max-w-[8.5rem] shrink-0 transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985] sm:max-w-none"
                onClick={onBackToWorkspace}
                size="sm"
                variant="outline"
              >
                <ArrowLeftIcon className="shrink-0" />
                <span className="truncate">{t("common.backToWorkspace")}</span>
              </Button>
            </>
          ) : (
            <>
              {!hideInspector && hasDocToc && onToggleRightRail ? (
                <TooltipTrigger
                  handle={headerTooltipHandle}
                  payload={t("nav.sidebarModeDoc")}
                  render={
                    <Button
                      aria-label={t("nav.sidebarModeDoc")}
                      aria-pressed={activeRightRail === "toc"}
                      className="hidden lg:inline-flex"
                      onClick={() => onToggleRightRail("toc")}
                      size="icon-sm"
                      variant={activeRightRail === "toc" ? "secondary" : "ghost"}
                    >
                      <ListTreeIcon />
                    </Button>
                  }
                />
              ) : null}
              {!hideInspector &&
                hasDocToc &&
                onToggleRightRail &&
                (activeRunCount > 0 || !effectiveHideQuickCapture) && (
                  <span
                    aria-hidden="true"
                    className="mx-1 hidden h-4 w-px shrink-0 bg-border md:inline-block"
                  />
                )}
              {!(
                !hideInspector &&
                hasDocToc &&
                onToggleRightRail
              ) &&
                (activeRunCount > 0 || !effectiveHideQuickCapture) && (
                  <span
                    aria-hidden="true"
                    className="mx-1 hidden h-4 w-px shrink-0 bg-border md:inline-block"
                  />
                )}
              {activeRunCount > 0 ? (
                <span
                  aria-label={
                    activeAgentTools.length > 0
                      ? t("nav.agentToolAria", { count: activeAgentTools.length })
                      : t("nav.activeAgentRunning", { count: activeRunCount })
                  }
                  className="hidden items-center gap-1.5 px-1.5 text-[11px] font-medium text-muted-foreground sm:inline-flex"
                  data-slot="topbar-agent-activity"
                  role="status"
                  title={
                    activeAgentTools[0]
                      ? activeAgentTools[0].tokenName
                        ? t("nav.agentToolActiveWithToken", {
                            token: activeAgentTools[0].tokenName,
                            tool: activeAgentTools[0].toolName,
                          })
                        : t("nav.agentToolActive", { tool: activeAgentTools[0].toolName })
                      : t("nav.activeAgentRunning", { count: activeRunCount })
                  }
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-emerald-500 animate-pulse"
                    data-motion-essential="pulse"
                  />
                  <span className="tabular-nums">{activeRunCount}</span>
                </span>
              ) : null}
              {!effectiveHideQuickCapture ? (
                <TooltipTrigger
                  handle={headerTooltipHandle}
                  payload={t("nav.quickCaptureAria")}
                  render={
                    <Button
                      className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                      onClick={onOpenQuickCapture}
                      size="sm"
                      variant="ghost"
                    >
                      <AddIcon />
                      <span>{t("nav.quickCapture")}</span>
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
                      aria-label={t("nav.toggleInspector")}
                      aria-pressed={inspectorOpen}
                      className="transition-[transform,color,background-color,border-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] active:scale-[0.985]"
                      onClick={onToggleInspector}
                      size="icon-sm"
                      variant={inspectorOpen ? "secondary" : "ghost"}
                    >
                      <PanelRightIcon />
                    </Button>
                  }
                />
              ) : null}
            </>
          )}
        </div>

        <Tooltip handle={headerTooltipHandle}>
          {({ payload }) => (
            <TooltipPopup side="bottom">
              <span>{payload ?? ""}</span>
            </TooltipPopup>
          )}
        </Tooltip>

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-full h-2.5 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]"
          data-slot="top-header-optical-fade"
          style={{
            opacity: resolvedScrollOpacity ?? (scrolled ? 1 : "var(--header-scroll-opacity, 0)"),
            background:
              "linear-gradient(to bottom, color-mix(in srgb, var(--foreground) 4%, transparent), transparent)",
          }}
        />
      </header>

      <MobileViewSwitcherSheet
        activeAgentTools={activeAgentTools}
        exceptionsCount={exceptionsCount}
        hideQuickCapture={hideQuickCapture}
        isSettingsRoute={isSettingsRoute}
        onOpenChange={setMobileSwitcherOpen}
        onOpenQuickCapture={onOpenQuickCapture}
        open={mobileSwitcherOpen}
        pathname={pathname}
        realtimeState={realtimeState}
        realtimeStatusText={realtimeStatusText}
        recentBatchesCount={badges.totalUnreadDigestCount}
      />
    </TooltipProvider>
  );
}
