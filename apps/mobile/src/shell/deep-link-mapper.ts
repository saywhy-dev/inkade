import {
  CORE_ENTITY_TYPES,
  isValidDailyDate,
  parseInkadeDeepLink,
  sanitizeRelativeWebPath,
  type InkadeDeepLinkRoute,
} from "@inkade/core";
import { resolveSettingsRouteFromSection } from "../features/settings/settings-helpers.ts";
import { isCaptureTarget, type CaptureTarget } from "../lib/capture-intent.ts";

export type DeepLinkShellAction =
  | {
      readonly kind: "capture";
      readonly params: {
        readonly target?: CaptureTarget | undefined;
        readonly url?: string | undefined;
        readonly text?: string | undefined;
        readonly title?: string | undefined;
        readonly spaceId?: string | undefined;
      };
    }
  | { readonly kind: "connect" }
  | { readonly kind: "native_route"; readonly path: string };

const MOBILE_STATIC_SHELL_ACTIONS: Readonly<Record<string, DeepLinkShellAction>> = {
  shell: { kind: "native_route", path: "/settings/sync" },
  connect: { kind: "connect" },
};

function resolveCanonicalSettingsPath(section: string | undefined): string {
  const rawSection = section?.trim() ?? "";
  if (!rawSection) return "/settings";
  return resolveSettingsRouteFromSection(rawSection) ?? `/settings?section=${encodeURIComponent(rawSection)}`;
}

/**
 * Builds the canonical native Expo Router path for a Document Detail screen.
 */
export function buildMobileDocumentRoutePath(
  documentId: string,
  options: {
    readonly nodeId?: string | undefined;
    readonly commentId?: string | undefined;
    readonly mode?: "edit" | undefined;
    readonly page?: number | undefined;
    readonly reviewDiff?: boolean | undefined;
  } = {},
): string {
  const validPage =
    typeof options.page === "number" && Number.isFinite(options.page) && options.page >= 1
      ? String(Math.floor(options.page))
      : undefined;
  return appendQuery(`/doc/${encodeURIComponent(documentId)}`, [
    ["nodeId", options.nodeId],
    ["commentId", options.commentId],
    ["mode", options.mode],
    ["page", validPage],
    ["reviewDiff", options.reviewDiff ? "true" : undefined],
  ]);
}

/** Builds the primary Tasks tab path while preserving optional deep-link selectors. */
export function buildMobileTasksTabRoutePath(
  params: {
    readonly projectId?: string | undefined;
    readonly taskId?: string | undefined;
    readonly commentId?: string | undefined;
  } = {},
): string {
  return appendQuery("/(tabs)/tasks", [
    ["projectId", params.projectId],
    ["taskId", params.taskId],
    ["commentId", params.commentId],
  ]);
}

/** Builds the canonical native Expo Router path for a Space Hub screen. */
export function buildMobileSpaceRoutePath(spaceId: string): string {
  return `/space/${encodeURIComponent(spaceId)}`;
}

/** Builds the canonical native Expo Router path for a Project Detail screen. */
export function buildMobileProjectRoutePath(projectId: string): string {
  return `/project/${encodeURIComponent(projectId)}`;
}

/** Builds a cross-stack single-task detail route preserving optional context params. */
export function buildMobileTaskRoutePath(
  taskId: string,
  options?: {
    readonly projectId?: string | undefined;
    readonly commentId?: string | undefined;
  },
): string {
  return appendQuery(`/task/${encodeURIComponent(taskId)}`, [
    ["projectId", options?.projectId],
    ["commentId", options?.commentId],
  ]);
}

/** Builds the canonical Inbox path while preserving optional segment & item selectors. */
function buildMobileInboxRoutePath(
  params: {
    readonly tab?: "pending" | "clips" | "snoozed" | "sync" | undefined;
    readonly threadId?: string | undefined;
  } = {},
): string {
  return appendQuery("/(tabs)/inbox", [
    ["tab", params.tab],
    ["threadId", params.threadId],
  ]);
}

function normalizeMobileDeepLinkCandidate(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }
  return trimmed.startsWith("/") ? `inkade://${trimmed.slice(1)}` : trimmed;
}

