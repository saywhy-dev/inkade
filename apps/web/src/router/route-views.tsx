import {
  COMMENT_STATUS_FILTERS,
  SPACE_HUB_TABS,
  type DocumentKind,
  type OutlineNodeId,
  type SavedViewId,
  type SpaceId,
} from "@inkade/core";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";
import { lazyRouteNamed } from "./lazy-route-named.ts";
import type { DailyViewUrlState } from "../features/daily/DailyOutlineView.tsx";
import type { InboxViewUrlState, ShareTargetParams } from "../features/inbox/InboxView.tsx";
import type {
  DocumentListViewProps,
  LibraryViewUrlState,
} from "../features/library/DocumentListView.tsx";
import type { ProjectsViewUrlState } from "../features/projects/ProjectsView.tsx";
import {
  preserveWorkspaceOverlaySearch,
  type GraphSearchParams,
  type InboxSearchParams,
  type LibrarySearchParams,
  type WorkspaceOverlaySearchParams,
} from "../features/shell/route-search.ts";
import type { SpaceSearchParams } from "../features/spaces/space-search.ts";
import type { SpaceHubTab } from "../features/spaces/types.ts";
import type { TasksViewUrlState } from "../features/tasks/TasksView.tsx";

export interface PreloadableComponent {
  readonly preload?: (() => Promise<void> | undefined) | undefined;
}

export function withRoutePreload<P extends object>(
  Component: (props: P) => React.ReactNode,
  ...lazies: readonly PreloadableComponent[]
): ((props: P) => React.ReactNode) & { readonly preload: () => Promise<void> } {
  return Object.assign(Component, {
    preload: async () => {
      await Promise.all(
        lazies.flatMap((lazyComp) => {
          const promise = lazyComp.preload?.();
          return promise ? [promise] : [];
        }),
      );
    },
  });
}

const LazyDailyOutlineView = lazyRouteNamed(
  () => import("../features/daily/DailyOutlineView.tsx"),
  "DailyOutlineView",
);
const LazyTasksView = lazyRouteNamed(
  () => import("../features/tasks/TasksView.tsx"),
  "TasksView",
);
const LazyProjectsView = lazyRouteNamed(
  () => import("../features/projects/ProjectsView.tsx"),
  "ProjectsView",
);
export const LazyProjectDetailView = lazyRouteNamed(
  () => import("../features/projects/ProjectDetailView.tsx"),
  "ProjectDetailView",
);
const LazyDocumentListView = lazyRouteNamed(
  () => import("../features/library/DocumentListView.tsx"),
  "DocumentListView",
);
const LazySpaceHubView = lazyRouteNamed(
  () => import("../features/spaces/SpaceHubView.tsx"),
  "SpaceHubView",
);
export const LazyDocumentWorkspaceHost = lazyRouteNamed(
  () => import("../features/docs/DocumentWorkspaceHost.tsx"),
  "DocumentWorkspaceHost",
);
const LazyInboxView = lazyRouteNamed(
  () => import("../features/inbox/InboxView.tsx"),
  "InboxView",
);
export const LazyTrashPage = lazyRouteNamed(() => import("../pages/TrashPage.tsx"), "TrashPage");
export const LazySettingsPage = lazyRouteNamed(
  () => import("../pages/SettingsPage.tsx"),
  "SettingsPage",
);
export const LazyInviteAcceptPage = lazyRouteNamed(
  () => import("../pages/InviteAcceptPage.tsx"),
  "InviteAcceptPage",
);
export const LazyPublicSharePage = lazyRouteNamed(
  () => import("../pages/PublicSharePage.tsx"),
  "PublicSharePage",
);
export const LazyPublicSitePage = lazyRouteNamed(
  () => import("../pages/PublicSitePage.tsx"),
  "PublicSitePage",
);
const LazyGraphPage = lazyRouteNamed(() => import("../pages/GraphPage.tsx"), "GraphPage");
export const LazyClipperPairPage = lazyRouteNamed(
  () => import("../pages/ClipperPairPage.tsx"),
  "ClipperPairPage",
);
export const LazyQuickCapturePage = lazyRouteNamed(
  () => import("../pages/QuickCapturePage.tsx"),
  "QuickCapturePage",
);

