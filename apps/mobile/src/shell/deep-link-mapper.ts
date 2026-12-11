import {
  isValidDailyDate,
  parseInkadeDeepLink,
  sanitizeRelativeWebPath,
  type InkadeDeepLinkRoute,
} from "@inkade/core";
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
  | { readonly kind: "shell" }
  | { readonly kind: "connect" }
  | { readonly kind: "native_route"; readonly path: string };

const MOBILE_STATIC_SHELL_ACTIONS: Readonly<Record<string, DeepLinkShellAction>> = {
  shell: { kind: "shell" },
  connect: { kind: "connect" },
};

/**
 * Builds the canonical native Expo Router path for a Document Detail screen.
 */
export function buildMobileDocumentRoutePath(documentId: string): string {
  return `/doc/${encodeURIComponent(documentId)}`;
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

function mapEntityRouteToShellAction(entityType: string, entityId: string): DeepLinkShellAction {
  if (entityType === "document") {
    return { kind: "native_route", path: buildMobileDocumentRoutePath(entityId) };
  }
  if (entityType === "task") {
    return { kind: "native_route", path: appendQuery("/tasks", [["taskId", entityId]]) };
  }
  if (entityType === "project") {
    return { kind: "native_route", path: appendQuery("/tasks", [["projectId", entityId]]) };
  }
  if (entityType === "space") {
    return { kind: "native_route", path: appendQuery("/(tabs)/library", [["spaceId", entityId]]) };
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
      const nodeId = route.nodeId ?? (parsed.searchParams.get("nodeId")?.trim() || undefined);
      const mode = parsed.searchParams.get("mode") === "edit" ? "edit" : undefined;
      return {
        kind: "native_route",
        path: appendQuery(buildMobileDocumentRoutePath(route.documentId), [
          ["nodeId", nodeId],
          ["mode", mode],
        ]),
      };
    }
    case "pdf": {
      const pdfBase = buildMobileDocumentRoutePath(route.documentId);
      return {
        kind: "native_route",
        path: route.page !== undefined ? `${pdfBase}?page=${route.page}` : pdfBase,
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
    case "task":
      return { kind: "native_route", path: appendQuery("/tasks", [["taskId", route.taskId]]) };
    case "project":
      return { kind: "native_route", path: appendQuery("/tasks", [["projectId", route.projectId]]) };
    case "entity":
      return mapEntityRouteToShellAction(route.entityType, route.entityId);
    case "tasks":
      return {
        kind: "native_route",
        path: appendQuery("/tasks", [
          ["projectId", parsed.searchParams.get("projectId")?.trim()],
          ["taskId", parsed.searchParams.get("taskId")?.trim()],
        ]),
      };
    case "threads":
      return {
        kind: "native_route",
        path: appendQuery("/(tabs)/threads", [
          ["ade", parsed.searchParams.get("ade")?.trim()],
          ["threadId", parsed.searchParams.get("threadId")?.trim()],
        ]),
      };
    case "thread":
      return {
        kind: "native_route",
        path: appendQuery("/(tabs)/threads", [
          ["ade", route.adeKind],
          ["threadId", route.externalThreadId],
        ]),
      };
    case "settings": {
      const section = route.section ?? (parsed.searchParams.get("section")?.trim() || undefined);
      return {
        kind: "native_route",
        path: section ? `/settings?section=${encodeURIComponent(section)}` : "/settings",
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
export function mapDeepLinkToShellAction(url: string): DeepLinkShellAction | null {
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
    return mapDeepLinkToShellAction(safePath) ?? { kind: "native_route", path: "/(tabs)/daily" };
  }

  if (!host || host === "share") {
    return mapShareDeepLink(parsed, host);
  }

  const route = parseInkadeDeepLink(candidate);
  return route ? mapParsedRouteToShellAction(route, parsed) : null;
}
