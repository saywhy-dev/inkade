import { asSpaceId, ID_PREFIXES, isPrefixedId, isValidDailyDate } from "@inkade/core";
import { createRoute, createRouter, Navigate, type StaticDataRouteOption } from "@tanstack/react-router";
import { InvalidDailyDateView } from "./features/daily/InvalidDailyDateView.tsx";
import { spaceSearchSchema, type SpaceSearchParams } from "./features/spaces/space-search.ts";
import type { WorkspaceTabTitleKey } from "./features/shell/route-meta.ts";
import {
  dailySearchSchema,
  type DailySearchParams,
  docDetailSearchSchema,
  type DocDetailSearchParams,
  docNewSearchSchema,
  type DocNewSearchParams,
  inboxSearchSchema,
  type InboxSearchParams,
  librarySearchSchema,
  type LibrarySearchParams,
  settingsSearchSchema,
  type SettingsSearchParams,
  tasksSearchSchema,
  type TasksSearchParams,
  threadsSearchSchema,
  type ThreadsSearchParams,
} from "./features/shell/route-search.ts";
import { useUserPreferences } from "./features/shell/preferences-store.ts";
import type { WorkspaceTabRouteKind } from "./features/shell/workspace-tabs-store.ts";
import { getAppBasePath } from "./lib/base-path.ts";
import { recordHomeView, resolveDefaultHomeRoute } from "./lib/send-key.ts";
import { NotFoundPage } from "./pages/NotFoundPage.tsx";
import { resolveSettingsSection } from "./pages/settings/types.ts";
import { lazyNamed } from "./router/lazy-named.ts";
import { publicRoutes } from "./router/public-routes.tsx";
import { rootRoute } from "./router/root-route.tsx";
import { InkadeRouteErrorFallback } from "./router/RouteErrorFallback.tsx";
import {
  DailyRouteView,
  InboxRouteView,
  LazyAskPage,
  LazyDocumentWorkspaceHost,
  LazyGraphPage,
  LazySettingsPage,
  LazyTrashPage,
  LibraryRouteView,
  SpaceHubRouteView,
  TasksRouteView,
  ThreadsRouteView,
} from "./router/route-views.tsx";

const SETTINGS_ROUTE_STATIC_DATA: StaticDataRouteOption = {
  hasViewHeader: false,
  paneManaged: false,
  isSettings: true,
  rightRailCapabilities: [],
  tabKind: "settings",
  tabTitleKey: "tabs.settings",
};

const MOBILE_EDITOR_ROUTE_STATIC_DATA: StaticDataRouteOption = {
  hasViewHeader: false,
  paneManaged: false,
  isPublic: true,
  rightRailCapabilities: [],
};

const LazyMobileEditorCanvasPage = lazyNamed(
  () => import("./features/mobile-editor/MobileEditorCanvasPage.tsx"),
  "MobileEditorCanvasPage",
);

function workspaceStaticData(
  tabKind: WorkspaceTabRouteKind,
  tabTitleKey: WorkspaceTabTitleKey,
  overrides: Partial<StaticDataRouteOption> = {},
): StaticDataRouteOption {
  return {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind,
    tabTitleKey,
    ...overrides,
  };
}

const DAILY_STATIC_DATA = workspaceStaticData("daily", "tabs.daily", {
  rightRailCapabilities: ["focus", "inspector", "ask"],
});

// `replace` keeps `/` out of the history stack: a PWA cold start lands on `start_url: "./"`, and a
// push would pin the system Back gesture on the landing view forever.
// The landing view honors `preferences.layout.defaultHomeView` (`last` replays the last main view).
export function IndexRouteRedirect(): React.ReactElement {
  const { preferences } = useUserPreferences();
  const target = resolveDefaultHomeRoute(preferences.layout.defaultHomeView);
  return <Navigate replace to={target} />;
}

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  staticData: DAILY_STATIC_DATA,
  component: IndexRouteRedirect,
});

const dailyIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daily",
  staticData: DAILY_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): DailySearchParams =>
    dailySearchSchema.parse(search),
  component: function DailyIndexRouteComponent() {
    const { view, kanbanGroup } = dailyIndexRoute.useSearch();
    return <DailyRouteView urlState={{ view, kanbanGroup }} />;
  },
});

const dailyDateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daily/$date",
  staticData: DAILY_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): DailySearchParams =>
    dailySearchSchema.parse(search),
  component: function DailyDateRouteComponent() {
    const { date } = dailyDateRoute.useParams();
    const { nodeId, view, kanbanGroup } = dailyDateRoute.useSearch();
    // Reject impossible calendar dates before mounting the daily workspace so an invalid
    // `/daily/$date` URL never fires a retry storm of guaranteed-400 API requests.
    if (!isValidDailyDate(date)) return <InvalidDailyDateView date={date} />;
    return <DailyRouteView date={date} focusNodeId={nodeId} urlState={{ view, kanbanGroup }} />;
  },
});

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  staticData: workspaceStaticData("tasks", "tabs.tasks"),
  validateSearch: (search: Record<string, unknown>): TasksSearchParams =>
    tasksSearchSchema.parse(search),
  component: function TasksRouteComponent() {
    const urlState = tasksRoute.useSearch();
    return <TasksRouteView urlState={urlState} />;
  },
});

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  staticData: workspaceStaticData("inbox", "tabs.inbox"),
  validateSearch: (search: Record<string, unknown>): InboxSearchParams =>
    inboxSearchSchema.parse(search),
  component: function InboxRouteComponent() {
    const { title, text, url, tab, q, item, filter } = inboxRoute.useSearch();
    const hasShareTarget = Boolean(title || text || url);
    return (
      <InboxRouteView
        initialItemId={item}
        initialQuery={q}
        initialTab={tab}
        shareTarget={hasShareTarget ? { title, text, url } : undefined}
        urlState={{ tab, q, item, filter }}
      />
    );
  },
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  staticData: workspaceStaticData("library", "tabs.library"),
  validateSearch: (search: Record<string, unknown>): LibrarySearchParams =>
    librarySearchSchema.parse(search),
  component: function LibraryRouteComponent() {
    const {
      tag,
      spaceId,
      kind,
      pinnedOnly,
      unreadOnly,
      filter,
      viewId,
      view,
      sort,
      dir,
      q,
      doc,
    } = libraryRoute.useSearch();
    return (
      <LibraryRouteView
        activeViewId={viewId}
        urlState={{ view, sort, dir, kind, tag, spaceId, pinnedOnly, unreadOnly, filter, q, doc }}
      />
    );
  },
});

const spaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/spaces/$spaceId",
  staticData: workspaceStaticData("library", "tabs.library"),
  validateSearch: (search: Record<string, unknown>): SpaceSearchParams => spaceSearchSchema.parse(search),
  component: function SpaceRouteComponent() {
    const { spaceId } = spaceRoute.useParams();
    if (!isPrefixedId(ID_PREFIXES.space, spaceId)) return <Navigate replace to="/library" />;
    const { tab, tag, kind, pinnedOnly, unreadOnly, filter, viewId, view, sort, dir, q, doc } =
      spaceRoute.useSearch();
    return (
      <SpaceHubRouteView
        activeViewId={viewId}
        spaceId={asSpaceId(spaceId)}
        tab={tab}
        urlState={{ view, sort, dir, kind, tag, pinnedOnly, unreadOnly, filter, q, doc }}
      />
    );
  },
});

const docsLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/docs",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["toc", "inspector", "ask"],
  },
  component: () => <LazyDocumentWorkspaceHost />,
});

const docsIndexRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "/",
  component: () => <Navigate to="/library" replace />,
});

const docNewRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "new",
  staticData: workspaceStaticData("doc-new", "tabs.newDraft", {
    rightRailCapabilities: ["toc", "inspector", "ask"],
  }),
  validateSearch: (search: Record<string, unknown>): DocNewSearchParams =>
    docNewSearchSchema.parse(search),
  component: () => null,
});

const docRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "$docId",
  staticData: workspaceStaticData("doc", "tabs.untitled", {
    rightRailCapabilities: ["toc", "inspector", "ask"],
  }),
  validateSearch: (search: Record<string, unknown>): DocDetailSearchParams =>
    docDetailSearchSchema.parse(search),
  component: () => null,
});

const askRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ask",
  staticData: workspaceStaticData("ask", "tabs.ask", {
    hasViewHeader: false,
    rightRailCapabilities: ["ask"],
  }),
  component: () => <LazyAskPage />,
});

const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  component: () => <Navigate params={{ section: "integrations" }} replace to="/settings/$section" />,
});

const graphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/graph",
  staticData: workspaceStaticData("graph", "tabs.graph", {
    hasViewHeader: false,
  }),
  component: () => <LazyGraphPage />,
});

const threadsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/threads",
  staticData: workspaceStaticData("threads", "tabs.threads"),
  validateSearch: (search: Record<string, unknown>): ThreadsSearchParams =>
    threadsSearchSchema.parse(search),
  component: function ThreadsRouteComponent() {
    const urlState = threadsRoute.useSearch();
    return <ThreadsRouteView urlState={urlState} />;
  },
});

const trashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trash",
  staticData: workspaceStaticData("other", "tabs.untitled", {
    rightRailCapabilities: ["ask"],
  }),
  component: () => <LazyTrashPage />,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): SettingsSearchParams =>
    settingsSearchSchema.parse(search),
  component: function SettingsIndexRouteComponent() {
    const { section } = settingsRoute.useSearch();
    return (
      <Navigate
        params={{ section: resolveSettingsSection(section) }}
        replace
        to="/settings/$section"
      />
    );
  },
});

const settingsSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/$section",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  component: function SettingsSectionRouteComponent() {
    const { section } = settingsSectionRoute.useParams();
    const resolved = resolveSettingsSection(section);
    if (section !== resolved) {
      return <Navigate params={{ section: resolved }} replace to="/settings/$section" />;
    }
    return <LazySettingsPage section={resolved} />;
  },
});

const mobileEditorPreloadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mobile-editor/preload",
  staticData: MOBILE_EDITOR_ROUTE_STATIC_DATA,
  component: function MobileEditorPreloadRouteComponent() {
    return <LazyMobileEditorCanvasPage docId="__preload__" />;
  },
});

const mobileEditorDocRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mobile-editor/$docId",
  staticData: MOBILE_EDITOR_ROUTE_STATIC_DATA,
  component: function MobileEditorDocRouteComponent() {
    const { docId } = mobileEditorDocRoute.useParams();
    return <LazyMobileEditorCanvasPage docId={docId} />;
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  dailyIndexRoute,
  dailyDateRoute,
  tasksRoute,
  inboxRoute,
  libraryRoute,
  spaceRoute,
  docsLayoutRoute.addChildren([docsIndexRoute, docNewRoute, docRoute]),
  threadsRoute,
  askRoute,
  graphRoute,
  connectRoute,
  trashRoute,
  settingsRoute,
  settingsSectionRoute,
  mobileEditorPreloadRoute,
  mobileEditorDocRoute,
  ...publicRoutes,
]);

const basepath = getAppBasePath();

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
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
