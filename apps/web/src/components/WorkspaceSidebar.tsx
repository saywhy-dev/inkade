import {
  isDocumentSavedView,
  normalizePrimaryNavOrder,
  type PrimaryNavItemId,
  type SavedView,
  type SidebarSectionId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useDeleteSavedViewMutation,
  useInkadeBootstrap,
  useInkadeDocuments,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import {
  Button,
  cn,
  GlideHighlight,
  GridDisclosure,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
} from "@inkade/ui";
import { useExportWorkspaceZip } from "../features/shell/export-workspace.ts";
import type { NewDocumentNavigationOptions } from "../features/shell/navigation.ts";
import { useShellStyle, useUserPreferences } from "../features/shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { buildNestedTagTree } from "../features/shell/super-command-parser.ts";
import { useUnifiedWorkspaceBadges } from "../features/inbox/use-unified-badges.ts";
import { SpaceTreeView } from "../features/shell/SpaceTreeView.tsx";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarIcon as CalendarNavIcon } from "@solar-icons/react/bold-duotone/calendar";
import { ChatSquareCodeIcon as ChatSquareCodeNavIcon } from "@solar-icons/react/bold-duotone/chat-square-code";
import { ChecklistMinimalisticIcon as ChecklistNavIcon } from "@solar-icons/react/bold-duotone/checklist-minimalistic";
import { InboxIcon as InboxNavIcon } from "@solar-icons/react/bold-duotone/inbox";
import { LibraryIcon as LibraryNavIcon } from "@solar-icons/react/bold-duotone/library";
import { AddIcon } from "@solar-icons/react/linear/add";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { KeyboardIcon } from "@solar-icons/react/linear/keyboard";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { MoonIcon } from "@solar-icons/react/linear/moon";
import { PinIcon } from "@solar-icons/react/linear/pin";
import { SettingsIcon } from "@solar-icons/react/linear/settings";
import { SmartphoneIcon } from "@solar-icons/react/linear/smartphone";
import { SunIcon } from "@solar-icons/react/linear/sun";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { signOutSession } from "../lib/api.ts";
import { isNativeMobileShell, postToNativeShell } from "../lib/mobile-shell.ts";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";
import { SidebarCustomizePopover } from "./workspace-sidebar/SidebarCustomizePopover.tsx";
import {
  SidebarHoverPeek,
  SidebarNavLink,
  useWorkspacePermissionLabels,
} from "./workspace-sidebar/SidebarNavLink.tsx";
import { SidebarViewsAndTagsSection } from "./workspace-sidebar/SidebarTagTree.tsx";
import { SidebarWorkspaceMenu } from "./workspace-sidebar/SidebarWorkspaceMenu.tsx";

export { SidebarHoverPeek };

export interface WorkspaceSidebarProps {
  readonly isPeek?: boolean | undefined;
  readonly isDrawer?: boolean | undefined;
  readonly fixedWidth?: number | undefined;
  readonly pathname: string;
  readonly searchStr: string;
  readonly isSettingsRoute: boolean;
  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly effectiveTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly onOpenNewDoc: (options?: NewDocumentNavigationOptions) => void;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onOpenSavedViewDialog: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenOnboarding?: (() => void) | undefined;
  readonly onOpenSettingsModal: () => void;
  readonly onSetSidebarCollapsed: (collapsed: boolean) => void;
  readonly onCloseDrawers: () => void;
}

