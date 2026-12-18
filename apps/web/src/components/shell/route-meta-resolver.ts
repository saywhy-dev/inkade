import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  safeDecodeUriComponent,
  type DocumentId,
  type ProjectId,
  type SpaceId,
} from "@inkade/core";
import type { AnyRouter } from "@tanstack/react-router";
import {
  getWorkspaceShortcutChord,
  resolveWorkspaceBreadcrumbRule,
  type WorkspaceBreadcrumbRule,
  type WorkspaceNavId,
  type WorkspaceNavItemSpec,
} from "../../features/shell/workspace-commands.ts";

export { getWorkspaceShortcutChord };

export type WorkspaceNavRoutePath =
  | "/daily"
  | "/tasks"
  | "/projects"
  | "/inbox"
  | "/library"
  | "/graph"
  | "/trash"
  | "/settings";

export const WORKSPACE_NAV_ROUTE_MAP: Readonly<Record<WorkspaceNavId, WorkspaceNavRoutePath>> = {
  daily: "/daily",
  tasks: "/tasks",
  projects: "/projects",
  inbox: "/inbox",
  library: "/library",
  graph: "/graph",
  trash: "/trash",
  settings: "/settings",
};

export interface RouteEntityIds {
  readonly docId: DocumentId | null;
  readonly spaceId: SpaceId | null;
  readonly projectId: ProjectId | null;
  readonly dailyDate: string | null;
  readonly libraryTag: string | null;
  readonly savedViewId: string | null;
}

export interface RouteMatchMeta {
  readonly rule: WorkspaceBreadcrumbRule | null;
  readonly entities: RouteEntityIds;
  readonly isSettings: boolean;
}

export interface RouteMatchLike {
  readonly params?: unknown;
}

