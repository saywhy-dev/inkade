import type {
  DocumentKind,
  OutlineNodeId,
  SavedViewId,
  SpaceId,
} from "@inkade/core";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";
import type { DailyViewUrlState } from "../features/daily/DailyOutlineView.tsx";
import type { InboxViewUrlState, ShareTargetParams } from "../features/inbox/InboxView.tsx";
import type {
  DocumentListViewProps,
  LibraryViewUrlState,
} from "../features/library/DocumentListView.tsx";
import type { ProjectsViewUrlState } from "../features/projects/ProjectsView.tsx";
import type {
  GraphSearchParams,
  InboxSearchParams,
  LibrarySearchParams,
} from "../features/shell/route-search.ts";
import type { SpaceSearchParams } from "../features/spaces/space-search.ts";
import type { SpaceHubTab } from "../features/spaces/types.ts";
import type { TasksViewUrlState } from "../features/tasks/TasksView.tsx";
import type { ThreadsViewUrlState } from "../features/threads/ThreadsView.tsx";
import { lazyNamed } from "./lazy-named.ts";

const LazyDailyOutlineView = lazyNamed(
  () => import("../features/daily/DailyOutlineView.tsx"),
  "DailyOutlineView",
);
const LazyTasksView = lazyNamed(
  () => import("../features/tasks/TasksView.tsx"),
  "TasksView",
);
const LazyProjectsView = lazyNamed(
  () => import("../features/projects/ProjectsView.tsx"),
  "ProjectsView",
);
export const LazyProjectDetailView = lazyNamed(
  () => import("../features/projects/ProjectDetailView.tsx"),
  "ProjectDetailView",
);
const LazyDocumentListView = lazyNamed(
  () => import("../features/library/DocumentListView.tsx"),
  "DocumentListView",
);
const LazySpaceHubView = lazyNamed(
  () => import("../features/spaces/SpaceHubView.tsx"),
  "SpaceHubView",
);
export const LazyDocumentWorkspaceHost = lazyNamed(
  () => import("../features/docs/DocumentWorkspaceHost.tsx"),
  "DocumentWorkspaceHost",
);
const LazyThreadsView = lazyNamed(
  () => import("../features/threads/ThreadsView.tsx"),
  "ThreadsView",
);
const LazyInboxView = lazyNamed(
  () => import("../features/inbox/InboxView.tsx"),
  "InboxView",
);
export const LazyTrashPage = lazyNamed(() => import("../pages/TrashPage.tsx"), "TrashPage");
export const LazySettingsPage = lazyNamed(
  () => import("../pages/SettingsPage.tsx"),
  "SettingsPage",
);
export const LazyInviteAcceptPage = lazyNamed(
  () => import("../pages/InviteAcceptPage.tsx"),
  "InviteAcceptPage",
);
export const LazyPublicSharePage = lazyNamed(
  () => import("../pages/PublicSharePage.tsx"),
  "PublicSharePage",
);
export const LazyPublicSitePage = lazyNamed(
  () => import("../pages/PublicSitePage.tsx"),
  "PublicSitePage",
);
const LazyGraphPage = lazyNamed(() => import("../pages/GraphPage.tsx"), "GraphPage");
export const LazyClipperPairPage = lazyNamed(
  () => import("../pages/ClipperPairPage.tsx"),
  "ClipperPairPage",
);
export const LazyQuickCapturePage = lazyNamed(
  () => import("../pages/QuickCapturePage.tsx"),
  "QuickCapturePage",
);

function buildPatchedSearch<
  TUrlState extends object,
  TPatch extends object,
>(urlState: TUrlState | undefined, patch: TPatch): TUrlState & TPatch {
  return { ...urlState, ...patch } as TUrlState & TPatch;
}

