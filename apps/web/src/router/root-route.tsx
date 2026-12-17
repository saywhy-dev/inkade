import {
  createRootRouteWithContext,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { Suspense } from "react";
import { AuthLoadingSkeleton } from "../components/auth/AuthLoadingSkeleton.tsx";
import { AuthGate } from "../components/AuthGate.tsx";
import { RouteContentFallback } from "../components/RouteContentFallback.tsx";
import { lazyRouteNamed } from "./lazy-route-named.ts";
import { InkadeRouteErrorFallback } from "./RouteErrorFallback.tsx";
import type { WebRouterContext } from "./router-context.ts";
import { useDocumentTitleSync } from "./useDocumentTitleSync.ts";

const LazyAuthenticatedWorkspaceRoot = lazyRouteNamed(
  () => import("./AuthenticatedWorkspaceRoot.tsx"),
  "AuthenticatedWorkspaceRoot",
);

export const rootRoute = createRootRouteWithContext<WebRouterContext>()({
  errorComponent: InkadeRouteErrorFallback,
  component: function RootRouteComponent() {
    useDocumentTitleSync();
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    if (pathname.startsWith("/mobile-editor")) {
      return (
        <Suspense fallback={<div className="min-h-svh w-full bg-background" />}>
          <Outlet />
        </Suspense>
      );
    }
    if (
      pathname.startsWith("/share/") ||
      pathname.startsWith("/site/") ||
      pathname.startsWith("/invite/") ||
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
        <Suspense fallback={<AuthLoadingSkeleton />}>
          <LazyAuthenticatedWorkspaceRoot />
        </Suspense>
      </AuthGate>
    );
  },
});
