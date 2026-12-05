import {
  asSpaceId,
  type OutlineNodeId,
  type SavedViewId,
  type SpaceId,
} from "@inkade/core";
import {
  clipperPairSearchSchema,
  type ClipperPairSearchParams,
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
  quickCaptureSearchSchema,
  type QuickCaptureSearchParams,
  settingsSearchSchema,
  type SettingsSearchParams,
  tasksSearchSchema,
  type TasksSearchParams,
  threadsSearchSchema,
  type ThreadsSearchParams,
} from "./features/shell/route-search.ts";
import type { DailyViewUrlState } from "./features/daily/DailyOutlineView.tsx";
import type { DocumentListViewProps, LibraryViewUrlState } from "./features/library/DocumentListView.tsx";
import type { InboxViewUrlState, ShareTargetParams } from "./features/inbox/InboxView.tsx";
import type { TasksViewUrlState } from "./features/tasks/TasksView.tsx";
import type { ThreadsViewUrlState } from "./features/threads/ThreadsView.tsx";
import {
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
  Navigate,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import type React from "react";
import { lazy, Suspense, useCallback } from "react";
import { AppShell } from "./components/AppShell.tsx";
import { AuthGate } from "./components/AuthGate.tsx";
import { RouteContentFallback } from "./components/RouteContentFallback.tsx";
import type {} from "./features/shell/route-meta.ts";
import { getAppBasePath } from "./lib/base-path.ts";
import { resolveSettingsSection } from "./pages/settings/types.ts";

function lazyNamed<TModule extends Record<string, unknown>, TKey extends keyof TModule>(
  importer: () => Promise<TModule>,
  exportName: TKey,
): React.LazyExoticComponent<
  TModule[TKey] extends React.ComponentType<infer P>
    ? React.ComponentType<P>
    : React.ComponentType<Record<string, never>>
> {
  return lazy(async () => {
    const mod = await importer();
    return {
      default: mod[exportName] as TModule[TKey] extends React.ComponentType<infer P>
        ? React.ComponentType<P>
        : React.ComponentType<Record<string, never>>,
    };
  });
}

const LazyDailyOutlineView = lazyNamed(
  () => import("./features/daily/DailyOutlineView.tsx"),
  "DailyOutlineView",
);
const LazyTasksView = lazyNamed(
  () => import("./features/tasks/TasksView.tsx"),
  "TasksView",
);
const LazyDocumentListView = lazyNamed(
  () => import("./features/library/DocumentListView.tsx"),
  "DocumentListView",
);
const LazyDocumentWorkspaceHost = lazyNamed(
  () => import("./features/docs/DocumentWorkspaceHost.tsx"),
  "DocumentWorkspaceHost",
);
const LazyThreadsView = lazyNamed(
  () => import("./features/threads/ThreadsView.tsx"),
  "ThreadsView",
);
const LazyAskPage = lazyNamed(() => import("./pages/AskPage.tsx"), "AskPage");
const LazyConnectAiPage = lazyNamed(
  () => import("./pages/ConnectAiPage.tsx"),
  "ConnectAiPage",
);
const LazyInboxView = lazyNamed(() => import("./features/inbox/InboxView.tsx"), "InboxView");
const LazyTrashPage = lazyNamed(() => import("./pages/TrashPage.tsx"), "TrashPage");
const LazySettingsPage = lazyNamed(
  () => import("./pages/SettingsPage.tsx"),
  "SettingsPage",
);
const LazyPublicSharePage = lazyNamed(
  () => import("./pages/PublicSharePage.tsx"),
  "PublicSharePage",
);
const LazyPublicSitePage = lazyNamed(
  () => import("./pages/PublicSitePage.tsx"),
  "PublicSitePage",
);
const LazyGraphPage = lazyNamed(
  () => import("./pages/GraphPage.tsx"),
  "GraphPage",
);
const LazyClipperPairPage = lazyNamed(
  () => import("./pages/ClipperPairPage.tsx"),
  "ClipperPairPage",
);
const LazyQuickCapturePage = lazyNamed(
  () => import("./pages/QuickCapturePage.tsx"),
  "QuickCapturePage",
);

function DailyRouteView({
  date,
  focusNodeId,
  urlState,
}: {
  readonly date?: string | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly urlState?: DailyViewUrlState | undefined;
}) {
  const navigate = useNavigate();

  const handleUrlStateChange = useCallback(
    (patch: Partial<DailyViewUrlState>) => {
      if (date) {
        void navigate({
          to: "/daily/$date",
          params: { date },
          search: {
            ...(focusNodeId ? { nodeId: focusNodeId } : {}),
            ...urlState,
            ...patch,
          },
          replace: true,
        });
        return;
      }
      void navigate({
        to: "/daily",
        search: {
          ...urlState,
          ...patch,
        },
        replace: true,
      });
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
  readonly tag?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly viewId?: SavedViewId | undefined;
};

function LibraryRouteView(props: DocumentListViewProps) {
  const navigate = useNavigate();

  const handleUrlStateChange = useCallback(
    (patch: LibraryRouteUrlPatch) => {
      const nextKind =
        "kind" in patch
          ? patch.kind === "all"
            ? undefined
            : patch.kind
          : (props.urlState?.kind === "all" ? undefined : props.urlState?.kind) ??
            props.initialKind;
      const nextTag = "tag" in patch ? patch.tag : props.initialTag;
      const nextSpaceId = "spaceId" in patch ? patch.spaceId : props.initialSpaceId;
      const nextPinnedOnly =
        "pinnedOnly" in patch
          ? patch.pinnedOnly
            ? true
            : undefined
          : props.initialPinnedOnly
            ? true
            : undefined;
      const nextUnreadOnly =
        "unreadOnly" in patch
          ? patch.unreadOnly
            ? true
            : undefined
          : props.initialUnreadOnly
            ? true
            : undefined;
      const nextViewId = "viewId" in patch ? patch.viewId : props.activeViewId;
      const nextView = "view" in patch ? patch.view : props.urlState?.view;
      const nextSort = "sort" in patch ? patch.sort : props.urlState?.sort;
      const nextDir = "dir" in patch ? patch.dir : props.urlState?.dir;
      const nextQ = "q" in patch ? patch.q : props.urlState?.q;
      const nextDoc = "doc" in patch ? patch.doc : props.urlState?.doc;

      const mergedSearch: LibrarySearchParams = {
        ...(nextTag ? { tag: nextTag } : {}),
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
      if (props.spaceId) {
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: props.spaceId },
          search: mergedSearch,
          replace: true,
        });
        return;
      }
      void navigate({
        to: "/library",
        search: mergedSearch,
        replace: true,
      });
    },
    [
      navigate,
      props.activeViewId,
      props.initialKind,
      props.initialPinnedOnly,
      props.initialSpaceId,
      props.initialTag,
      props.initialUnreadOnly,
      props.spaceId,
      props.urlState,
    ],
  );

  return <LazyDocumentListView {...props} onUrlStateChange={handleUrlStateChange} />;
}

function TasksRouteView({ urlState }: { readonly urlState?: TasksViewUrlState | undefined }) {
  const navigate = useNavigate();

  const handleUrlStateChange = useCallback(
    (patch: Partial<TasksViewUrlState>) => {
      void navigate({
        to: "/tasks",
        search: {
          ...urlState,
          ...patch,
        },
        replace: true,
      });
    },
    [navigate, urlState],
  );

  return <LazyTasksView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

function ThreadsRouteView({ urlState }: { readonly urlState?: ThreadsViewUrlState | undefined }) {
  const navigate = useNavigate();

  const handleUrlStateChange = useCallback(
    (patch: Partial<ThreadsViewUrlState>) => {
      void navigate({
        to: "/threads",
        search: {
          ...urlState,
          ...patch,
        },
        replace: true,
      });
    },
    [navigate, urlState],
  );

  return <LazyThreadsView onUrlStateChange={handleUrlStateChange} urlState={urlState} />;
}

function InboxRouteView({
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
}) {
  const navigate = useNavigate();

  const handleUrlStateChange = useCallback(
    (patch: Partial<InboxViewUrlState>) => {
      void navigate({
        to: "/inbox",
        search: {
          ...(shareTarget?.title ? { title: shareTarget.title } : {}),
          ...(shareTarget?.text ? { text: shareTarget.text } : {}),
          ...(shareTarget?.url ? { url: shareTarget.url } : {}),
          ...urlState,
          ...patch,
        },
        replace: true,
      });
    },
    [navigate, shareTarget?.text, shareTarget?.title, shareTarget?.url, urlState],
  );

  const handleClearShareTarget = useCallback(() => {
    void navigate({
      to: "/inbox",
      search: {
        ...urlState,
      },
      replace: true,
    });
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

function InkadeRouteErrorFallback({ error, reset }: ErrorComponentProps) {
  const { t } = useInkadeTranslation();
  const router = useRouter();
  const navigate = useNavigate();
  const detail = error instanceof Error ? error.message : String(error);

  return (
    <div className="flex h-full min-h-[24rem] w-full flex-1 items-center justify-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive">
            <DangerTriangleIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-base font-semibold text-foreground">{t("common.errorTitle")}</h1>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("common.errorDesc")}</p>
          </div>
        </div>
        {detail && (
          <pre className="max-h-32 overflow-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
            {detail}
          </pre>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            onClick={() => {
              void navigate({ to: "/daily" });
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("common.errorBackToday")}
          </Button>
          <Button
            onClick={() => {
              reset();
              void router.invalidate();
            }}
            size="sm"
            type="button"
            variant="default"
          >
            <RotateAnticlockwiseIcon className="size-3.5" />
            {t("common.retry")}
          </Button>
        </div>
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({
  errorComponent: InkadeRouteErrorFallback,
  component: function RootRouteComponent() {
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    if (
      pathname.startsWith("/share/") ||
      pathname.startsWith("/site/") ||
      pathname === "/quick-capture"
    ) {
      return (
        <Suspense fallback={<RouteContentFallback />}>
          <Outlet />
        </Suspense>
      );
    }
    return (
      <AuthGate>
        <AppShell />
      </AuthGate>
    );
  },
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["focus", "inspector", "ask"],
    tabKind: "daily",
    tabTitleKey: "tabs.daily",
  },
  component: () => <Navigate to="/daily" />,
});

const dailyIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daily",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["focus", "inspector", "ask"],
    tabKind: "daily",
    tabTitleKey: "tabs.daily",
  },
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
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["focus", "inspector", "ask"],
    tabKind: "daily",
    tabTitleKey: "tabs.daily",
  },
  validateSearch: (search: Record<string, unknown>): DailySearchParams =>
    dailySearchSchema.parse(search),
  component: function DailyDateRouteComponent() {
    const { date } = dailyDateRoute.useParams();
    const { nodeId, view, kanbanGroup } = dailyDateRoute.useSearch();
    return <DailyRouteView date={date} focusNodeId={nodeId} urlState={{ view, kanbanGroup }} />;
  },
});

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "tasks",
    tabTitleKey: "tabs.tasks",
  },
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
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "inbox",
    tabTitleKey: "tabs.inbox",
  },
  validateSearch: (search: Record<string, unknown>): InboxSearchParams =>
    inboxSearchSchema.parse(search),
  component: function InboxRouteComponent() {
    const { title, text, url, tab, q, item } = inboxRoute.useSearch();
    const hasShareTarget = Boolean(title || text || url);
    return (
      <InboxRouteView
        initialItemId={item}
        initialQuery={q}
        initialTab={tab}
        shareTarget={hasShareTarget ? { title, text, url } : undefined}
        urlState={{ tab, q, item }}
      />
    );
  },
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "library",
    tabTitleKey: "tabs.library",
  },
  validateSearch: (search: Record<string, unknown>): LibrarySearchParams =>
    librarySearchSchema.parse(search),
  component: function LibraryRouteComponent() {
    const { tag, spaceId, kind, pinnedOnly, unreadOnly, viewId, view, sort, dir, q, doc } =
      libraryRoute.useSearch();
    return (
      <LibraryRouteView
        activeViewId={viewId}
        initialKind={kind}
        initialPinnedOnly={pinnedOnly}
        initialSpaceId={spaceId}
        initialTag={tag}
        initialUnreadOnly={unreadOnly}
        urlState={{ view, sort, dir, kind, q, doc }}
      />
    );
  },
});

const spaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/spaces/$spaceId",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "library",
    tabTitleKey: "tabs.library",
  },
  validateSearch: (search: Record<string, unknown>): LibrarySearchParams =>
    librarySearchSchema.parse(search),
  component: function SpaceRouteComponent() {
    const { spaceId } = spaceRoute.useParams();
    const { tag, kind, pinnedOnly, unreadOnly, viewId, view, sort, dir, q, doc } =
      spaceRoute.useSearch();
    return (
      <LibraryRouteView
        activeViewId={viewId}
        initialKind={kind}
        initialPinnedOnly={pinnedOnly}
        initialTag={tag}
        initialUnreadOnly={unreadOnly}
        spaceId={asSpaceId(spaceId)}
        urlState={{ view, sort, dir, kind, q, doc }}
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
  component: function DocsLayoutRouteComponent() {
    return <LazyDocumentWorkspaceHost />;
  },
});

const docNewRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "new",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["toc", "inspector", "ask"],
    tabKind: "doc-new",
    tabTitleKey: "tabs.newDraft",
  },
  validateSearch: (search: Record<string, unknown>): DocNewSearchParams =>
    docNewSearchSchema.parse(search),
  component: () => null,
});

const docRoute = createRoute({
  getParentRoute: () => docsLayoutRoute,
  path: "$docId",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["toc", "inspector", "ask"],
    tabKind: "doc",
    tabTitleKey: "tabs.untitled",
  },
  validateSearch: (search: Record<string, unknown>): DocDetailSearchParams =>
    docDetailSearchSchema.parse(search),
  component: () => null,
});

const askRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ask",
  staticData: {
    hasViewHeader: false,
    paneManaged: true,
    rightRailCapabilities: ["ask"],
    tabKind: "ask",
    tabTitleKey: "tabs.ask",
  },
  component: () => <LazyAskPage />,
});

const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    rightRailCapabilities: ["ask"],
    tabKind: "connect-ai",
    tabTitleKey: "tabs.connectAi",
  },
  component: () => <LazyConnectAiPage />,
});

const graphRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/graph",
  staticData: {
    hasViewHeader: false,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "graph",
    tabTitleKey: "tabs.graph",
  },
  component: () => <LazyGraphPage />,
});

const threadsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/threads",
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["inspector", "ask"],
    tabKind: "threads",
    tabTitleKey: "tabs.threads",
  },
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
  staticData: {
    hasViewHeader: true,
    paneManaged: true,
    rightRailCapabilities: ["ask"],
    tabKind: "other",
    tabTitleKey: "tabs.untitled",
  },
  component: () => <LazyTrashPage />,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isSettings: true,
    rightRailCapabilities: [],
    tabKind: "settings",
    tabTitleKey: "tabs.settings",
  },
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
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isSettings: true,
    rightRailCapabilities: [],
    tabKind: "settings",
    tabTitleKey: "tabs.settings",
  },
  component: function SettingsSectionRouteComponent() {
    const { section } = settingsSectionRoute.useParams();
    const resolved = resolveSettingsSection(section);
    if (section !== resolved) {
      return <Navigate params={{ section: resolved }} replace to="/settings/$section" />;
    }
    return <LazySettingsPage section={resolved} />;
  },
});

const publicShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/share/$token",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isPublic: true,
    rightRailCapabilities: [],
  },
  component: function PublicShareRouteComponent() {
    const { token } = publicShareRoute.useParams();
    return <LazyPublicSharePage token={token} />;
  },
});

const publicSiteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isPublic: true,
    rightRailCapabilities: [],
  },
  component: function PublicSiteRouteComponent() {
    const { slug } = publicSiteRoute.useParams();
    return <LazyPublicSitePage slug={slug} />;
  },
});

const publicSiteDocRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug/$docSlug",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isPublic: true,
    rightRailCapabilities: [],
  },
  component: function PublicSiteDocRouteComponent() {
    const { slug, docSlug } = publicSiteDocRoute.useParams();
    return <LazyPublicSitePage docSlug={docSlug} slug={slug} />;
  },
});

const clipperPairRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/clipper/pair",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isPublic: true,
    rightRailCapabilities: [],
  },
  validateSearch: (search: Record<string, unknown>): ClipperPairSearchParams =>
    clipperPairSearchSchema.parse(search),
  component: function ClipperPairRouteComponent() {
    const { nonce, serverUrl } = clipperPairRoute.useSearch();
    return <LazyClipperPairPage initialServerUrl={serverUrl} nonce={nonce} />;
  },
});

const quickCaptureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/quick-capture",
  staticData: {
    hasViewHeader: false,
    paneManaged: false,
    isPublic: true,
    rightRailCapabilities: [],
  },
  validateSearch: (search: Record<string, unknown>): QuickCaptureSearchParams =>
    quickCaptureSearchSchema.parse(search),
  component: function QuickCaptureRouteComponent() {
    const { chromeless } = quickCaptureRoute.useSearch();
    return <LazyQuickCapturePage chromeless={chromeless} />;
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
  docsLayoutRoute.addChildren([docNewRoute, docRoute]),
  threadsRoute,
  askRoute,
  graphRoute,
  connectRoute,
  trashRoute,
  settingsRoute,
  settingsSectionRoute,
  publicShareRoute,
  publicSiteRoute,
  publicSiteDocRoute,
  clipperPairRoute,
  quickCaptureRoute,
]);

const basepath = getAppBasePath();

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultErrorComponent: InkadeRouteErrorFallback,
  ...(basepath ? { basepath } : {}),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