function buildPatchedSearch<
  TUrlState extends object,
  TPatch extends object,
>(urlState: TUrlState | undefined, patch: TPatch): TUrlState & TPatch {
  return { ...urlState, ...patch } as TUrlState & TPatch;
}

function DailyRouteViewImpl({
  date,
  focusNodeId,
  urlState,
}: {
  readonly date?: string | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly urlState?: DailyViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<DailyViewUrlState>) => {
      if (date) {
        void navigate({
          to: "/daily/$date",
          params: { date },
          search: (prev) => ({
            ...(focusNodeId ? { nodeId: focusNodeId } : {}),
            ...(prev as DailyViewUrlState),
            ...patch,
          }),
          replace: true,
        });
        return;
      }
      void navigate({
        to: "/daily",
        search: (prev) => ({ ...(prev as DailyViewUrlState), ...patch }),
        replace: true,
      });
    },
    [date, focusNodeId, navigate],
  );
  return (
    <LazyDailyOutlineView
      date={date}
      focusNodeId={focusNodeId}
      onUrlStateChange={handleUrlStateChange}
      urlState={urlState}
    />
  );
}

export const DailyRouteView = withRoutePreload(DailyRouteViewImpl, LazyDailyOutlineView);

type LibraryRouteUrlPatch = Partial<LibraryViewUrlState> & {
  readonly viewId?: SavedViewId | undefined;
};

type LibrarySearchBaseline = LibrarySearchParams & {
  readonly kind?: DocumentKind | "all" | undefined;
};

function mergeLibrarySearchPatch(
  prevSearch: LibrarySearchBaseline | undefined,
  patch: LibraryRouteUrlPatch,
): LibrarySearchParams & WorkspaceOverlaySearchParams {
  const rawKind = "kind" in patch ? patch.kind : prevSearch?.kind;
  const nextKind: DocumentKind | undefined = rawKind === "all" ? undefined : rawKind;
  const pick = <T,>(k: keyof LibraryRouteUrlPatch): T | undefined =>
    (k in patch ? patch[k] : prevSearch?.[k]) as T | undefined;
  const nextPinnedOnly = pick<boolean>("pinnedOnly") ? true : undefined;
  const nextUnreadOnly = pick<boolean>("unreadOnly") ? true : undefined;
  const nextTag = pick<string>("tag");
  const nextSpaceId = pick<SpaceId>("spaceId");
  const nextFilter = pick<string>("filter");
  const nextViewId = pick<SavedViewId>("viewId");
  const nextView = pick<LibraryViewUrlState["view"]>("view");
  const rawBoardGroup = pick<string>("boardGroup")?.trim();
  const nextBoardGroup = rawBoardGroup ? rawBoardGroup : undefined;
  const nextSort = pick<LibraryViewUrlState["sort"]>("sort");
  const nextDir = pick<LibraryViewUrlState["dir"]>("dir");
  const nextQ = pick<string>("q");
  const nextDoc = pick<LibraryViewUrlState["doc"]>("doc");
  const nextSurface = pick<LibraryViewUrlState["surface"]>("surface");
  const nextHlStatus = pick<LibraryViewUrlState["hlStatus"]>("hlStatus");
  const nextHlColor = pick<LibraryViewUrlState["hlColor"]>("hlColor");

  return preserveWorkspaceOverlaySearch(prevSearch as WorkspaceOverlaySearchParams | undefined, {
    ...(nextTag ? { tag: nextTag } : {}),
    ...(nextFilter ? { filter: nextFilter } : {}),
    ...(nextSpaceId ? { spaceId: nextSpaceId } : {}),
    ...(nextPinnedOnly ? { pinnedOnly: true } : {}),
    ...(nextUnreadOnly ? { unreadOnly: true } : {}),
    ...(nextViewId ? { viewId: nextViewId } : {}),
    ...(nextView ? { view: nextView } : {}),
    ...(nextBoardGroup ? { boardGroup: nextBoardGroup } : {}),
    ...(nextSort ? { sort: nextSort } : {}),
    ...(nextDir ? { dir: nextDir } : {}),
    ...(nextQ ? { q: nextQ } : {}),
    ...(nextDoc ? { doc: nextDoc } : {}),
    ...(nextKind ? { kind: nextKind } : {}),
    ...(nextSurface && nextSurface !== "documents" ? { surface: nextSurface } : {}),
    ...(nextHlStatus && nextHlStatus !== COMMENT_STATUS_FILTERS.byKey.All ? { hlStatus: nextHlStatus } : {}),
    ...(nextHlColor ? { hlColor: nextHlColor } : {}),
  });
}

