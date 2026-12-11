import {
  asDocumentId,
  resolveDocumentDisplayTitle,
  safeDecodeUriComponent,
  type DocumentId,
  type DocumentKind,
} from "@inkade/core";
import type { WorkspaceTabInput, WorkspaceTabRouteKind } from "./workspace-tabs-store.ts";

export type WorkspaceRightRailKind = "focus" | "inspector" | "toc" | "ask";

export type InspectorPrimaryTab = "outline" | "annotations" | "properties" | "relations" | "activity";

export type InspectorFocusSubTarget = "share" | "threads" | "revisions" | "all";

export type InspectorOpenTarget =
  | "outline"
  | "annotations"
  | "properties"
  | "info"
  | "share"
  | "relations"
  | "threads"
  | "backlinks"
  | "revisions"
  | "activity";

export type WorkspaceTabTitleKey =
  | "tabs.daily"
  | "tabs.tasks"
  | "nav.projects"
  | "tabs.inbox"
  | "tabs.ask"
  | "tabs.graph"
  | "tabs.library"
  | "tabs.threads"
  | "tabs.connectAi"
  | "tabs.settings"
  | "tabs.newDraft"
  | "tabs.untitled";

export interface InkadeRouteStaticData {
  readonly hasViewHeader: boolean;
  readonly paneManaged: boolean;
  readonly rightRailCapabilities: readonly WorkspaceRightRailKind[];
  readonly isSettings?: boolean | undefined;
  readonly isPublic?: boolean | undefined;
  readonly tabKind?: WorkspaceTabRouteKind | undefined;
  readonly tabTitleKey?: WorkspaceTabTitleKey | undefined;
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    hasViewHeader?: boolean | undefined;
    paneManaged?: boolean | undefined;
    rightRailCapabilities?: readonly WorkspaceRightRailKind[] | undefined;
    isSettings?: boolean | undefined;
    isPublic?: boolean | undefined;
    tabKind?: WorkspaceTabRouteKind | undefined;
    tabTitleKey?: WorkspaceTabTitleKey | undefined;
  }
}

export const DEFAULT_ROUTE_STATIC_DATA: InkadeRouteStaticData = {
  hasViewHeader: false,
  paneManaged: false,
  rightRailCapabilities: ["inspector", "ask"],
  isSettings: false,
  isPublic: false,
  tabKind: "other",
  // No default title key: routes must opt in explicitly so public surfaces (share links, digital
  // gardens, quick capture, clipper pairing, mobile canvas) keep their server-rendered `<title>`
  // instead of being overwritten with the generic "untitled tab" fallback.
  tabTitleKey: undefined,
};

export interface RouteMatchLike {
  readonly pathname?: string | undefined;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly staticData?:
    | { readonly [K in keyof InkadeRouteStaticData]?: InkadeRouteStaticData[K] | undefined }
    | undefined;
}

/**
 * Resolves single-source route chrome/layout metadata from active TanStack Router matches.
 */
export function resolveRouteStaticData(
  matches: readonly RouteMatchLike[] | undefined,
): InkadeRouteStaticData {
  if (!matches || matches.length === 0) {
    return DEFAULT_ROUTE_STATIC_DATA;
  }

  let hasViewHeader = DEFAULT_ROUTE_STATIC_DATA.hasViewHeader;
  let paneManaged = DEFAULT_ROUTE_STATIC_DATA.paneManaged;
  let rightRailCapabilities = DEFAULT_ROUTE_STATIC_DATA.rightRailCapabilities;
  let isSettings = false;
  let isPublic = false;
  let tabKind: WorkspaceTabRouteKind = "other";
  let tabTitleKey: WorkspaceTabTitleKey | undefined;

  for (const match of matches) {
    const data = match.staticData;
    if (!data) continue;
    if (data.hasViewHeader !== undefined) hasViewHeader = data.hasViewHeader;
    if (data.paneManaged !== undefined) paneManaged = data.paneManaged;
    if (data.rightRailCapabilities !== undefined) rightRailCapabilities = data.rightRailCapabilities;
    if (data.isSettings !== undefined) isSettings = data.isSettings;
    if (data.isPublic !== undefined) isPublic = data.isPublic;
    if (data.tabKind !== undefined) tabKind = data.tabKind;
    if (data.tabTitleKey !== undefined) tabTitleKey = data.tabTitleKey;
  }

  return {
    hasViewHeader,
    paneManaged,
    rightRailCapabilities,
    isSettings,
    isPublic,
    tabKind,
    tabTitleKey,
  };
}

/**
 * Derives a WorkspaceTabInput from Router match staticData & params without duplicating path regexes.
 */
export function buildWorkspaceTabFromMatches(
  matches: readonly RouteMatchLike[],
  pathname: string,
  searchStr: string,
  t: (key: WorkspaceTabTitleKey) => string,
  docLookup: ReadonlyMap<DocumentId, { readonly title: string; readonly kind: DocumentKind }>,
): WorkspaceTabInput | null {
  const meta = resolveRouteStaticData(matches);
  if (meta.isPublic) {
    return null;
  }

  const fullPath = searchStr ? `${pathname}${searchStr}` : pathname;
  const leafMatch = matches[matches.length - 1];
  const params = leafMatch?.params ?? {};

  if (meta.tabKind === "doc-new" || pathname === "/docs/new") {
    return {
      path: fullPath,
      routeKind: "doc-new",
      title: t("tabs.newDraft"),
    };
  }

  if (meta.tabKind === "doc") {
    const rawParam = params["docId"];
    const rawId =
      typeof rawParam === "string" && rawParam.trim()
        ? rawParam
        : safeDecodeUriComponent(pathname.slice("/docs/".length).split("/")[0] ?? "");
    const docId = rawId && rawId !== "new" ? asDocumentId(rawId) : undefined;
    const matched = docId ? docLookup.get(docId) : undefined;
    return {
      path: fullPath,
      routeKind: "doc",
      docId,
      kind: matched?.kind,
      title: matched
        ? resolveDocumentDisplayTitle(matched, t("tabs.untitled"))
        : rawId && rawId !== "new"
          ? rawId
          : t("tabs.untitled"),
    };
  }

  if (meta.tabKind === "daily") {
    const rawDate = params["date"];
    const dateSuffix =
      typeof rawDate === "string" && rawDate.trim() ? rawDate.trim() : undefined;
    return {
      path: fullPath,
      routeKind: "daily",
      title: dateSuffix ? `${t("tabs.daily")} · ${dateSuffix}` : t("tabs.daily"),
    };
  }

  return {
    path: fullPath,
    routeKind: meta.tabKind ?? "other",
    title: t(meta.tabTitleKey ?? "tabs.untitled"),
  };
}

export function mapInspectorOpenTarget(target: InspectorOpenTarget): {
  readonly tab: InspectorPrimaryTab;
  readonly subTarget: InspectorFocusSubTarget | null;
} {
  switch (target) {
    case "outline":
      return { tab: "outline", subTarget: null };
    case "annotations":
      return { tab: "annotations", subTarget: null };
    case "properties":
    case "info":
      return { tab: "properties", subTarget: null };
    case "share":
      return { tab: "properties", subTarget: "share" };
    case "backlinks":
    case "relations":
      return { tab: "relations", subTarget: null };
    case "threads":
      return { tab: "activity", subTarget: "threads" };
    case "revisions":
      return { tab: "activity", subTarget: "revisions" };
    case "activity":
      return { tab: "activity", subTarget: "all" };
  }
}
