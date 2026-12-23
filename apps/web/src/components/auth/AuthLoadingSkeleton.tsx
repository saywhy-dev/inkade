import { SHELL_STYLES } from "@inkade/core";
import { cn, Skeleton } from "@inkade/ui";
import type React from "react";
import { usePreferencesStore } from "../../features/shell/preferences-store.ts";
import { PANE_WIDTH_BOUNDS } from "../../features/shell/workspace-commands.ts";
import {
  DocumentDetailSkeleton,
  GraphCanvasSkeleton,
  LibraryGridSkeleton,
  OutlineTreeSkeleton,
  ProjectDetailSkeleton,
  PublicSiteSkeleton,
  TasksListSkeleton,
} from "../../features/shell/ViewSkeletons.tsx";

export type AuthSkeletonVariant =
  | "public-site"
  | "standalone"
  | "daily"
  | "tasks"
  | "library"
  | "document"
  | "projects"
  | "graph"
  | "split-list"
  | "settings"
  | "trash";

export function resolveAuthSkeletonVariant(pathname: string): AuthSkeletonVariant {
  if (pathname.startsWith("/site/")) return "public-site";
  if (
    pathname.startsWith("/share/") ||
    pathname.startsWith("/quick-capture") ||
    pathname.startsWith("/clipper/") ||
    pathname.startsWith("/invite/")
  ) {
    return "standalone";
  }
  if (pathname.startsWith("/tasks")) return "tasks";
  if (pathname.startsWith("/library") || pathname.startsWith("/spaces/")) return "library";
  if (pathname.startsWith("/docs/")) return "document";
  if (pathname.startsWith("/projects")) return "projects";
  if (pathname.startsWith("/graph")) return "graph";
  if (pathname.startsWith("/inbox") || pathname.startsWith("/threads")) return "split-list";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/trash")) return "trash";
  return "daily";
}

export function readAuthSkeletonChrome(): {
  readonly isInset: boolean;
  readonly sidebarCollapsed: boolean;
  readonly sidebarWidth: number;
} {
  const { minWidth, maxWidth, defaultWidth } = PANE_WIDTH_BOUNDS.sidebar;
  if (typeof window === "undefined") {
    return { isInset: true, sidebarCollapsed: false, sidebarWidth: defaultWidth };
  }
  try {
    const prefState = usePreferencesStore.getState();
    const widthRaw = prefState.paneWidths.sidebar;
    const resolvedWidth =
      typeof widthRaw === "number" &&
      Number.isFinite(widthRaw) &&
      widthRaw >= minWidth &&
      widthRaw <= maxWidth
        ? widthRaw
        : defaultWidth;
    return {
      isInset: prefState.shellStyle !== SHELL_STYLES.byKey.Flush,
      sidebarCollapsed: prefState.sidebarCollapsed,
      sidebarWidth: resolvedWidth,
    };
  } catch {
    return { isInset: true, sidebarCollapsed: false, sidebarWidth: defaultWidth };
  }
}

function AuthSkeletonMainBody({
  variant,
}: {
  readonly variant: AuthSkeletonVariant;
}): React.ReactElement {
  if (variant === "tasks") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 px-4 py-5 lg:px-6">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-7 w-48 rounded-md" />
          <Skeleton className="h-7 w-28 rounded-md" />
        </div>
        <TasksListSkeleton />
      </div>
    );
  }
  if (variant === "library") {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-5 lg:px-6">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-7 w-44 rounded-md" />
          <Skeleton className="h-7 w-32 rounded-md" />
        </div>
        <LibraryGridSkeleton count={6} />
      </div>
    );
  }
  if (variant === "document") return <DocumentDetailSkeleton />;
  if (variant === "projects") return <ProjectDetailSkeleton />;
  if (variant === "graph") return <GraphCanvasSkeleton />;
  if (variant === "split-list") {
    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-80 shrink-0 flex-col gap-2 border-r border-border/60 p-3">
          <Skeleton className="h-7 w-full rounded-md" />
          <Skeleton className="h-14 w-full rounded-md" />
          <Skeleton className="h-14 w-full rounded-md" />
          <Skeleton className="h-14 w-full rounded-md" />
        </div>
        <div className="hidden min-w-0 flex-1 p-6 md:block">
          <DocumentDetailSkeleton compact />
        </div>
      </div>
    );
  }
  if (variant === "settings") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-1 gap-6 px-4 py-6 lg:px-8">
        <div className="hidden w-48 shrink-0 flex-col gap-1.5 md:flex">
          <Skeleton className="h-7 w-full rounded-md" />
          <Skeleton className="h-7 w-11/12 rounded-md" />
          <Skeleton className="h-7 w-4/5 rounded-md" />
          <Skeleton className="h-7 w-5/6 rounded-md" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Skeleton className="h-7 w-40 rounded-md" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-36 w-full rounded-xl" />
        </div>
      </div>
    );
  }
  if (variant === "trash") {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-3 px-4 py-6 lg:px-8">
        <Skeleton className="h-7 w-36 rounded-md" />
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-7 w-44 rounded-md" />
          <Skeleton className="h-5 w-14 rounded-full" />
        </div>
        <div className="flex items-center gap-1.5">
          <Skeleton className="h-7 w-24 rounded-md" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      </div>
      <OutlineTreeSkeleton rows={6} showToolbar />
    </div>
  );
}

