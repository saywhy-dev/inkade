import type { DocumentKind, OutlineNodeId, SavedViewId, SpaceId } from "@inkade/core";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback } from "react";
import type { DailyViewUrlState } from "../features/daily/DailyOutlineView.tsx";
import type { InboxViewUrlState, ShareTargetParams } from "../features/inbox/InboxView.tsx";
import type {
  DocumentListViewProps,
  LibraryViewUrlState,
} from "../features/library/DocumentListView.tsx";
import type { LibrarySearchParams } from "../features/shell/route-search.ts";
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
export const LazyProjectsView = lazyNamed(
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
export const LazyAskPage = lazyNamed(() => import("../pages/AskPage.tsx"), "AskPage");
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
export const LazyGraphPage = lazyNamed(() => import("../pages/GraphPage.tsx"), "GraphPage");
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
          search: { ...(focusNodeId ? { nodeId: focusNodeId } : {}), ...urlState, ...patch },
          replace: true,
        });
        return;
      }
      void navigate({ to: "/daily", search: { ...urlState, ...patch }, replace: true });
    },
    [date, focusNodeId, navigate, urlState],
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

function mergeLibrarySearchPatch(
  props: DocumentListViewProps,
  patch: LibraryRouteUrlPatch,
): LibrarySearchParams {
  const nextKind: DocumentKind | undefined =
    "kind" in patch
      ? patch.kind === "all"
        ? undefined
        : patch.kind
      : (props.urlState?.kind === "all" ? undefined : props.urlState?.kind) ?? props.initialKind;
  const pick = <T,>(k: keyof LibraryRouteUrlPatch, fallback: T) =>
    (k in patch ? patch[k] : fallback) as T;
  const nextPinnedOnly = pick("pinnedOnly", props.urlState?.pinnedOnly ?? props.initialPinnedOnly)
    ? true
    : undefined;
  const nextUnreadOnly = pick("unreadOnly", props.urlState?.unreadOnly ?? props.initialUnreadOnly)
    ? true
    : undefined;
  const nextTag = pick("tag", props.urlState?.tag ?? props.initialTag);
  const nextSpaceId = pick("spaceId", props.urlState?.spaceId ?? props.initialSpaceId);
  const nextFilter = pick("filter", props.urlState?.filter);
  const nextViewId = pick("viewId", props.urlState?.viewId ?? props.activeViewId);
  const nextView = pick("view", props.urlState?.view);
  const nextSort = pick("sort", props.urlState?.sort);
  const nextDir = pick("dir", props.urlState?.dir);
  const nextQ = pick("q", props.urlState?.q);
  const nextDoc = pick("doc", props.urlState?.doc);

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
  };
}

export function LibraryRouteView(props: DocumentListViewProps): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: LibraryRouteUrlPatch) => {
      const mergedSearch = mergeLibrarySearchPatch(props, patch);
      if (props.spaceId) {
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: props.spaceId },
          search: mergedSearch,
          replace: true,
        });
        return;
      }
      void navigate({ to: "/library", search: mergedSearch, replace: true });
    },
    [navigate, props],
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
      void navigate({ to: "/tasks", search: buildPatchedSearch(urlState, patch), replace: true });
    },
    [navigate, onUrlStateChange, urlState],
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
      const baseSearch = mergeLibrarySearchPatch({ spaceId, activeViewId, urlState }, {});
      const nextSearch: SpaceSearchParams = {
        ...baseSearch,
        ...(nextTab === "docs" ? {} : { tab: nextTab }),
      };
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId },
        search: nextSearch,
        replace: true,
      });
    },
    [activeViewId, navigate, spaceId, urlState],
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

export function ThreadsRouteView({
  urlState,
}: {
  readonly urlState?: ThreadsViewUrlState | undefined;
}): React.ReactElement {
  const navigate = useNavigate();
  const handleUrlStateChange = useCallback(
    (patch: Partial<ThreadsViewUrlState>) => {
      void navigate({ to: "/threads", search: buildPatchedSearch(urlState, patch), replace: true });
    },
    [navigate, urlState],
  );
  return <LazyThreadsView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

function buildInboxRouteSearch(
  urlState: InboxViewUrlState | undefined,
  patch: Partial<InboxViewUrlState>,
  shareTarget?: ShareTargetParams,
) {
  const merged = {
    ...(shareTarget?.title ? { title: shareTarget.title } : {}),
    ...(shareTarget?.text ? { text: shareTarget.text } : {}),
    ...(shareTarget?.url ? { url: shareTarget.url } : {}),
    ...urlState,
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
        search: buildInboxRouteSearch(urlState, patch, shareTarget),
        replace: true,
      });
    },
    [navigate, shareTarget, urlState],
  );
  const handleClearShareTarget = useCallback(() => {
    void navigate({ to: "/inbox", search: buildInboxRouteSearch(urlState, {}), replace: true });
  }, [navigate, urlState]);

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
