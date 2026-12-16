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
  component: function PublicShareRouteComponent() {
    const { token } = publicShareRoute.useParams();
    return <LazyPublicSharePage token={token} />;
  },
});

const publicSiteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: function PublicSiteRouteComponent() {
    const { slug } = publicSiteRoute.useParams();
    return <LazyPublicSitePage slug={slug} />;
  },
});

const publicSiteDocRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/site/$slug/$docSlug",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: function PublicSiteDocRouteComponent() {
    const { slug, docSlug } = publicSiteDocRoute.useParams();
    return <LazyPublicSitePage docSlug={docSlug} slug={slug} />;
  },
});

const clipperPairRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/clipper/pair",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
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
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  validateSearch: (search: Record<string, unknown>): QuickCaptureSearchParams =>
    quickCaptureSearchSchema.parse(search),
  component: function QuickCaptureRouteComponent() {
    const { chromeless } = quickCaptureRoute.useSearch();
    return <LazyQuickCapturePage chromeless={chromeless} />;
  },
});

const inviteAcceptRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite/$token",
  staticData: PUBLIC_ROUTE_STATIC_DATA,
  component: function InviteAcceptRouteComponent() {
    const { token } = inviteAcceptRoute.useParams();
    return <LazyInviteAcceptPage token={token} />;
  },
});

export const publicRoutes = [
  publicShareRoute,
  publicSiteRoute,
  publicSiteDocRoute,
  clipperPairRoute,
  quickCaptureRoute,
  inviteAcceptRoute,
] as const;