function LibraryRouteViewImpl(props: DocumentListViewProps): React.ReactElement {
  const navigate = useNavigate();
  const spaceId = props.spaceId;
  const handleUrlStateChange = useCallback(
    (patch: LibraryRouteUrlPatch) => {
      if (spaceId) {
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId },
          search: (prev) => {
            const spacePrev = prev as SpaceSearchParams;
            const merged = mergeLibrarySearchPatch(spacePrev, patch);
            return {
              ...merged,
              ...(spacePrev.tab && spacePrev.tab !== SPACE_HUB_TABS.byKey.Docs
                ? { tab: spacePrev.tab }
                : {}),
            };
          },
          replace: true,
        });
        return;
      }
      void navigate({
        to: "/library",
        search: (prev) => mergeLibrarySearchPatch(prev as LibrarySearchParams, patch),
        replace: true,
      });
    },
    [navigate, spaceId],
  );
  return <LazyDocumentListView {...props} onUrlStateChange={handleUrlStateChange} />;
}

export const LibraryRouteView = withRoutePreload(LibraryRouteViewImpl, LazyDocumentListView);

function TasksRouteViewImpl({
  urlState,
  onUrlStateChange,
}: {
  readonly urlState?: TasksViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<TasksViewUrlState>) => void) | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<TasksViewUrlState>) => {
      if (onUrlStateChange) {
        onUrlStateChange(patch);
        return;
      }
      void navigate({
        to: "/tasks",
        search: (prev) => buildPatchedSearch(prev as TasksViewUrlState, patch),
        replace: true,
      });
    },
    [navigate, onUrlStateChange],
  );
  return <LazyTasksView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

export const TasksRouteView = withRoutePreload(TasksRouteViewImpl, LazyTasksView);

function SpaceHubRouteViewImpl({
  spaceId,
  tab,
  activeViewId,
  urlState,
}: {
  readonly spaceId: SpaceId;
  readonly tab?: SpaceHubTab | undefined;
  readonly activeViewId?: SavedViewId | undefined;
  readonly urlState?: LibraryViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleTabChange = useCallback(
    (nextTab: SpaceHubTab) => {
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId },
        search: (prev) => {
          const baseSearch = mergeLibrarySearchPatch(prev as LibrarySearchParams, {});
          return {
            ...baseSearch,
            ...(nextTab === SPACE_HUB_TABS.byKey.Docs ? {} : { tab: nextTab }),
          };
        },
        replace: true,
      });
    },
    [navigate, spaceId],
  );

  return (
    <LazySpaceHubView
      activeViewId={activeViewId}
      onTabChange={handleTabChange}
      renderDocsTab={() => (
        <LibraryRouteView activeViewId={activeViewId} spaceId={spaceId} urlState={urlState} />
      )}
      renderTasksTab={(taskUrlState, onTaskUrlStateChange) => (
        <TasksRouteView onUrlStateChange={onTaskUrlStateChange} urlState={taskUrlState} />
      )}
      spaceId={spaceId}
      tab={tab}
      urlState={urlState}
    />
  );
}

export const SpaceHubRouteView = withRoutePreload(
  SpaceHubRouteViewImpl,
  LazySpaceHubView,
  LazyDocumentListView,
  LazyTasksView,
);

function buildProjectsRouteSearch(
  prev: (ProjectsViewUrlState & WorkspaceOverlaySearchParams) | undefined,
  patch: Partial<ProjectsViewUrlState>,
) {
  const merged = buildPatchedSearch(prev, patch);
  return preserveWorkspaceOverlaySearch(prev, {
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.space ? { space: merged.space } : {}),
    ...(merged.status ? { status: merged.status } : {}),
    ...(merged.archived ? { archived: true } : {}),
  });
}

