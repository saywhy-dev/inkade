import { cn, Skeleton } from "@inkade/ui";
import type React from "react";
import { usePreferencesStore } from "../../features/shell/preferences-store.ts";
import { PANE_WIDTH_BOUNDS } from "../../features/shell/workspace-commands.ts";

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
      isInset: prefState.shellStyle !== "flush",
      sidebarCollapsed: prefState.sidebarCollapsed,
      sidebarWidth: resolvedWidth,
    };
  } catch {
    return { isInset: true, sidebarCollapsed: false, sidebarWidth: defaultWidth };
  }
}

export function AuthLoadingSkeleton(): React.ReactElement {
  const { isInset, sidebarCollapsed, sidebarWidth } = readAuthSkeletonChrome();

  return (
    <div
      aria-busy="true"
      className={cn(
        "flex h-svh w-full overflow-hidden text-foreground",
        isInset ? "bg-[var(--studio-ground,var(--sidebar))] lg:p-1.5" : "bg-background",
      )}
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

        <div className="flex-1 overflow-hidden">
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

            <div className="flex flex-col gap-3 pt-1">
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-1.5 shrink-0 rounded-full" />
                <Skeleton className="h-4 w-3/4" />
              </div>
              <div className="flex items-center gap-2.5 pl-6">
                <Skeleton className="size-1.5 shrink-0 rounded-full" />
                <Skeleton className="h-4 w-3/5" />
              </div>
              <div className="flex items-center gap-2.5 pl-6">
                <Skeleton className="size-1.5 shrink-0 rounded-full" />
                <Skeleton className="h-4 w-4/5" />
              </div>
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-1.5 shrink-0 rounded-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
