import type { EffectiveTheme } from "@inkade/core";
import {
  isDocumentSavedView,
  normalizePrimaryNavOrder,
  SHELL_STYLES,
  SIDEBAR_SECTION_IDS,
  type PrimaryNavItemId,
  type SavedView,
  type SidebarSectionId,
  type Space,
  type SpaceId,
  PUBLIC_SITE_SOURCE_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";
import { useLocalFirstSavedViewMutations } from "../features/shared/local-first-saved-view.ts";
import {
  Button,
  cn,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogTitle,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  ScrollArea,
  StatusDot,
} from "@inkade/ui";
import { InfoCircleIcon, KeyboardIcon, SettingsIcon, SparklesIcon, TrashIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type React from "react";
import { Suspense, useCallback, useMemo, useState } from "react";
import { version as webAppVersion } from "../../package.json";
import { useUnifiedWorkspaceBadges } from "../features/inbox/use-unified-badges.ts";
import type { NewDocumentNavigationOptions } from "../features/shell/navigation.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useShellStyle, useUserPreferences } from "../features/shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { requestSessionExit } from "../features/sync/session-exit-store.ts";
import { OpenSourceAttributions } from "../pages/settings/appearance/OpenSourceAttributions.tsx";
import { lazyNamed } from "../router/lazy-named.ts";
import { resolveRealtimeIndicator } from "./shell/realtime-indicator.ts";
import { extractRouteEntityIds } from "./shell/route-meta-resolver.ts";
import { aggregateTagCounts, useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.tsx";
import { SidebarHoverPeek, useWorkspacePermissionLabels } from "./workspace-sidebar/SidebarNavLink.tsx";
import { SidebarPrimaryNavSection } from "./workspace-sidebar/SidebarPrimaryNavSection.tsx";
import { SidebarSpacesAndPinnedSection } from "./workspace-sidebar/SidebarSpacesAndPinnedSection.tsx";
import { SidebarViewsAndTagsSection } from "./workspace-sidebar/SidebarTagTree.tsx";
import { SidebarWorkspaceMenu } from "./workspace-sidebar/SidebarWorkspaceMenu.tsx";

export { SidebarHoverPeek };

const LazyCreateWorkspaceDialog = lazyNamed(
  () => import("./CreateWorkspaceDialog.tsx"),
  "CreateWorkspaceDialog",
);

export interface WorkspaceSidebarProps {
  readonly isPeek?: boolean | undefined;
  readonly isDrawer?: boolean | undefined;
  readonly fixedWidth?: number | undefined;
  readonly pathname: string;
  readonly searchStr: string;
  readonly isSettingsRoute: boolean;
  readonly realtimeState: string;
  readonly reconnectAttempt: number;
  readonly effectiveTheme: EffectiveTheme;
  readonly onToggleTheme: () => void;
  readonly onOpenNewDoc: (options?: NewDocumentNavigationOptions) => void;
  readonly onOpenQuickCapture?: (() => void) | undefined;
  readonly onOpenSpaceDialog: (options: {
    readonly editingSpace?: Space | null | undefined;
    readonly defaultParentId?: SpaceId | null | undefined;
  }) => void;
  readonly onOpenSavedViewDialog: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenOnboarding?: (() => void) | undefined;
  readonly onOpenSettingsModal: () => void;
  readonly onOpenWorkspaceSettings?: (() => void) | undefined;
  readonly onSetSidebarCollapsed: (collapsed: boolean) => void;
  readonly onCloseDrawers: () => void;
}

function SidebarFooterBar({
  realtimeState, realtimeVisual, pathname, isDrawer, isSettingsRoute,
  onCloseDrawers, onOpenSettingsModal, onOpenShortcuts, onOpenOnboarding, onOpenAbout,
}: {
  readonly realtimeState: string;
  readonly realtimeVisual: ReturnType<typeof resolveRealtimeIndicator>;
  readonly pathname: string;
  readonly isDrawer: boolean;
  readonly isSettingsRoute: boolean;
  readonly onCloseDrawers: () => void;
  readonly onOpenSettingsModal: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenOnboarding?: (() => void) | undefined;
  readonly onOpenAbout?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const showRealtimeWarning = realtimeState === "reconnecting" || realtimeState === "fatal";
  return (
    <div
      className="flex h-11 shrink-0 items-center gap-2 border-t border-sidebar-border/60 px-2"
      data-testid="sidebar-footer-bar"
    >
      <div className="flex shrink-0 items-center gap-0.5" data-testid="sidebar-footer-actions">
        <Button aria-label={t("settings.preferencesModalTitle")} data-testid="sidebar-settings-trigger" onClick={() => { onCloseDrawers(); onOpenSettingsModal(); }} size="icon-sm" title={t("settings.preferencesModalTitle")} type="button" variant={isSettingsRoute ? "secondary" : "ghost"}><SettingsIcon /></Button>
        <Button aria-label={t("nav.trash")} nativeButton={false} render={<Link aria-label={t("nav.trash")} onClick={onCloseDrawers} to="/trash" />} size="icon-sm" title={t("nav.trash")} variant={pathname === "/trash" ? "secondary" : "ghost"}><TrashIcon /></Button>
        {!isDrawer ? (
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={t("nav.helpAndShortcuts")} data-testid="sidebar-help-menu-trigger" size="icon-sm" title={t("nav.helpAndShortcuts")} variant="ghost" />
              }
            >
              <KeyboardIcon />
            </MenuTrigger>
            <MenuPopup align="start" side="top">
              <MenuItem onClick={() => { onCloseDrawers(); onOpenShortcuts(); }}>
                <KeyboardIcon />
                <span>{t("nav.keyboardShortcuts")}</span>
              </MenuItem>
              {onOpenOnboarding ? (
                <MenuItem onClick={() => { onCloseDrawers(); onOpenOnboarding(); }}>
                  <SparklesIcon />
                  <span>{t("nav.onboardingGuideTrigger")}</span>
                </MenuItem>
              ) : null}
              {onOpenAbout ? (
                <>
                  <MenuSeparator />
                  <MenuItem data-testid="sidebar-help-about" onClick={() => { onCloseDrawers(); onOpenAbout(); }}>
                    <InfoCircleIcon />
                    <span>{t("sidebarAux.helpAbout")}</span>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {showRealtimeWarning ? (
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          <StatusDot className={realtimeVisual.dotClass} pulse={realtimeVisual.pulse} size="xs" />
          <span className="truncate text-[11px] text-muted-foreground">{realtimeVisual.statusText}</span>
        </div>
      ) : null}
    </div>
  );
}

function resolveAppVersion(): string {
  const env = import.meta.env as unknown as Record<string, string | boolean | undefined> | undefined;
  const raw = env?.VITE_APP_VERSION ?? env?.VITE_INKADE_VERSION;
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
  }
  const pkgVer = typeof webAppVersion === "string" && webAppVersion.trim() ? webAppVersion.trim() : "0.1.0";
  return pkgVer.startsWith("v") ? pkgVer : `v${pkgVer}`;
}

function AboutInkadeDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const env = import.meta.env as unknown as Record<string, string | boolean | undefined> | undefined;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-lg overflow-hidden p-0">
        <div className="flex items-start gap-3 border-b border-border/70 px-4 py-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-sm font-semibold text-foreground"
          >
            I
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm font-semibold text-foreground">{t("sidebarAux.aboutTitle")}</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-muted-foreground">
              {t("sidebarAux.aboutDesc")}
            </DialogDescription>
          </div>
        </div>
        <ScrollArea className="max-h-[52vh]" lockAxis="x" overscrollContain scrollFade viewportClassName="max-h-[52vh]">
          <div className="px-4 py-3">
            <OpenSourceAttributions />
          </div>
        </ScrollArea>
        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-4 py-2.5">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span>{t("sidebarAux.aboutVersion", { version: resolveAppVersion() })}</span>
            <span aria-hidden="true">·</span>
            <span>{t("sidebarAux.aboutBuildMode", { mode: String(env?.MODE ?? "production") })}</span>
          </p>
          <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="outline">
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function useWorkspaceSidebarData() {
  const { t } = useInkadeTranslation();
  const whoamiQuery = useInkadeWhoami();
  const summaryQuery = useInkadeWorkspaceSummary();
  const spacesQuery = useInkadeSpaces();
  const docsQuery = useActiveWorkspaceDocuments();
  const savedViewsQuery = useInkadeSavedViews();
  const badges = useUnifiedWorkspaceBadges();

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeDocs = docsQuery.activeDocs;
  const savedViews = useMemo(() => (savedViewsQuery.data ?? []).filter(isDocumentSavedView), [savedViewsQuery.data]);
  // The unauthenticated `/api/v1/bootstrap` payload is redacted (no workspace name/slug), so the
  // display label comes from the authenticated membership summary instead.
  const workspaceName =
    whoamiQuery.data?.workspaces?.find((ws) => ws.workspaceId === whoamiQuery.data?.workspaceId)
      ?.name ?? t("common.appName");
  const workspaceInitial = workspaceName.trim().charAt(0).toUpperCase() || "I";
  const spaceDocCountMap = useMemo(() => {
    const map = new Map<string, number>();
    if (summaryQuery.data?.spaces) {
      for (const entry of summaryQuery.data.spaces) map.set(entry.spaceId, entry.activeCount);
      return map;
    }
    for (const d of activeDocs) map.set(d.spaceId, (map.get(d.spaceId) ?? 0) + 1);
    return map;
  }, [summaryQuery.data, activeDocs]);
  const pinnedDocs = useMemo(
    () =>
      summaryQuery.data?.pinnedDocuments !== undefined
        ? summaryQuery.data.pinnedDocuments
        : activeDocs.filter((d) => d.pinned),
    [summaryQuery.data?.pinnedDocuments, activeDocs],
  );
  const sidebarTags = useMemo(
    () =>
      summaryQuery.data?.tags && summaryQuery.data.tags.length > 0
        ? summaryQuery.data.tags
        : aggregateTagCounts(activeDocs),
    [summaryQuery.data?.tags, activeDocs],
  );
  const docsLoading =
    summaryQuery.data?.pinnedDocuments !== undefined ? summaryQuery.isPending : docsQuery.isPending;
  const workspaceId = whoamiQuery.data?.workspaceId;
  return { whoami: whoamiQuery.data, workspaceId, docsLoading, badges, spaces, savedViews, workspaceName, workspaceInitial, spaceDocCountMap, pinnedDocs, sidebarTags };
}

function buildSavedViewLibrarySearch(view: SavedView) {
  return {
    viewId: view.id,
    ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
    ...(view.filter.kind ? { kind: view.filter.kind } : {}),
    ...(view.filter.tag ? { tag: view.filter.tag } : {}),
    ...(view.filter.pinnedOnly ? { pinnedOnly: true } : {}),
    ...(view.filter.unreadOnly ? { unreadOnly: true } : {}),
  };
}

export function WorkspaceSidebar(props: WorkspaceSidebarProps): React.ReactElement {
  const {
    isPeek = false, isDrawer = false, fixedWidth, pathname, searchStr, isSettingsRoute,
    realtimeState, reconnectAttempt, onOpenNewDoc,
    onOpenQuickCapture, onOpenSpaceDialog, onOpenSavedViewDialog, onOpenCommandPalette, onOpenShortcuts,
    onOpenOnboarding, onOpenSettingsModal, onOpenWorkspaceSettings, onSetSidebarCollapsed, onCloseDrawers,
  } = props;
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { shellStyle } = useShellStyle();
  const { preferences, updatePreferences } = useUserPreferences();
  const openGardenDialog = useWorkspaceShellStore((s) => s.openGardenDialog);
  const sidebarPrefs = preferences.sidebar;
  const permissionLabels = useWorkspacePermissionLabels();
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const collapsedSections = useMemo(() => new Set<SidebarSectionId>(sidebarPrefs.collapsedSections), [sidebarPrefs.collapsedSections]);
  const toggleSectionCollapsed = useCallback((section: SidebarSectionId) => {
    const next = new Set<SidebarSectionId>(sidebarPrefs.collapsedSections);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    updatePreferences({ sidebar: { collapsedSections: [...next] } });
  }, [sidebarPrefs.collapsedSections, updatePreferences]);

  const data = useWorkspaceSidebarData();
  const savedViewMutations = useLocalFirstSavedViewMutations();
  const deleteSavedViewMutation = {
    isPending: savedViewMutations.remove.isPending,
    mutateAsync: (viewId: SavedView["id"]) =>
      savedViewMutations.remove
        .mutateAsync(viewId)
        .then(() => {
          inkadeNotifier.success(t("nav.savedViewDeleted"));
        })
        .catch((err) => {
          inkadeNotifier.error(t("nav.savedViewDeleteFailed"), err);
          throw err;
        }),
  };
  const handleSignOut = useCallback(async () => {
    // Shared guard: freezes writes, flushes drafts, and inspects every namespace/local draft slot
    // before any sign-out or account switch is allowed to clear local state.
    await requestSessionExit(queryClient);
  }, [queryClient]);

  const routeEntities = useMemo(() => extractRouteEntityIds({ pathname, searchStr }), [pathname, searchStr]);
  const orderedNavIds = useMemo(() => normalizePrimaryNavOrder(sidebarPrefs.primaryNavOrder), [sidebarPrefs.primaryNavOrder]);
  const hiddenNavSet = useMemo(() => new Set<PrimaryNavItemId>(sidebarPrefs.hiddenPrimaryNav), [sidebarPrefs.hiddenPrimaryNav]);
  const badgedNavSet = useMemo(() => new Set<PrimaryNavItemId>(sidebarPrefs.badgedPrimaryNav), [sidebarPrefs.badgedPrimaryNav]);
  const realtimeVisual = resolveRealtimeIndicator(realtimeState, reconnectAttempt, t);
  let surfaceClass = "bg-sidebar";
  if (isPeek) surfaceClass = "bg-sidebar/95";
  else if (shellStyle === SHELL_STYLES.byKey.Inset) surfaceClass = "bg-sidebar lg:bg-transparent";

  const handleOpenSavedView = (view: SavedView): void => {
    onCloseDrawers();
    void navigate({ to: "/library", search: buildSavedViewLibrarySearch(view) });
  };

  return (
    <div className={cn("flex h-full flex-col text-sidebar-foreground", fixedWidth !== undefined && "shrink-0", surfaceClass)} style={fixedWidth !== undefined ? { width: `${fixedWidth}px`, minWidth: `${fixedWidth}px` } : undefined}>
      <SidebarWorkspaceMenu
        isDrawer={isDrawer} isPeek={isPeek} onCloseDrawers={onCloseDrawers}
        onOpenCommandPalette={onOpenCommandPalette} onOpenNewDoc={onOpenNewDoc}
        onOpenQuickCapture={onOpenQuickCapture} onOpenSettingsModal={onOpenSettingsModal}
        onOpenWorkspaceSettings={onOpenWorkspaceSettings ?? (() => void navigate({ to: "/settings/$section", params: { section: "workspace" } }))}
        onSetSidebarCollapsed={onSetSidebarCollapsed} onSignOut={handleSignOut}
        permissionLabels={permissionLabels} whoami={data.whoami} workspaceInitial={data.workspaceInitial} workspaceName={data.workspaceName}
        workspaceSwitcherSlot={
          <WorkspaceSwitcher
            mode="menu-section" onCloseDrawers={onCloseDrawers}
            onRequestCreateWorkspace={() => setCreateWorkspaceOpen(true)}
            onSwitchWorkspace={() => { if (pathname.startsWith("/docs/") || pathname.startsWith("/spaces/")) void navigate({ to: "/daily" }); }}
            whoami={data.whoami}
          />
        }
      />
      {createWorkspaceOpen ? (
        <Suspense fallback={null}>
          <LazyCreateWorkspaceDialog onCreated={() => void navigate({ to: "/daily" })} onOpenChange={setCreateWorkspaceOpen} open={createWorkspaceOpen} />
        </Suspense>
      ) : null}
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade>
        <div className="flex flex-col gap-4 px-2.5 py-2.5">
          <SidebarPrimaryNavSection
            badgeStyle={sidebarPrefs.badgeStyle} badgedNavSet={badgedNavSet}
            hiddenNavSet={hiddenNavSet} onCloseDrawers={onCloseDrawers} orderedNavIds={orderedNavIds} pathname={pathname}
            unifiedInboxCount={data.badges.inboxExceptionsCount}
          />
          <SidebarSpacesAndPinnedSection
            activeSpaceId={routeEntities.spaceId} docsLoading={data.docsLoading} onCloseDrawers={onCloseDrawers} onOpenNewDoc={onOpenNewDoc}
            onOpenSpaceDialog={onOpenSpaceDialog}
            onPublishGarden={(space) => openGardenDialog({ sourceType: PUBLIC_SITE_SOURCE_TYPES.byKey.Space, sourceId: space.id, suggestedTitle: space.name })}
            onTogglePinned={() => toggleSectionCollapsed("pinned")} onToggleSpaces={() => toggleSectionCollapsed("spaces")}
            pathname={pathname} pinnedDocs={data.pinnedDocs} pinnedExpanded={!collapsedSections.has(SIDEBAR_SECTION_IDS.byKey.Pinned)}
            spaceDocCountMap={data.spaceDocCountMap} spaces={data.spaces} spacesExpanded={!collapsedSections.has(SIDEBAR_SECTION_IDS.byKey.Spaces)}
            workspaceId={data.workspaceId}
          />
          <SidebarViewsAndTagsSection
            activeLibraryTag={routeEntities.libraryTag} activeSavedViewId={routeEntities.savedViewId}
            deleteSavedViewPending={deleteSavedViewMutation.isPending} onDeleteSavedView={(viewId) => deleteSavedViewMutation.mutateAsync(viewId)}
            onOpenSavedView={handleOpenSavedView} onOpenSavedViewDialog={onOpenSavedViewDialog}
            onPublishSavedView={(view) => { onCloseDrawers(); openGardenDialog({ sourceType: PUBLIC_SITE_SOURCE_TYPES.byKey.SavedView, sourceId: view.id, suggestedTitle: view.name }); }}
            onSelectTag={(tagPath) => { onCloseDrawers(); void navigate({ to: "/library", search: { tag: tagPath } }); }}
            onToggleTagsExpanded={() => toggleSectionCollapsed(SIDEBAR_SECTION_IDS.byKey.Tags)} onToggleViewsExpanded={() => toggleSectionCollapsed(SIDEBAR_SECTION_IDS.byKey.Views)}
            savedViews={data.savedViews} tags={data.sidebarTags} tagsExpanded={!collapsedSections.has(SIDEBAR_SECTION_IDS.byKey.Tags)} viewsExpanded={!collapsedSections.has(SIDEBAR_SECTION_IDS.byKey.Views)}
          />
        </div>
      </ScrollArea>
      <SidebarFooterBar
        isDrawer={isDrawer} isSettingsRoute={isSettingsRoute}
        onCloseDrawers={onCloseDrawers} onOpenAbout={() => setAboutOpen(true)} onOpenOnboarding={onOpenOnboarding}
        onOpenSettingsModal={onOpenSettingsModal} onOpenShortcuts={onOpenShortcuts}
        pathname={pathname} realtimeState={realtimeState} realtimeVisual={realtimeVisual}
      />
      <AboutInkadeDialog onOpenChange={setAboutOpen} open={aboutOpen} />
    </div>
  );
}
