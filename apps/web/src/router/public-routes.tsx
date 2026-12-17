import { createRoute, type StaticDataRouteOption } from "@tanstack/react-router";
import {
  clipperPairSearchSchema,
  type ClipperPairSearchParams,
  quickCaptureSearchSchema,
  type QuickCaptureSearchParams,
} from "../features/shell/route-search.ts";
import { rootRoute } from "./root-route.tsx";
import {
  LazyClipperPairPage,
  LazyInviteAcceptPage,
  LazyPublicSharePage,
  LazyPublicSitePage,
  LazyQuickCapturePage,
  withRoutePreload,
} from "./route-views.tsx";

const PUBLIC_ROUTE_STATIC_DATA: StaticDataRouteOption = {
  hasViewHeader: false,
  paneManaged: false,
  isPublic: true,
  rightRailCapabilities: [],
};

const publicShareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/share/$token",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function PublicShareRouteComponent() {
      const { token } = publicShareRoute.useParams();
      return <LazyPublicSharePage token={token} />;
    },
    LazyPublicSharePage,
  ),
});

const publicSiteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function PublicSiteRouteComponent() {
      const { slug } = publicSiteRoute.useParams();
      return <LazyPublicSitePage slug={slug} />;
    },
    LazyPublicSitePage,
  ),
});

const publicSiteDocRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug/$docSlug",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function PublicSiteDocRouteComponent() {
      const { slug, docSlug } = publicSiteDocRoute.useParams();
      return <LazyPublicSitePage docSlug={docSlug} slug={slug} />;
    },
    LazyPublicSitePage,
  ),
});

const clipperPairRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/clipper/pair",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): ClipperPairSearchParams =>
    clipperPairSearchSchema.parse(search),
  component: withRoutePreload(
    function ClipperPairRouteComponent() {
      const { nonce, serverUrl } = clipperPairRoute.useSearch();
      return <LazyClipperPairPage initialServerUrl={serverUrl} nonce={nonce} />;
    },
    LazyClipperPairPage,
  ),
});

const quickCaptureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/quick-capture",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): QuickCaptureSearchParams =>
    quickCaptureSearchSchema.parse(search),
  component: withRoutePreload(
    function QuickCaptureRouteComponent() {
      const { chromeless } = quickCaptureRoute.useSearch();
      return <LazyQuickCapturePage chromeless={chromeless} />;
    },
    LazyQuickCapturePage,
  ),
});

const inviteAcceptRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: withRoutePreload(
    function InviteAcceptRouteComponent() {
      const { token } = inviteAcceptRoute.useParams();
      return <LazyInviteAcceptPage token={token} />;
    },
    LazyInviteAcceptPage,
  ),
});

export const publicRoutes = [
  publicShareRoute,
  publicSiteRoute,
  publicSiteDocRoute,
  clipperPairRoute,
  quickCaptureRoute,
  inviteAcceptRoute,
] as const;