export function AuthLoadingSkeleton({
  pathname,
}: {
  readonly pathname?: string | undefined;
} = {}): React.ReactElement {
  const { isInset, sidebarCollapsed, sidebarWidth } = readAuthSkeletonChrome();
  const resolvedPath =
    pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/daily");
  const variant = resolveAuthSkeletonVariant(resolvedPath);

  if (variant === "public-site") {
    return <PublicSiteSkeleton />;
  }

  if (variant === "standalone") {
    return (
      <div
        aria-busy="true"
        className="flex min-h-svh w-full items-center justify-center bg-background p-6"
        data-auth-skeleton-variant={variant}
      >
        <div className="flex w-full max-w-lg flex-col gap-4 rounded-xl border border-border bg-card p-6">
          <Skeleton className="h-6 w-40 rounded-md" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-28 w-full rounded-lg" />
          <div className="flex justify-end gap-2">
            <Skeleton className="h-8 w-20 rounded-md" />
            <Skeleton className="h-8 w-24 rounded-md" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      aria-busy="true"
      className={cn(
        "flex h-svh w-full overflow-hidden text-foreground",
        isInset ? "bg-[var(--studio-ground,var(--sidebar))] lg:p-1.5" : "bg-background",
      )}
      data-auth-skeleton-variant={variant}
    >
      {!sidebarCollapsed && (
        <aside
          className={cn(
            "hidden h-full shrink-0 flex-col lg:flex",
            isInset ? "bg-transparent" : "border-r border-sidebar-border bg-sidebar",
          )}
          data-testid="auth-skeleton-sidebar"
          style={{ width: `${sidebarWidth}px` }}
        >
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-2.5">
            <div className="flex items-center gap-2">
              <Skeleton className="size-5.5 rounded-md" />
              <Skeleton className="h-4 w-28" />
            </div>
            <div className="flex items-center gap-1">
              <Skeleton className="size-6 rounded-md" />
              <Skeleton className="size-6 rounded-md" />
            </div>
          </div>

          <div className="px-2.5 pt-1 pb-2">
            <Skeleton className="h-8 w-full rounded-md" />
          </div>

          <div className="flex flex-1 flex-col gap-5 overflow-hidden px-2.5 py-2">
            <div className="flex flex-col gap-1">
              <Skeleton className="h-7 w-full rounded-md" />
              <Skeleton className="h-7 w-full rounded-md" />
              <Skeleton className="h-7 w-5/6 rounded-md" />
              <Skeleton className="h-7 w-4/5 rounded-md" />
            </div>

            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3 w-16 rounded-sm" />
              <Skeleton className="h-6 w-11/12 rounded-md" />
              <Skeleton className="h-6 w-4/5 rounded-md" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-sidebar-border/60 px-2.5 py-2">
            <Skeleton className="h-3.5 w-20" />
            <div className="flex items-center gap-1">
              <Skeleton className="size-6 rounded-md" />
              <Skeleton className="size-6 rounded-md" />
            </div>
          </div>
        </aside>
      )}

      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-hidden",
          isInset && "lg:rounded-xl lg:border lg:border-border lg:bg-background",
        )}
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3 lg:px-5">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-36" />
          </div>
          <div className="flex items-center gap-1.5">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-6 w-14 rounded-md" />
            <Skeleton className="h-6 w-20 rounded-md" />
          </div>
        </div>

        <div className="flex flex-1 flex-col overflow-hidden">
          <AuthSkeletonMainBody variant={variant} />
        </div>
      </div>
    </div>
  );
}
