import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { createRootRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Suspense } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { AuthGate } from "../components/AuthGate.tsx";
import { RouteContentFallback } from "../components/RouteContentFallback.tsx";
import { WebSyncProvider } from "../features/sync/index.ts";
import { InkadeRouteErrorFallback } from "./RouteErrorFallback.tsx";

function AuthenticatedWorkspaceRoot() {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return (
    <WebSyncProvider client={client} queryClient={queryClient}>
      <AppShell />
    </WebSyncProvider>
  );
}

export const rootRoute = createRootRoute({
  errorComponent: InkadeRouteErrorFallback,
  component: function RootRouteComponent() {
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
        <AuthenticatedWorkspaceRoot />
      </AuthGate>
    );
  },
});