export function DailyRouteView({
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

type LibraryRouteUrlPatch = Partial<LibraryViewUrlState> & {
  readonly viewId?: SavedViewId | undefined;
};

type LibrarySearchBaseline = LibrarySearchParams & {
  readonly kind?: DocumentKind | "all" | undefined;
};

function mergeLibrarySearchPatch(
  prevSearch: LibrarySearchBaseline | undefined,
  patch: LibraryRouteUrlPatch,
): LibrarySearchParams {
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
  const nextSort = pick<LibraryViewUrlState["sort"]>("sort");
  const nextDir = pick<LibraryViewUrlState["dir"]>("dir");
  const nextQ = pick<string>("q");
  const nextDoc = pick<LibraryViewUrlState["doc"]>("doc");
  const nextSurface = pick<LibraryViewUrlState["surface"]>("surface");
  const nextHlStatus = pick<LibraryViewUrlState["hlStatus"]>("hlStatus");
  const nextHlColor = pick<LibraryViewUrlState["hlColor"]>("hlColor");

  return {
    ...(nextTag ? { tag: nextTag } : {}),
    ...(nextFilter ? { filter: nextFilter } : {}),
    ...(nextSpaceId ? { spaceId: nextSpaceId } : {}),
    ...(nextPinnedOnly ? { pinnedOnly: true } : {}),
    ...(nextUnreadOnly ? { unreadOnly: true } : {}),
    ...(nextViewId ? { viewId: nextViewId } : {}),
    ...(nextView ? { view: nextView } : {}),
    ...(nextSort ? { sort: nextSort } : {}),
    ...(nextDir ? { dir: nextDir } : {}),
    ...(nextQ ? { q: nextQ } : {}),
    ...(nextDoc ? { doc: nextDoc } : {}),
    ...(nextKind ? { kind: nextKind } : {}),
    ...(nextSurface && nextSurface !== "documents" ? { surface: nextSurface } : {}),
    ...(nextHlStatus && nextHlStatus !== "all" ? { hlStatus: nextHlStatus } : {}),
    ...(nextHlColor ? { hlColor: nextHlColor } : {}),
  };
}

export function LibraryRouteView(props: DocumentListViewProps): React.ReactElement {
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
              ...(spacePrev.tab && spacePrev.tab !== "docs" ? { tab: spacePrev.tab } : {}),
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

export function TasksRouteView({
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

export function SpaceHubRouteView({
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
            ...(nextTab === "docs" ? {} : { tab: nextTab }),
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

function buildThreadsRouteSearch(
  prev: ThreadsViewUrlState | undefined,
  patch: Partial<ThreadsViewUrlState>,
) {
  const merged = buildPatchedSearch(prev, patch);
  return {
    ...(merged.mode ? { mode: merged.mode } : {}),
    ...(merged.host ? { host: merged.host } : {}),
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.selectedId ? { selectedId: merged.selectedId } : {}),
    ...(merged.askView && merged.askView !== "all" ? { askView: merged.askView } : {}),
  };
}

export function ThreadsRouteView({
  urlState,
}: {
  readonly urlState?: ThreadsViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<ThreadsViewUrlState>) => {
      void navigate({
        to: "/threads",
        search: (prev) => buildThreadsRouteSearch(prev as ThreadsViewUrlState, patch),
        replace: true,
      });
    },
    [navigate],
  );
  return <LazyThreadsView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

function buildProjectsRouteSearch(
  prev: ProjectsViewUrlState | undefined,
  patch: Partial<ProjectsViewUrlState>,
) {
  const merged = buildPatchedSearch(prev, patch);
  return {
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.space ? { space: merged.space } : {}),
    ...(merged.status ? { status: merged.status } : {}),
    ...(merged.archived ? { archived: true } : {}),
  };
}

export function ProjectsRouteView({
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

function buildGraphRouteSearch(
  prev: GraphSearchParams | undefined,
  patch: Partial<GraphSearchParams>,
): GraphSearchParams {
  const merged = buildPatchedSearch(prev, patch);
  return {
    ...(merged.spaceId ? { spaceId: merged.spaceId } : {}),
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.kind ? { kind: merged.kind } : {}),
    ...(merged.tag ? { tag: merged.tag } : {}),
    ...(merged.semantic ? { semantic: true } : {}),
    ...(merged.isolated ? { isolated: true } : {}),
    ...(merged.selectedNodeId ? { selectedNodeId: merged.selectedNodeId } : {}),
  };
}

export function GraphRouteView({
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

function buildInboxRouteSearch(
  prev: InboxSearchParams | undefined,
  patch: Partial<InboxViewUrlState>,
  shareTarget?: ShareTargetParams,
): InboxSearchParams {
  const merged = {
    ...(shareTarget?.title ? { title: shareTarget.title } : {}),
    ...(shareTarget?.text ? { text: shareTarget.text } : {}),
    ...(shareTarget?.url ? { url: shareTarget.url } : {}),
    ...prev,
    ...patch,
  };
  return {
    ...(merged.title ? { title: merged.title } : {}),
    ...(merged.text ? { text: merged.text } : {}),
    ...(merged.url ? { url: merged.url } : {}),
    ...(merged.tab ? { tab: merged.tab } : {}),
    ...(merged.q ? { q: merged.q } : {}),
    ...(merged.item ? { item: merged.item } : {}),
    ...(merged.filter ? { filter: merged.filter } : {}),
  };
}

export function InboxRouteView({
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
