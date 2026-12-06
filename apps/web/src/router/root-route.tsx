import { createRootRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Suspense } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { AuthGate } from "../components/AuthGate.tsx";
import { RouteContentFallback } from "../components/RouteContentFallback.tsx";
import { InkadeRouteErrorFallback } from "./RouteErrorFallback.tsx";

export const rootRoute = createRootRoute({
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
