import { createRoute, Navigate, type StaticDataRouteOption } from "@tanstack/react-router";
import { settingsSearchSchema, type SettingsSearchParams } from "../features/shell/route-search.ts";
import { resolveSettingsSection } from "../pages/settings/types.ts";
import { lazyNamed } from "./lazy-named.ts";
import { rootRoute } from "./root-route.tsx";
import { LazySettingsPage } from "./route-views.tsx";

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
  () => import("@inkade/editor-host"),
  "MobileEditorCanvasPage",
);

const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  component: () => <Navigate params={{ section: "integrations" }} replace to="/settings/$section" />,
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
  validateSearch: (search: Record<string, unknown>): SettingsSearchParams =>
    settingsSearchSchema.parse(search),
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

export const settingsAndMobileRoutes = [
  connectRoute,
  settingsRoute,
  settingsSectionRoute,
  mobileEditorPreloadRoute,
  mobileEditorDocRoute,
] as const;