function mapShareDeepLink(parsed: URL, host: string): DeepLinkShellAction | null {
  const shareText = parsed.searchParams.get("text")?.trim() || undefined;
  const shareUrl = parsed.searchParams.get("url")?.trim() || undefined;
  const shareTitle = parsed.searchParams.get("title")?.trim() || undefined;
  const rawTarget = parsed.searchParams.get("target")?.trim();
  if (!host && !shareText && !shareUrl) return null;
  return {
    kind: "capture",
    params: {
      ...(isCaptureTarget(rawTarget) ? { target: rawTarget } : {}),
      ...(shareUrl ? { url: shareUrl } : {}),
      ...(shareText ? { text: shareText } : {}),
      ...(shareTitle ? { title: shareTitle } : {}),
    },
  };
}

function appendQuery(basePath: string, entries: ReadonlyArray<readonly [string, string | undefined]>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value) qs.set(key, value);
  }
  const query = qs.toString();
  return query ? `${basePath}?${query}` : basePath;
}

function readDeepLinkFragmentParam(hash: string, key: string): string | undefined {
  const rawHash = hash.replace(/^#/, "").trim();
  if (!rawHash) return undefined;
  return new URLSearchParams(rawHash).get(key)?.trim() || undefined;
}

function readDeepLinkSelector(
  parsed: URL,
  routeValue: string | undefined,
  queryKey: string,
  hashKey?: string,
): string | undefined {
  if (routeValue) return routeValue;
  const fromQuery = parsed.searchParams.get(queryKey)?.trim();
  if (fromQuery) return fromQuery;
  return hashKey ? readDeepLinkFragmentParam(parsed.hash, hashKey) : undefined;
}

function readDeepLinkPageParam(parsed: URL, routePage?: number): number | undefined {
  if (typeof routePage === "number" && Number.isFinite(routePage) && routePage >= 1) {
    return Math.floor(routePage);
  }
  const raw =
    parsed.searchParams.get("page")?.trim() ??
    readDeepLinkFragmentParam(parsed.hash, "page");
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsedPage = Number.parseInt(raw, 10);
  return Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : undefined;
}

function mapEntityRouteToShellAction(
  entityType: string,
  entityId: string,
  options: {
    readonly nodeId?: string | undefined;
    readonly commentId?: string | undefined;
    readonly page?: number | undefined;
  } = {},
): DeepLinkShellAction {
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return {
      kind: "native_route",
      path: buildMobileDocumentRoutePath(entityId, {
        nodeId: options.nodeId,
        commentId: options.commentId,
        page: options.page,
      }),
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return {
      kind: "native_route",
      path: buildMobileTasksTabRoutePath({
        taskId: entityId,
        commentId: options.commentId,
      }),
    };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    return { kind: "native_route", path: buildMobileProjectRoutePath(entityId) };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    return { kind: "native_route", path: buildMobileSpaceRoutePath(entityId) };
  }
  return { kind: "native_route", path: "/(tabs)/library" };
}

function mapParsedRouteToShellAction(
  route: InkadeDeepLinkRoute,
  parsed: URL,
): DeepLinkShellAction {
  switch (route.kind) {
    case "capture":
      return {
        kind: "capture",
        params: {
          ...(route.target ? { target: route.target } : {}),
          ...(route.url ? { url: route.url } : {}),
          ...(route.text ? { text: route.text } : {}),
          ...(route.title ? { title: route.title } : {}),
          ...(route.spaceId ? { spaceId: route.spaceId } : {}),
        },
      };
    case "inbox":
      if (route.text || route.url) {
        return {
          kind: "capture",
          params: {
            ...(route.url ? { url: route.url } : {}),
            ...(route.text ? { text: route.text } : {}),
            ...(route.title ? { title: route.title } : {}),
          },
        };
      }
      return { kind: "native_route", path: "/(tabs)/inbox" };
    case "document": {
      if (route.documentId.toLowerCase() === "new") return { kind: "capture", params: {} };
      const nodeId = readDeepLinkSelector(parsed, route.nodeId, "nodeId", "node");
      const commentId = readDeepLinkSelector(parsed, route.commentId, "commentId", "comment");
      const mode = parsed.searchParams.get("mode") === "edit" ? "edit" : undefined;
      const page = readDeepLinkPageParam(parsed);
      return {
        kind: "native_route",
        path: buildMobileDocumentRoutePath(route.documentId, { nodeId, commentId, mode, page }),
      };
    }
    case "pdf": {
      const page = readDeepLinkPageParam(parsed, route.page);
      return {
        kind: "native_route",
        path: buildMobileDocumentRoutePath(route.documentId, { page }),
      };
    }
    case "daily": {
      const rawQueryDate = parsed.searchParams.get("date")?.trim();
      const date =
        route.date ?? (rawQueryDate && isValidDailyDate(rawQueryDate) ? rawQueryDate : undefined);
      const nodeId = route.nodeId ?? (parsed.searchParams.get("nodeId")?.trim() || undefined);
      return {
        kind: "native_route",
        path: appendQuery("/(tabs)/daily", [["date", date], ["nodeId", nodeId]]),
      };
    }
    case "library":
      return {
        kind: "native_route",
        path: appendQuery("/(tabs)/library", [
          ["view", parsed.searchParams.get("view")?.trim()],
          ["spaceId", parsed.searchParams.get("spaceId")?.trim()],
        ]),
      };
    case "trash":
      return { kind: "native_route", path: "/(tabs)/library?view=trash" };
    case "task": {
      const commentId = readDeepLinkSelector(parsed, route.commentId, "commentId", "comment");
      return {
        kind: "native_route",
        path: buildMobileTasksTabRoutePath({ taskId: route.taskId, commentId }),
      };
    }
    case "project":
      return {
        kind: "native_route",
        path: buildMobileProjectRoutePath(route.projectId),
      };
    case "entity": {
      const nodeId = readDeepLinkSelector(parsed, undefined, "nodeId", "node");
      const commentId = readDeepLinkSelector(parsed, route.commentId, "commentId", "comment");
      const page = readDeepLinkPageParam(parsed);
      return mapEntityRouteToShellAction(route.entityType, route.entityId, {
        nodeId,
        commentId,
        page,
      });
    }
    case "tasks":
      return {
        kind: "native_route",
        path: buildMobileTasksTabRoutePath({
          projectId: parsed.searchParams.get("projectId")?.trim(),
          taskId: parsed.searchParams.get("taskId")?.trim(),
          commentId: readDeepLinkSelector(parsed, undefined, "commentId", "comment"),
        }),
      };
    case "threads": {
      const threadId = parsed.searchParams.get("threadId")?.trim();
      return {
        kind: "native_route",
        path: buildMobileInboxRoutePath(threadId ? { threadId } : {}),
      };
    }
    case "thread":
      return {
        kind: "native_route",
        path: buildMobileInboxRoutePath(
          route.externalThreadId ? { threadId: route.externalThreadId } : {},
        ),
      };
    case "settings": {
      const section = route.section ?? (parsed.searchParams.get("section")?.trim() || undefined);
      return {
        kind: "native_route",
        path: resolveCanonicalSettingsPath(section),
      };
    }
    case "ask": {
      const q = parsed.searchParams.get("q")?.trim();
      return { kind: "native_route", path: q ? `/search?q=${encodeURIComponent(q)}` : "/search" };
    }
    case "graph":
      return { kind: "native_route", path: "/(tabs)/library" };
    case "connect":
      return { kind: "connect" };
  }
}

/**
 * Maps `inkade://` deep links & Android Share routes into native Expo Router destinations using
 * `@inkade/core` `parseInkadeDeepLink` and `sanitizeRelativeWebPath` as the protocol SSOT.
 */
export function mapDeepLinkToShellAction(url: string, depth = 0): DeepLinkShellAction | null {
  if (depth > 2) return null;
  const candidate = normalizeMobileDeepLinkCandidate(url);
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
  if (parsed.protocol !== "inkade:") return null;

  const host = parsed.hostname.toLowerCase();
  const staticAction = MOBILE_STATIC_SHELL_ACTIONS[host];
  if (staticAction) return staticAction;

  if (host === "search") {
    const q = parsed.searchParams.get("q")?.trim();
    return { kind: "native_route", path: q ? `/search?q=${encodeURIComponent(q)}` : "/search" };
  }

  if (host === "web") {
    const safePath = sanitizeRelativeWebPath(parsed.searchParams.get("path"), "/daily");
    if (/^\/web(?:$|[/?])/i.test(safePath)) {
      return { kind: "native_route", path: "/(tabs)/daily" };
    }
    return mapDeepLinkToShellAction(safePath, depth + 1) ?? { kind: "native_route", path: "/(tabs)/daily" };
  }

  if (!host || host === "share") {
    return mapShareDeepLink(parsed, host);
  }

  const route = parseInkadeDeepLink(candidate);
  return route ? mapParsedRouteToShellAction(route, parsed) : null;
}