function ProjectsRouteViewImpl({
  urlState,
}: {
  readonly urlState?: ProjectsViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<ProjectsViewUrlState>) => {
      void navigate({
        to: "/projects",
        search: (prev) => buildProjectsRouteSearch(prev as ProjectsViewUrlState, patch),
        replace: true,
      });
    },
    [navigate],
  );
  return <LazyProjectsView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

export const ProjectsRouteView = withRoutePreload(ProjectsRouteViewImpl, LazyProjectsView);

function buildGraphRouteSearch(
  prev: (GraphSearchParams & WorkspaceOverlaySearchParams) | undefined,
  patch: Partial<GraphSearchParams>,
): GraphSearchParams & WorkspaceOverlaySearchParams {
  const merged = buildPatchedSearch(prev, patch);
  return preserveWorkspaceOverlaySearch(prev, {
    ...(merged.spaceId ? { spaceId: merged.spaceId } : {}),
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.kind ? { kind: merged.kind } : {}),
    ...(merged.tag ? { tag: merged.tag } : {}),
    ...(merged.semantic ? { semantic: true } : {}),
    ...(merged.isolated ? { isolated: true } : {}),
    ...(merged.selectedNodeId ? { selectedNodeId: merged.selectedNodeId } : {}),
  });
}

function GraphRouteViewImpl({
  urlState,
}: {
  readonly urlState: GraphSearchParams;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<GraphSearchParams>) => {
      void navigate({
        to: "/graph",
        search: (prev) => buildGraphRouteSearch(prev as GraphSearchParams, patch),
        replace: true,
      });
    },
    [navigate],
  );
  return (
    <LazyGraphPage
      focusSpaceId={urlState.spaceId ?? null}
      onUrlStateChange={handleUrlStateChange}
      urlState={urlState}
    />
  );
}

export const GraphRouteView = withRoutePreload(GraphRouteViewImpl, LazyGraphPage);

function buildInboxRouteSearch(
  prev: (InboxSearchParams & WorkspaceOverlaySearchParams) | undefined,
  patch: Partial<InboxViewUrlState>,
  shareTarget?: ShareTargetParams,
): InboxSearchParams & WorkspaceOverlaySearchParams {
  const merged = {
    ...(shareTarget?.title ? { title: shareTarget.title } : {}),
    ...(shareTarget?.text ? { text: shareTarget.text } : {}),
    ...(shareTarget?.url ? { url: shareTarget.url } : {}),
    ...prev,
    ...patch,
  };
  return preserveWorkspaceOverlaySearch(prev, {
    ...(merged.title ? { title: merged.title } : {}),
    ...(merged.text ? { text: merged.text } : {}),
    ...(merged.url ? { url: merged.url } : {}),
    ...(merged.tab ? { tab: merged.tab } : {}),
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.item ? { item: merged.item } : {}),
    ...(merged.filter ? { filter: merged.filter } : {}),
    ...(merged.unreadOnly ? { unreadOnly: true } : {}),
  });
}

function InboxRouteViewImpl({
  initialItemId,
  initialQuery,
  initialTab,
  shareTarget,
  urlState,
}: {
  readonly initialItemId?: string | undefined;
  readonly initialQuery?: string | undefined;
  readonly initialTab?: InboxViewUrlState["tab"] | undefined;
  readonly shareTarget?: ShareTargetParams | undefined;
  readonly urlState?: InboxViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<InboxViewUrlState>) => {
      void navigate({
        to: "/inbox",
        search: (prev) => buildInboxRouteSearch(prev as InboxSearchParams, patch),
        replace: true,
      });
    },
    [navigate],
  );
  const handleClearShareTarget = useCallback(() => {
    void navigate({
      to: "/inbox",
      search: (prev) => {
        const { title: _t, text: _tx, url: _u, ...rest } = prev as InboxSearchParams;
        return buildInboxRouteSearch(rest, {});
      },
      replace: true,
    });
  }, [navigate]);

  return (
    <LazyInboxView
      initialItemId={initialItemId}
      initialQuery={initialQuery}
      initialTab={initialTab}
      onClearShareTarget={handleClearShareTarget}
      onUrlStateChange={handleUrlStateChange}
      shareTarget={shareTarget}
      urlState={urlState}
    />
  );
}

export const InboxRouteView = withRoutePreload(InboxRouteViewImpl, LazyInboxView);