export function WorkspaceSidebar({
  isPeek = false,
  isDrawer = false,
  fixedWidth,
  pathname,
  searchStr,
  isSettingsRoute,
  realtimeState,
  reconnectAttempt,
  effectiveTheme,
  onToggleTheme,
  onOpenNewDoc,
  onOpenSpaceDialog,
  onOpenSavedViewDialog,
  onOpenCommandPalette,
  onOpenShortcuts,
  onOpenOnboarding,
  onOpenSettingsModal,
  onSetSidebarCollapsed,
  onCloseDrawers,
}: WorkspaceSidebarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { shellStyle } = useShellStyle();
  const { preferences, updatePreferences } = useUserPreferences();
  const sidebarPrefs = preferences.sidebar;
  const permissionLabels = useWorkspacePermissionLabels();

  const [expandedTagPaths, setExpandedTagPaths] = useState<Set<string>>(() => new Set());
  const collapsedSections = useMemo(
    () => new Set<SidebarSectionId>(sidebarPrefs.collapsedSections),
    [sidebarPrefs.collapsedSections],
  );
  const toggleSectionCollapsed = useCallback(
    (section: SidebarSectionId) => {
      const next = new Set<SidebarSectionId>(sidebarPrefs.collapsedSections);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      updatePreferences({ sidebar: { collapsedSections: [...next] } });
    },
    [sidebarPrefs.collapsedSections, updatePreferences],
  );
  const pinnedExpanded = !collapsedSections.has("pinned");
  const spacesExpanded = !collapsedSections.has("spaces");
  const viewsExpanded = !collapsedSections.has("views");
  const tagsExpanded = !collapsedSections.has("tags");

  const bootstrapQuery = useInkadeBootstrap();
  const whoamiQuery = useInkadeWhoami();
  const summaryQuery = useInkadeWorkspaceSummary();
  const spacesQuery = useInkadeSpaces();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const savedViewsQuery = useInkadeSavedViews();
  const badges = useUnifiedWorkspaceBadges();

  const deleteSavedViewMutation = useDeleteSavedViewMutation({
    onSuccess: () => {
      showSuccessToast(t("nav.savedViewDeleted"));
    },
    onError: (err) => showErrorToast(t("nav.savedViewDeleteFailed"), err),
  });

  const { exportZip: handleExportZip } = useExportWorkspaceZip();

  const handleSignOut = useCallback(async () => {
    await signOutSession(queryClient);
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.bootstrap() });
  }, [queryClient]);

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const docs = useMemo(() => docsQuery.data ?? [], [docsQuery.data]);
  const savedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isDocumentSavedView),
    [savedViewsQuery.data],
  );
  const whoami = whoamiQuery.data;
  const workspaceName = bootstrapQuery.data?.workspace?.name ?? t("common.appName");
  const workspaceInitial = workspaceName.trim().charAt(0).toUpperCase() || "I";

  const spaceDocCountMap = useMemo(() => {
    const map = new Map<string, number>();
    if (summaryQuery.data?.spaces) {
      for (const entry of summaryQuery.data.spaces) map.set(entry.spaceId, entry.activeCount);
      return map;
    }
    for (const d of docs) {
      if (d.trashedAt !== null) continue;
      map.set(d.spaceId, (map.get(d.spaceId) ?? 0) + 1);
    }
    return map;
  }, [summaryQuery.data, docs]);

  const pinnedDocs = useMemo(
    () => docs.filter((d) => d.pinned && d.trashedAt === null),
    [docs],
  );
  const unifiedInboxCount = badges.inboxExceptionsCount;
  const runningThreadsCount = badges.runningThreadsCount;
  const needsThreadsDot =
    badges.waitingThreadsCount > 0 ||
    badges.failedThreadsCount > 0 ||
    badges.runningThreadsCount > 0;
  const nestedTagTree = useMemo(() => {
    if (summaryQuery.data?.tags && summaryQuery.data.tags.length > 0) {
      return buildNestedTagTree(summaryQuery.data.tags);
    }
    const counts = new Map<string, number>();
    for (const d of docs) {
      if (d.trashedAt !== null) continue;
      for (const tag of d.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return buildNestedTagTree([...counts.entries()].map(([tag, count]) => ({ tag, count })));
  }, [summaryQuery.data, docs]);

  const activeLibraryTag =
    pathname === "/library" ? new URLSearchParams(searchStr).get("tag") : null;
  const activeSavedViewId =
    pathname === "/library" ? new URLSearchParams(searchStr).get("viewId") : null;

  const toggleTagExpand = (tagPath: string): void => {
    setExpandedTagPaths((prev) => {
      const next = new Set(prev);
      if (next.has(tagPath)) next.delete(tagPath);
      else next.add(tagPath);
      return next;
    });
  };

  const handleOpenSavedView = (view: SavedView): void => {
    onCloseDrawers();
    void navigate({
      to: "/library",
      search: {
        viewId: view.id,
        ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
        ...(view.filter.kind ? { kind: view.filter.kind } : {}),
        ...(view.filter.tag ? { tag: view.filter.tag } : {}),
        ...(view.filter.pinnedOnly ? { pinnedOnly: true } : {}),
        ...(view.filter.unreadOnly ? { unreadOnly: true } : {}),
      },
    });
  };

  const realtimeStatusText =
    realtimeState === "connected"
      ? t("nav.realtimeConnected")
      : realtimeState === "reconnecting"
        ? t("nav.realtimeReconnecting", { attempt: reconnectAttempt })
        : realtimeState === "fatal"
          ? t("nav.realtimeFatal")
          : t("nav.realtimeConnecting");

  return (
    <div
      className={cn(
        "flex h-full flex-col text-sidebar-foreground",
        fixedWidth !== undefined && "shrink-0",
        isPeek
          ? "bg-sidebar/95"
          : shellStyle === "inset"
            ? "bg-sidebar lg:bg-transparent"
            : "bg-sidebar",
      )}
      style={
        fixedWidth !== undefined
          ? { width: `${fixedWidth}px`, minWidth: `${fixedWidth}px` }
          : undefined
      }
    >
      <SidebarWorkspaceMenu
        effectiveTheme={effectiveTheme}
        isDrawer={isDrawer}
        isPeek={isPeek}
        onCloseDrawers={onCloseDrawers}
        onExportZip={handleExportZip}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenNewDoc={onOpenNewDoc}
        onOpenSettingsModal={onOpenSettingsModal}
        onOpenShortcuts={onOpenShortcuts}
        onOpenOnboarding={onOpenOnboarding}
        onSetSidebarCollapsed={onSetSidebarCollapsed}
        onSignOut={handleSignOut}
        onToggleTheme={onToggleTheme}
        permissionLabels={permissionLabels}
        whoami={whoami}
        workspaceInitial={workspaceInitial}
        workspaceName={workspaceName}
      />

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-4 px-2.5 py-2.5">
          <nav aria-label={t("nav.primaryWorkspaces")}>
            {(() => {
              const orderedNavIds = normalizePrimaryNavOrder(sidebarPrefs.primaryNavOrder);
              const hiddenNavSet = new Set<PrimaryNavItemId>(sidebarPrefs.hiddenPrimaryNav);
              const badgeStyle = sidebarPrefs.badgeStyle;
              const inboxBadgeCount =
                badgeStyle === "count" && unifiedInboxCount > 0 ? String(unifiedInboxCount) : undefined;
              const inboxBadgeDot = badgeStyle === "dot" && unifiedInboxCount > 0;
              const showThreadsIndicator = badgeStyle !== "hidden" && needsThreadsDot;

              const navDefs: Readonly<
                Record<
                  PrimaryNavItemId,
                  {
                    readonly to: "/inbox" | "/daily" | "/tasks" | "/library" | "/threads";
                    readonly label: string;
                    readonly shortcut: string;
                    readonly active: boolean;
                    readonly badge?: string | undefined;
                    readonly badgeDot?: boolean | undefined;
                    readonly icon: React.ReactNode;
                  }
                >
              > = {
                inbox: {
                  to: "/inbox",
                  label: t("nav.inbox"),
                  shortcut: "G I",
                  active: pathname === "/inbox",
                  badge: inboxBadgeCount,
                  badgeDot: inboxBadgeDot,
                  icon: (
                    <InboxNavIcon
                      className={cn(
                        "inkade-nav-icon size-4 shrink-0 transition-colors duration-[var(--duration-micro)]",
                        pathname === "/inbox"
                          ? "text-foreground"
                          : "text-muted-foreground group-hover/nav:text-foreground",
                      )}
                    />
                  ),
                },
                daily: {
                  to: "/daily",
                  label: t("nav.dailyToday"),
                  shortcut: "G D",
                  active: pathname === "/daily" || pathname.startsWith("/daily/"),
                  icon: (
                    <CalendarNavIcon
                      className={cn(
                        "inkade-nav-icon size-4 shrink-0 transition-colors duration-[var(--duration-micro)]",
                        pathname === "/daily" || pathname.startsWith("/daily/")
                          ? "text-foreground"
                          : "text-muted-foreground group-hover/nav:text-foreground",
                      )}
                    />
                  ),
                },
                tasks: {
                  to: "/tasks",
                  label: t("nav.tasks"),
                  shortcut: "G K",
                  active: pathname === "/tasks",
                  icon: (
                    <ChecklistNavIcon
                      className={cn(
                        "inkade-nav-icon size-4 shrink-0 transition-colors duration-[var(--duration-micro)]",
                        pathname === "/tasks"
                          ? "text-foreground"
                          : "text-muted-foreground group-hover/nav:text-foreground",
                      )}
                    />
                  ),
                },
                library: {
                  to: "/library",
                  label: t("nav.library"),
                  shortcut: "G L",
                  active: pathname === "/library",
                  icon: (
                    <LibraryNavIcon
                      className={cn(
                        "inkade-nav-icon size-4 shrink-0 transition-colors duration-[var(--duration-micro)]",
                        pathname === "/library"
                          ? "text-foreground"
                          : "text-muted-foreground group-hover/nav:text-foreground",
                      )}
                    />
                  ),
                },
                threads: {
                  to: "/threads",
                  label: t("nav.threads"),
                  shortcut: "G T",
                  active: pathname === "/threads",
                  icon: (
                    <span className="relative inline-flex shrink-0 items-center">
                      <ChatSquareCodeNavIcon
                        className={cn(
                          "inkade-nav-icon size-4 transition-colors duration-[var(--duration-micro)]",
                          pathname === "/threads"
                            ? "text-foreground"
                            : "text-muted-foreground group-hover/nav:text-foreground",
                        )}
                      />
                      {showThreadsIndicator ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
                            badges.waitingThreadsCount > 0 || badges.failedThreadsCount > 0
                              ? "bg-warning"
                              : "bg-blue-500 animate-pulse",
                          )}
                          data-motion-essential={runningThreadsCount > 0 ? "pulse" : undefined}
                        />
                      ) : null}
                    </span>
                  ),
                },
              };

              const visibleNavIds = orderedNavIds.filter((id) => !hiddenNavSet.has(id));
              const hiddenNavIds = orderedNavIds.filter((id) => hiddenNavSet.has(id));

              return (
                <div className="flex flex-col gap-0.5">
                  <GlideHighlight
                    className="flex flex-col gap-0.5"
                    highlightClassName="rounded-md bg-sidebar-accent/75"
                    mode="pointer"
                  >
                    {visibleNavIds.map((id) => {
                      const def = navDefs[id];
                      return (
                        <SidebarNavLink
                          active={def.active}
                          badge={def.badge}
                          badgeDot={def.badgeDot}
                          icon={def.icon}
                          key={id}
                          label={def.label}
                          onNavigate={onCloseDrawers}
                          shortcut={def.shortcut}
                          to={def.to}
                        />
                      );
                    })}
                  </GlideHighlight>

                  {hiddenNavIds.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
                            data-testid="sidebar-more-nav-trigger"
                            type="button"
                          />
                        }
                      >
                        <MenuDotsIcon className="size-4 shrink-0" />
                        <span className="truncate">
                          {t("nav.moreWorkspaces", { count: hiddenNavIds.length })}
                        </span>
                      </MenuTrigger>
                      <MenuPopup align="start" side="right">
                        {hiddenNavIds.map((id) => {
                          const def = navDefs[id];
                          return (
                            <MenuItem
                              key={id}
                              onClick={() => {
                                onCloseDrawers();
                                void navigate({ to: def.to });
                              }}
                            >
                              {def.icon}
                              <span>{def.label}</span>
                            </MenuItem>
                          );
                        })}
                      </MenuPopup>
                    </Menu>
                  ) : null}
                </div>
              );
            })()}
          </nav>

            {pinnedDocs.length > 0 ? (
              <div className="flex flex-col gap-1">
                <button
                  aria-expanded={pinnedExpanded}
                  className="flex w-full cursor-pointer items-center justify-between px-2.5 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() => toggleSectionCollapsed("pinned")}
                  type="button"
                >
                  <span className="flex items-center gap-1">
                    <AltArrowRightIcon
                      className={cn(
                        "size-3 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
                        pinnedExpanded && "rotate-90",
                      )}
                    />
                    <span>{t("nav.pinned")}</span>
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                    {pinnedDocs.length}
                  </span>
                </button>
                <GridDisclosure open={pinnedExpanded}>
                  <GlideHighlight
                    className="flex flex-col gap-0.5"
                    highlightClassName="rounded-md bg-sidebar-accent/75"
                    mode="pointer"
                  >
                    {pinnedDocs.slice(0, 8).map((doc) => {
                      const isActiveDoc = pathname === `/docs/${doc.id}`;
                      return (
                        <Link
                          className={cn(
                            "relative z-10 flex items-center gap-2 rounded-md px-2.5 py-1 text-sm transition-colors duration-[var(--duration-micro)]",
                            isActiveDoc
                              ? "bg-sidebar-accent text-sidebar-accent-foreground"
                              : "text-sidebar-foreground hover:bg-sidebar-accent/70 in-data-[glide-visible=true]:hover:bg-transparent hover:text-sidebar-accent-foreground",
                          )}
                          data-glide-item
                          key={doc.id}
                          onClick={onCloseDrawers}
                          params={{ docId: doc.id }}
                          to="/docs/$docId"
                        >
                          <PinIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">{doc.title}</span>
                        </Link>
                      );
                    })}
                  </GlideHighlight>
                </GridDisclosure>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between px-2.5">
                <button
                  aria-expanded={spacesExpanded}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 py-0.5 text-left text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() => toggleSectionCollapsed("spaces")}
                  type="button"
                >
                  <AltArrowRightIcon
                    className={cn(
                      "size-3 shrink-0 transition-transform duration-[var(--duration-fast)] ease-[var(--ease-out-strong)]",
                      spacesExpanded && "rotate-90",
                    )}
                  />
                  <span className="truncate">{t("nav.spaces")}</span>
                </button>
                <button
                  aria-label={t("nav.newSpace")}
                  className="inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => onOpenSpaceDialog({})}
                  type="button"
                >
                  <AddIcon className="size-3.5" />
                </button>
              </div>
              <GridDisclosure open={spacesExpanded}>
                <SpaceTreeView
                  activeSpaceId={
                    pathname.startsWith("/spaces/") ? pathname.slice("/spaces/".length) : null
                  }
                  onOpenSpaceDialog={onOpenSpaceDialog}
                  onQuickCreateDoc={(space) => {
                    onCloseDrawers();
                    onOpenNewDoc({
                      spaceId: space.id,
                      kind: space.defaultKind === "outline" ? "outline" : "article",
                    });
                  }}
                  onPublishGarden={(space) => {
                    onCloseDrawers();
                    useWorkspaceShellStore.getState().openGardenDialog({
                      sourceType: "space",
                      sourceId: space.id,
                      suggestedTitle: space.name,
                    });
                  }}
                  onSelectSpace={onCloseDrawers}
                  spaceDocCountMap={spaceDocCountMap}
                  spaces={spaces}
                />
              </GridDisclosure>
            </div>

            <SidebarViewsAndTagsSection
              activeLibraryTag={activeLibraryTag}
              activeSavedViewId={activeSavedViewId}
              expandedTagPaths={expandedTagPaths}
              nestedTagTree={nestedTagTree}
              onDeleteSavedView={(viewId) => deleteSavedViewMutation.mutate(viewId)}
              onOpenSavedView={handleOpenSavedView}
              onOpenSavedViewDialog={onOpenSavedViewDialog}
              onPublishSavedView={(view) => {
                onCloseDrawers();
                useWorkspaceShellStore.getState().openGardenDialog({
                  sourceType: "saved_view",
                  sourceId: view.id,
                  suggestedTitle: view.name,
                });
              }}
              onSelectTag={(tagPath) => {
                onCloseDrawers();
                void navigate({ to: "/library", search: { tag: tagPath } });
              }}
              onToggleTagExpand={toggleTagExpand}
              onToggleTagsExpanded={() => toggleSectionCollapsed("tags")}
              onToggleViewsExpanded={() => toggleSectionCollapsed("views")}
              savedViews={savedViews}
              tagsExpanded={tagsExpanded}
              viewsExpanded={viewsExpanded}
            />
          </div>
      </ScrollArea>

      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-sidebar-border/60 px-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              realtimeState === "connected"
                ? "bg-success"
                : realtimeState === "reconnecting"
                  ? "bg-warning animate-pulse"
                  : realtimeState === "fatal"
                    ? "bg-destructive"
                    : "bg-muted-foreground/50",
            )}
            data-motion-essential={realtimeState === "reconnecting" ? "pulse" : undefined}
          />
          <span className="truncate text-[11px] text-muted-foreground">{realtimeStatusText}</span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {isNativeMobileShell() ? (
            <Button
              aria-label={t("mobile.shell.openShellControls")}
              onClick={() => {
                onCloseDrawers();
                postToNativeShell({ kind: "open_shell_settings" });
              }}
              size="icon-xs"
              title={t("mobile.shell.openShellControls")}
              variant="ghost"
            >
              <SmartphoneIcon />
            </Button>
          ) : null}
          <Button
            aria-label={t("nav.toggleTheme")}
            onClick={onToggleTheme}
            size="icon-xs"
            title={t("nav.toggleTheme")}
            variant="ghost"
          >
            {effectiveTheme === "dark" ? <SunIcon /> : <MoonIcon />}
          </Button>
          <Button
            aria-label={t("nav.trash")}
            render={
              <Link
                aria-label={t("nav.trash")}
                onClick={onCloseDrawers}
                to="/trash"
              />
            }
            size="icon-xs"
            title={t("nav.trash")}
            variant={pathname === "/trash" ? "secondary" : "ghost"}
          >
            <TrashBinMinimalisticIcon />
          </Button>
          {!isDrawer ? (
            <>
              <SidebarCustomizePopover
                onUpdatePreferences={updatePreferences}
                sidebarPrefs={sidebarPrefs}
              />
              <Button
                aria-label={t("nav.keyboardShortcuts")}
                onClick={() => {
                  onCloseDrawers();
                  onOpenShortcuts();
                }}
                size="icon-xs"
                title={t("nav.keyboardShortcuts")}
                variant="ghost"
              >
                <KeyboardIcon />
              </Button>
              <Button
                aria-label={t("nav.openSettingsModal")}
                onClick={() => {
                  onCloseDrawers();
                  onOpenSettingsModal();
                }}
                size="icon-xs"
                title={t("nav.openSettingsModal")}
                variant={isSettingsRoute ? "secondary" : "ghost"}
              >
                <SettingsIcon />
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
