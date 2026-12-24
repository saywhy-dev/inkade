import { createRoute, Navigate, type StaticDataRouteOption } from "@tanstack/react-router";
import {
  settingsSearchSchema,
  type SettingsSearchParams,
  withWorkspaceOverlaySearch,
  type WorkspaceOverlaySearchParams,
} from "../features/shell/route-search.ts";
import {
  isValidOrAliasedSettingsSection,
  resolveLegacySettingsSectionTarget,
  resolveSettingsSection,
} from "../pages/settings/types.ts";
import { lazyRouteNamed } from "./lazy-route-named.ts";
import { rootRoute } from "./root-route.tsx";
import { LazySettingsPage, withRoutePreload } from "./route-views.tsx";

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

const LazyMobileEditorCanvasPage = lazyRouteNamed(
  () => import("@inkade/editor-host"),
  "MobileEditorCanvasPage",
);

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  validateSearch: (
    search: Record<string, unknown>,
  ): SettingsSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(settingsSearchSchema).parse(search),
  component: function SettingsIndexRouteComponent() {
    const { section, q, peek } = settingsRoute.useSearch();
    return (
      <Navigate
        params={{ section: resolveSettingsSection(section) }}
        replace
        search={{ ...(q ? { q } : {}), ...(peek ? { peek } : {}) }}
        to="/settings/$section"
      />
    );
  },
});

const settingsSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/$section",
  staticData: SETTINGS_ROUTE_STATIC_DATA,
  validateSearch: (
    search: Record<string, unknown>,
  ): SettingsSearchParams & WorkspaceOverlaySearchParams =>
    withWorkspaceOverlaySearch(settingsSearchSchema).parse(search),
  component: withRoutePreload(
    function SettingsSectionRouteComponent() {
      const { section } = settingsSectionRoute.useParams();
      const hash = typeof window !== "undefined" ? window.location.hash : "";
      const legacyTarget = resolveLegacySettingsSectionTarget(section, hash);
      if (legacyTarget) {
        return (
          <Navigate
            params={{ section: legacyTarget }}
            replace
            search={(prev) => prev}
            to="/settings/$section"
          />
        );
      }
      if (!isValidOrAliasedSettingsSection(section)) {
        return <LazySettingsPage section={section} />;
      }
      const resolved = resolveSettingsSection(section);
      if (section !== resolved) {
        return (
          <Navigate
            params={{ section: resolved }}
            replace
            search={(prev) => prev}
            to="/settings/$section"
          />
        );
      }
      return <LazySettingsPage section={resolved} />;
    },
    LazySettingsPage,
  ),
});

const mobileEditorPreloadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mobile-editor/preload",
  staticData: MOBILE_EDITOR_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function MobileEditorPreloadRouteComponent() {
      return <LazyMobileEditorCanvasPage docId="__preload__" />;
    },
    LazyMobileEditorCanvasPage,
  ),
});

const mobileEditorDocRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mobile-editor/$docId",
  staticData: MOBILE_EDITOR_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function MobileEditorDocRouteComponent() {
      const { docId } = mobileEditorDocRoute.useParams();
      return <LazyMobileEditorCanvasPage docId={docId} />;
    },
    LazyMobileEditorCanvasPage,
  ),
});

export const settingsAndMobileRoutes = [
  settingsRoute,
  settingsSectionRoute,
  mobileEditorPreloadRoute,
  mobileEditorDocRoute,
] as const;
