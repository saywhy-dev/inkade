import { asProjectId, asSpaceId, ID_PREFIXES, isPrefixedId, isValidDailyDate } from "@inkade/core";
import { createRoute, createRouter, Navigate, useSearch, type StaticDataRouteOption } from "@tanstack/react-router";
import { InvalidDailyDateView } from "./features/daily/InvalidDailyDateView.tsx";
import { spaceSearchSchema, type SpaceSearchParams } from "./features/spaces/space-search.ts";
import type { WorkspaceTabTitleKey } from "./features/shell/route-meta.ts";
import {
  dailySearchSchema,
  type DailySearchParams,
  graphSearchSchema,
  type GraphSearchParams,
  projectsSearchSchema,
  type ProjectsSearchParams,
  projectDetailSearchSchema,
  type ProjectDetailSearchParams,
  type ProjectDetailTab,
  docDetailSearchSchema,
  type DocDetailSearchParams,
  docNewSearchSchema,
  type DocNewSearchParams,
  inboxSearchSchema,
  type InboxSearchParams,
  librarySearchSchema,
  type LibrarySearchParams,
  searchRedirectSchema,
  type SearchRedirectParams,
  tasksSearchSchema,
  type TasksSearchParams,
  withWorkspaceOverlaySearch,
  workspaceOverlaySearchSchema,
  type WorkspaceOverlaySearchParams,
} from "./features/shell/route-search.ts";
import { useUserPreferences } from "./features/shell/preferences-store.ts";
import type { WorkspaceTabRouteKind } from "./features/shell/workspace-tabs-store.ts";
import { getAppBasePath } from "@inkade/editor/base-path";
import { recordHomeView, resolveDefaultHomeRoute } from "./lib/send-key.ts";
import { NotFoundPage } from "./pages/NotFoundPage.tsx";
import { publicRoutes } from "./router/public-routes.tsx";
import { rootRoute } from "./router/root-route.tsx";
import { InkadeRouteErrorFallback } from "./router/RouteErrorFallback.tsx";
import {
  preloadDailyRoute,
  preloadDocumentRoute,
  preloadInboxRoute,
  preloadLibraryRoute,
  preloadProjectDetailRoute,
  preloadProjectsRoute,
  preloadSpaceRoute,
  preloadTasksRoute,
} from "./router/route-preload.ts";
import {
  DailyRouteView,
  GraphRouteView,
  InboxRouteView,
  LazyDocumentWorkspaceHost,
  LazyProjectDetailView,
  LazyTrashPage,
  LibraryRouteView,
  ProjectsRouteView,
  SpaceHubRouteView,
  TasksRouteView,
  withRoutePreload,
} from "./router/route-views.tsx";
import { DEFAULT_WEB_ROUTER_CONTEXT } from "./router/router-context.ts";
import { settingsAndMobileRoutes } from "./router/settings-and-mobile-routes.tsx";

function workspaceStaticData(
  tabKind: WorkspaceTabRouteKind,
  tabTitleKey: WorkspaceTabTitleKey,
  overrides: Partial<StaticDataRouteOption> = {},
): StaticDataRouteOption {
  return {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector"],
    tabKind,
    tabTitleKey,
    ...overrides,
  };
}

const DAILY_STATIC_DATA = workspaceStaticData("daily", "tabs.daily", {
  rightRailCapabilities: ["focus", "inspector"],
});

// `replace` keeps `/` out of the history stack: a PWA cold start lands on `start_url: "./"`, and a
// push would pin the system Back gesture on the landing view forever.
// The landing view honors `preferences.layout.defaultHomeView` (`last` replays the last main view).
export function IndexRouteRedirect(): React.ReactElement {
  const { preferences } = useUserPreferences();
  const target = resolveDefaultHomeRoute(preferences.layout.defaultHomeView);
  const searchResult = workspaceOverlaySearchSchema.safeParse(useSearch({ strict: false }));
  const peek = searchResult.success ? searchResult.data.peek : undefined;
  return <Navigate replace {...(peek ? { search: { peek } } : {})} to={target} />;
}

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  staticData: DAILY_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): WorkspaceOverlaySearchParams =>
    workspaceOverlaySearchSchema.parse(search),
  component: IndexRouteRedirect,
});

const dailyIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daily",
  staticData: DAILY_STATIC_DATA,
  validateSearch: (
    search: Record<string, unknown>,
  ): DailySearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(dailySearchSchema).parse(search),
  loader: ({ context, location }) =>
    preloadDailyRoute(context, { searchStr: location.searchStr }),
  component: withRoutePreload(
    function DailyIndexRouteComponent() {
      const { view } = dailyIndexRoute.useSearch();
      return <DailyRouteView urlState={{ view }} />;
    },
    DailyRouteView,
  ),
});

const dailyDateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daily/$date",
  staticData: DAILY_STATIC_DATA,
  validateSearch: (
    search: Record<string, unknown>,
  ): DailySearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(dailySearchSchema).parse(search),
  loader: ({ context, params }) => preloadDailyRoute(context, { date: params.date }),
  component: withRoutePreload(
    function DailyDateRouteComponent() {
      const { date } = dailyDateRoute.useParams();
      const { nodeId, view } = dailyDateRoute.useSearch();
      // Reject impossible calendar dates before mounting the daily workspace so an invalid
      // `/daily/$date` URL never fires a retry storm of guaranteed-400 API requests.
      if (!isValidDailyDate(date)) return <InvalidDailyDateView date={date} />;
      return <DailyRouteView date={date} focusNodeId={nodeId} urlState={{ view }} />;
    },
    DailyRouteView,
  ),
});

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  staticData: workspaceStaticData("tasks", "tabs.tasks"),
  validateSearch: (
    search: Record<string, unknown>,
  ): TasksSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(tasksSearchSchema).parse(search),
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => preloadTasksRoute(context, deps),
  component: withRoutePreload(
    function TasksRouteComponent() {
      const urlState = tasksRoute.useSearch();
      return <TasksRouteView urlState={urlState} />;
    },
    TasksRouteView,
  ),
});

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  staticData: workspaceStaticData("projects", "nav.projects"),
  validateSearch: (
    search: Record<string, unknown>,
  ): ProjectsSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(projectsSearchSchema).parse(search),
  loader: ({ context }) => preloadProjectsRoute(context),
  component: withRoutePreload(
    function ProjectsRouteComponent() {
      const urlState = projectsRoute.useSearch();
      return <ProjectsRouteView urlState={urlState} />;
    },
    ProjectsRouteView,
  ),
});

const projectDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects/$projectId",
  staticData: workspaceStaticData("projects", "nav.projects"),
  // Project campaign homes embed the first-class Tasks workspace and a dedicated Overview tab.
  validateSearch: (
    search: Record<string, unknown>,
  ): ProjectDetailSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(projectDetailSearchSchema).parse(search),
  loader: ({ context, params }) => preloadProjectDetailRoute(context, params.projectId),
  component: withRoutePreload(
    function ProjectDetailRouteComponent() {
      const { projectId } = projectDetailRoute.useParams();
      const search = projectDetailRoute.useSearch();
      const navigate = projectDetailRoute.useNavigate();
      if (!isPrefixedId(ID_PREFIXES.project, projectId)) return <Navigate replace to="/projects" />;
      return (
        <LazyProjectDetailView
          onTabChange={(nextTab: ProjectDetailTab) => {
            void navigate({
              params: { projectId },
              replace: true,
              search: (prev) => ({
                ...prev,
                ...(nextTab === "tasks" ? { tab: undefined } : { tab: nextTab }),
              }),
              to: "/projects/$projectId",
            });
          }}
          onTaskUrlStateChange={(patch) => {
            void navigate({
              params: { projectId },
              replace: true,
              search: (prev) => ({ ...prev, ...patch }),
              to: "/projects/$projectId",
            });
          }}
          projectId={asProjectId(projectId)}
          tab={search.tab}
          taskUrlState={search}
        />
      );
    },
    LazyProjectDetailView,
  ),
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  staticData: workspaceStaticData("inbox", "tabs.inbox"),
  validateSearch: (
    search: Record<string, unknown>,
  ): InboxSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(inboxSearchSchema).parse(search),
  loader: ({ context }) => preloadInboxRoute(context),
  component: withRoutePreload(
    function InboxRouteComponent() {
      const { title, text, url, tab, q, item, filter, unreadOnly } = inboxRoute.useSearch();
      const hasShareTarget = Boolean(title || text || url);
      return (
        <InboxRouteView
          initialItemId={item}
          initialQuery={q}
          initialTab={tab}
          shareTarget={hasShareTarget ? { title, text, url } : undefined}
          urlState={{ tab, q, item, filter, unreadOnly }}
        />
      );
    },
    InboxRouteView,
  ),
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  staticData: workspaceStaticData("library", "tabs.library"),
  validateSearch: (
    search: Record<string, unknown>,
  ): LibrarySearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(librarySearchSchema).parse(search),
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => preloadLibraryRoute(context, deps),
  component: withRoutePreload(
    function LibraryRouteComponent() {
      const {
        tag,
        spaceId,
        kind,
        pinnedOnly,
        unreadOnly,
        filter,
        viewId,
        view,
        boardGroup,
        sort,
        dir,
        q,
        doc,
        surface,
        hlStatus,
        hlColor,
      } = libraryRoute.useSearch();
      return (
        <LibraryRouteView
          activeViewId={viewId}
          urlState={{ view, boardGroup, sort, dir, kind, tag, spaceId, pinnedOnly, unreadOnly, filter, q, doc, surface, hlStatus, hlColor }}
        />
      );
    },
    LibraryRouteView,
  ),
});

const spaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/spaces/$spaceId",
  staticData: workspaceStaticData("library", "tabs.library"),
  validateSearch: (
    search: Record<string, unknown>,
  ): SpaceSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(spaceSearchSchema).parse(search),
  loaderDeps: ({ search }) => search,
  loader: ({ context, params, deps }) => preloadSpaceRoute(context, params.spaceId, deps),
  component: withRoutePreload(
    function SpaceRouteComponent() {
      const { spaceId } = spaceRoute.useParams();
      if (!isPrefixedId(ID_PREFIXES.space, spaceId)) return <Navigate replace to="/library" />;
      const { tab, tag, kind, pinnedOnly, unreadOnly, filter, viewId, view, boardGroup, sort, dir, q, doc, surface, hlStatus, hlColor } =
        spaceRoute.useSearch();
      return (
        <SpaceHubRouteView
          activeViewId={viewId}
          spaceId={asSpaceId(spaceId)}
          tab={tab}
          urlState={{ view, boardGroup, sort, dir, kind, tag, pinnedOnly, unreadOnly, filter, q, doc, surface, hlStatus, hlColor }}
        />
      );
    },
    SpaceHubRouteView,
  ),
});

const docsLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["toc", "inspector"],
  },
  component: LazyDocumentWorkspaceHost,
});

const docsIndexRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "/",
  validateSearch: (search: Record<string, unknown>): WorkspaceOverlaySearchParams =>
    workspaceOverlaySearchSchema.parse(search),
  component: function DocsIndexRedirectComponent() {
    const { peek } = docsIndexRoute.useSearch();
    return <Navigate replace {...(peek ? { search: { peek } } : {})} to="/library" />;
  },
});

const docNewRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "new",
  staticData: workspaceStaticData("doc-new", "tabs.newDraft", {
    rightRailCapabilities: ["toc", "inspector"],
  }),
  validateSearch: (
    search: Record<string, unknown>,
  ): DocNewSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(docNewSearchSchema).parse(search),
  component: () => null,
});

const docRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "$docId",
  staticData: workspaceStaticData("doc", "tabs.untitled", {
    rightRailCapabilities: ["toc", "inspector"],
  }),
  validateSearch: (
    search: Record<string, unknown>,
  ): DocDetailSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(docDetailSearchSchema).parse(search),
  loader: ({ context, params }) => preloadDocumentRoute(context, params.docId),
  component: () => null,
});

// Legacy `inkade://ask` links (and the retired built-in Ask shell) land on the search surface.
// The library list owns document search, so `/search` hands the query straight to it.
const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/search",
  staticData: workspaceStaticData("library", "tabs.library"),
  validateSearch: (
    search: Record<string, unknown>,
  ): SearchRedirectParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(searchRedirectSchema).parse(search),
  component: function SearchRouteComponent() {
    const { q, peek } = searchRoute.useSearch();
    return (
      <Navigate
        replace
        search={{ ...(q ? { q } : {}), ...(peek ? { peek } : {}) }}
        to="/library"
      />
    );
  },
});

const graphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/graph",
  staticData: workspaceStaticData("graph", "tabs.graph", {
    hasViewHeader: false,
  }),
  validateSearch: (
    search: Record<string, unknown>,
  ): GraphSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(graphSearchSchema).parse(search),
  component: withRoutePreload(
    function GraphRouteComponent() {
      const urlState = graphRoute.useSearch();
      return <GraphRouteView urlState={urlState} />;
    },
    GraphRouteView,
  ),
});

const trashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trash",
  staticData: workspaceStaticData("other", "tabs.trash", {
    rightRailCapabilities: [],
  }),
  validateSearch: (search: Record<string, unknown>): WorkspaceOverlaySearchParams =>
    workspaceOverlaySearchSchema.parse(search),
  component: LazyTrashPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  dailyIndexRoute,
  dailyDateRoute,
  tasksRoute,
  projectsRoute,
  projectDetailRoute,
  inboxRoute,
  libraryRoute,
  spaceRoute,
  docsLayoutRoute.addChildren([docsIndexRoute, docNewRoute, docRoute]),
  searchRoute,
  graphRoute,
  trashRoute,
  ...settingsAndMobileRoutes,
  ...publicRoutes,
]);

const basepath = getAppBasePath();

export const router = createRouter({
  routeTree,
  context: DEFAULT_WEB_ROUTER_CONTEXT,
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
  defaultErrorComponent: InkadeRouteErrorFallback,
  defaultNotFoundComponent: () => <NotFoundPage />,
  ...(basepath ? { basepath } : {}),
});

// Feed `defaultHomeView: "last"` with the most recent main view (Library/Daily/Tasks/Inbox only).
// Recording is idempotent and cheap: the helper bails out for any other route.
router.subscribe("onResolved", ({ toLocation }) => {
  recordHomeView(toLocation.pathname, { basePath: basepath });
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