function readLeafParam(matches: readonly RouteMatchLike[] | undefined, key: string): string | null {
  if (!matches || matches.length === 0) return null;
  const leaf = matches[matches.length - 1];
  if (!leaf || typeof leaf.params !== "object" || leaf.params === null) return null;
  const value = (leaf.params as Record<string, unknown>)[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractFirstSegmentAfter(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const rawSegment = pathname.slice(prefix.length).split("/")[0]?.trim() ?? "";
  if (!rawSegment) return null;
  const decoded = safeDecodeUriComponent(rawSegment).trim();
  return decoded.length > 0 ? decoded : null;
}

/**
 * Extracts typed route entity IDs and search qualifiers without ad-hoc `pathname.slice(...)`
 * parsing scattered across shell components.
 */
export function extractRouteEntityIds({
  pathname,
  searchStr = "",
  matches,
}: {
  readonly pathname: string;
  readonly searchStr?: string | undefined;
  readonly matches?: readonly RouteMatchLike[] | undefined;
}): RouteEntityIds {
  const rawDocId = readLeafParam(matches, "docId") ?? extractFirstSegmentAfter(pathname, "/docs/");
  const rawSpaceId =
    readLeafParam(matches, "spaceId") ?? extractFirstSegmentAfter(pathname, "/spaces/");
  const rawProjectId =
    readLeafParam(matches, "projectId") ?? extractFirstSegmentAfter(pathname, "/projects/");
  const rawDailyDate =
    readLeafParam(matches, "date") ?? extractFirstSegmentAfter(pathname, "/daily/");

  let libraryTag: string | null = null;
  let savedViewId: string | null = null;
  if (pathname === "/library" && searchStr) {
    const params = new URLSearchParams(searchStr);
    const rawTag = params.get("tag")?.trim() ?? "";
    const rawViewId = params.get("viewId")?.trim() ?? "";
    libraryTag = rawTag.length > 0 ? rawTag : null;
    savedViewId = rawViewId.length > 0 ? rawViewId : null;
  }

  return {
    docId: rawDocId ? asDocumentId(rawDocId) : null,
    spaceId: rawSpaceId ? asSpaceId(rawSpaceId) : null,
    projectId: rawProjectId ? asProjectId(rawProjectId) : null,
    dailyDate: rawDailyDate,
    libraryTag,
    savedViewId,
  };
}

/**
 * Resolves table-driven route breadcrumb metadata + parsed entity identifiers from
 * `WORKSPACE_BREADCRUMB_RULES`.
 */
export function matchRouteMeta({
  pathname,
  searchStr = "",
  isSettingsRoute = false,
  matches,
}: {
  readonly pathname: string;
  readonly searchStr?: string | undefined;
  readonly isSettingsRoute?: boolean | undefined;
  readonly matches?: readonly RouteMatchLike[] | undefined;
}): RouteMatchMeta {
  const effectiveSettings =
    isSettingsRoute || pathname === "/settings" || pathname.startsWith("/settings/");
  const normalizedPathname =
    effectiveSettings && !pathname.startsWith("/settings") ? "/settings" : pathname;

  return {
    rule: resolveWorkspaceBreadcrumbRule(normalizedPathname),
    entities: extractRouteEntityIds({ pathname, searchStr, matches }),
    isSettings: effectiveSettings,
  };
}

export function matchesNavRoute(
  spec: Pick<WorkspaceNavItemSpec, "id" | "matchPrefixes">,
  pathname: string,
  isSettingsRoute: boolean,
): boolean {
  if (spec.id === "settings") {
    return isSettingsRoute;
  }
  return spec.matchPrefixes.some((prefix) => {
    if (prefix.endsWith("/")) {
      return pathname.startsWith(prefix);
    }
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
  });
}

export interface WorkspacePathNavigationOptions {
  readonly replace?: boolean | undefined;
}

export interface WorkspacePathNavigatorRouter {
  readonly navigate: AnyRouter["navigate"];
}

/**
 * Dispatches navigation for raw internal workspace paths (deep links, tabs, mobile bridge)
 * without duplicating `pathname.slice(...)` or `to: path as never` across shell modules.
 */
export function navigateWorkspacePath(
  router: WorkspacePathNavigatorRouter,
  rawPath: string,
  options?: WorkspacePathNavigationOptions,
): void {
  const url = new URL(rawPath, "http://inkade.local");
  const cleanPathname = url.pathname;
  const searchEntries = [...url.searchParams.entries()];
  const hasSearch = searchEntries.length > 0;
  const searchRecord = Object.fromEntries(searchEntries);
  const replaceOpt = options?.replace !== undefined ? { replace: options.replace } : {};
  const entities = extractRouteEntityIds({ pathname: cleanPathname, searchStr: url.search });

  if (entities.docId) {
    void router.navigate({
      to: "/docs/$docId",
      params: { docId: entities.docId },
      ...(hasSearch ? { search: searchRecord } : {}),
      ...replaceOpt,
    });
    return;
  }
  if (entities.spaceId) {
    void router.navigate({
      to: "/spaces/$spaceId",
      params: { spaceId: entities.spaceId },
      ...(hasSearch ? { search: searchRecord } : {}),
      ...replaceOpt,
    });
    return;
  }
  if (entities.projectId) {
    void router.navigate({
      to: "/projects/$projectId",
      params: { projectId: entities.projectId },
      ...(hasSearch ? { search: searchRecord } : {}),
      ...replaceOpt,
    });
    return;
  }
  if (entities.dailyDate) {
    void router.navigate({
      to: "/daily/$date",
      params: { date: entities.dailyDate },
      ...(hasSearch ? { search: searchRecord } : {}),
      ...replaceOpt,
    });
    return;
  }
  const settingsSection = extractFirstSegmentAfter(cleanPathname, "/settings/");
  if (settingsSection) {
    void router.navigate({
      to: "/settings/$section",
      params: { section: settingsSection },
      ...(hasSearch ? { search: searchRecord } : {}),
      ...replaceOpt,
    });
    return;
  }
  void router.navigate({
    to: cleanPathname,
    ...(hasSearch ? { search: searchRecord } : {}),
    ...replaceOpt,
  });
}
