import { parsePdfCitationUri } from "./deep-link-citations.ts";
import { parseAdeKind, type AdeKind } from "./hosts-pure.ts";
import { ID_PREFIXES, isPrefixedId, isValidDailyDate } from "./ids-pure.ts";
import { CORE_ENTITY_TYPES, type EntityType } from "./domain-constants-pure.ts";
import type { MobileCaptureTarget } from "./mobile-bridge-pure.ts";
import type { PdfRect } from "./types/pdf.ts";
import { safeDecodeUriComponent } from "./url-pure.ts";

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type InkadeDeepLinkRoute =
  | { readonly kind: "daily"; readonly date?: string | undefined; readonly nodeId?: string | undefined; readonly webPath: string }
  | { readonly kind: "document"; readonly documentId: string; readonly nodeId?: string | undefined; readonly commentId?: string | undefined; readonly webPath: string }
  | { readonly kind: "task"; readonly taskId: string; readonly commentId?: string | undefined; readonly webPath: string }
  | { readonly kind: "project"; readonly projectId: string; readonly commentId?: string | undefined; readonly webPath: string }
  | { readonly kind: "space"; readonly spaceId: string; readonly webPath: string }
  | { readonly kind: "entity"; readonly entityType: EntityType; readonly entityId: string; readonly commentId?: string | undefined; readonly webPath: string }
  | { readonly kind: "thread"; readonly adeKind: AdeKind; readonly externalThreadId: string; readonly webPath: string }
  | { readonly kind: "threads"; readonly webPath: "/inbox" }
  | {
      readonly kind: "capture";
      readonly target?: MobileCaptureTarget | undefined;
      readonly title?: string | undefined;
      readonly text?: string | undefined;
      readonly url?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly webPath: string;
    }
  | {
      readonly kind: "inbox";
      readonly title?: string | undefined;
      readonly text?: string | undefined;
      readonly url?: string | undefined;
      readonly webPath: string;
    }
  | { readonly kind: "tasks"; readonly webPath: "/tasks" }
  | { readonly kind: "library"; readonly webPath: "/library" }
  | { readonly kind: "graph"; readonly webPath: "/graph" }
  // The Web Ask shell is retired: legacy `inkade://ask` links resolve to the search surface so
  // older bookmarks and host integrations keep working instead of dead-ending.
  | { readonly kind: "ask"; readonly webPath: string }
  | { readonly kind: "connect"; readonly webPath: "/settings/integrations" }
  | { readonly kind: "trash"; readonly webPath: "/trash" }
  | { readonly kind: "settings"; readonly section?: string | undefined; readonly webPath: string }
  | {
      readonly kind: "pdf";
      readonly documentId: string;
      readonly page?: number | undefined;
      readonly rect?: PdfRect | undefined;
      readonly webPath: string;
    };

/**
 * Sanitizes a relative web path so open-redirect schemes (`//evil.com`, `\r\n`, control chars)
 * are rejected and normalized back to `fallback`.
 */
export function sanitizeRelativeWebPath(
  raw: string | null | undefined,
  fallback = "/daily",
): string {
  const candidate = (raw ?? "").trim();
  if (
    !candidate ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.startsWith("/\\") ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return fallback;
  }
  return candidate;
}

const STATIC_HOST_ROUTES: Readonly<
  Record<"tasks" | "library" | "graph" | "ask" | "connect" | "trash", InkadeDeepLinkRoute>
> = {
  tasks: { kind: "tasks", webPath: "/tasks" },
  library: { kind: "library", webPath: "/library" },
  graph: { kind: "graph", webPath: "/graph" },
  ask: { kind: "ask", webPath: "/search" },
  connect: { kind: "connect", webPath: "/settings/integrations" },
  trash: { kind: "trash", webPath: "/trash" },
};

function parseFragmentParam(hash: string, key: string): string | undefined {
  const rawHash = hash.replace(/^#/, "").trim();
  if (!rawHash) return undefined;
  const val = new URLSearchParams(rawHash).get(key)?.trim();
  return val || undefined;
}

function parseOptionalCommentId(parsed: URL): string | undefined {
  const candidate =
    parseFragmentParam(parsed.hash, "comment") ?? parsed.searchParams.get("commentId")?.trim();
  if (!candidate) return undefined;
  return isPrefixedId(ID_PREFIXES.entityComment, candidate) ? candidate : undefined;
}

function parseDailyDeepLink(
  segments: readonly string[],
  parsed: URL,
): InkadeDeepLinkRoute | null {
  const rawDate = segments[0];
  const date = rawDate && isValidDailyDate(rawDate) ? rawDate : undefined;
  if (rawDate && !date) {
    return null;
  }
  const nodeId = parsed.searchParams.get("nodeId")?.trim() || undefined;
  const base = date ? `/daily/${encodeURIComponent(date)}` : "/daily";
  const webPath = nodeId ? `${base}?nodeId=${encodeURIComponent(nodeId)}` : base;
  return {
    kind: "daily",
    ...(date ? { date } : {}),
    ...(nodeId ? { nodeId } : {}),
    webPath,
  };
}

function parseDocumentDeepLink(
  segments: readonly string[],
  parsed: URL,
): InkadeDeepLinkRoute | null {
  const documentId = segments[0]?.trim();
  if (!documentId) return null;
  if (documentId.toLowerCase() === "new") {
    return { kind: "document", documentId, webPath: "/docs/new" };
  }
  if (!isPrefixedId(ID_PREFIXES.document, documentId)) return null;
  const nodeId = parseFragmentParam(parsed.hash, "node");
  const commentId = parseOptionalCommentId(parsed);
  const base = `/docs/${encodeURIComponent(documentId)}`;
  const qs = new URLSearchParams();
  if (nodeId) qs.set("nodeId", nodeId);
  if (commentId) qs.set("commentId", commentId);
  const queryStr = qs.toString();
  const webPath = queryStr ? `${base}?${queryStr}` : base;
  return {
    kind: "document",
    documentId,
    ...(nodeId ? { nodeId } : {}),
    ...(commentId ? { commentId } : {}),
    webPath,
  };
}

function parseTaskDeepLink(
  segments: readonly string[],
  parsed: URL,
): InkadeDeepLinkRoute | null {
  const taskId = segments[0]?.trim();
  if (!taskId || !isPrefixedId(ID_PREFIXES.task, taskId)) return null;
  const commentId = parseOptionalCommentId(parsed);
  const base = `/tasks/${encodeURIComponent(taskId)}`;
  const webPath = commentId ? `${base}?commentId=${encodeURIComponent(commentId)}` : base;
  return {
    kind: "task",
    taskId,
    ...(commentId ? { commentId } : {}),
    webPath,
  };
}

function parseProjectDeepLink(
  segments: readonly string[],
  parsed: URL,
): InkadeDeepLinkRoute | null {
  const projectId = segments[0]?.trim();
  if (!projectId || !isPrefixedId(ID_PREFIXES.project, projectId)) return null;
  const commentId = parseOptionalCommentId(parsed);
  const base = `/projects/${encodeURIComponent(projectId)}`;
  const webPath = commentId ? `${base}?commentId=${encodeURIComponent(commentId)}` : base;
  return {
    kind: "project",
    projectId,
    ...(commentId ? { commentId } : {}),
    webPath,
  };
}

function parseSpaceDeepLink(segments: readonly string[]): InkadeDeepLinkRoute | null {
  const spaceId = segments[0]?.trim();
  if (!spaceId || !isPrefixedId(ID_PREFIXES.space, spaceId)) return null;
  return {
    kind: "space",
    spaceId,
    webPath: `/spaces/${encodeURIComponent(spaceId)}`,
  };
}

function buildEntityWebBasePath(entityType: EntityType, entityId: string): string {
  switch (entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return `/docs/${encodeURIComponent(entityId)}`;
    case CORE_ENTITY_TYPES.byKey.Task:
      return `/tasks/${encodeURIComponent(entityId)}`;
    case CORE_ENTITY_TYPES.byKey.Project:
      return `/projects/${encodeURIComponent(entityId)}`;
    default:
      return `/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`;
  }
}

function parseEntityDeepLink(
  segments: readonly string[],
  parsed: URL,
): InkadeDeepLinkRoute | null {
  const rawType = segments[0]?.trim();
  const entityId = segments[1]?.trim();
  if (!rawType || !entityId || !CORE_ENTITY_TYPES.is(rawType)) return null;
  const commentId = parseOptionalCommentId(parsed);
  const base = buildEntityWebBasePath(rawType, entityId);
  const webPath = commentId ? `${base}?commentId=${encodeURIComponent(commentId)}` : base;
  return {
    kind: "entity",
    entityType: rawType,
    entityId,
    ...(commentId ? { commentId } : {}),
    webPath,
  };
}

function parsePdfDeepLink(
  segments: readonly string[],
  trimmed: string,
): InkadeDeepLinkRoute | null {
  const documentId = segments[0]?.trim();
  if (!documentId || !isPrefixedId(ID_PREFIXES.document, documentId)) return null;
  const parsedPdf = parsePdfCitationUri(trimmed);
  const page = parsedPdf?.page;
  const rect = parsedPdf?.rect ?? undefined;
  const base = `/docs/${encodeURIComponent(documentId)}`;
  const webPath = page ? `${base}?page=${page}` : base;
  return {
    kind: "pdf",
    documentId,
    ...(page ? { page } : {}),
    ...(rect ? { rect } : {}),
    webPath,
  };
}

function parseThreadDeepLink(
  host: "thread" | "threads",
  segments: readonly string[],
): InkadeDeepLinkRoute | null {
  if (host === "threads" && segments.length === 0) {
    return { kind: "threads", webPath: "/inbox" };
  }
  const rawAde = segments[0]?.trim() ?? "";
  const adeKind = parseAdeKind(rawAde);
  const externalThreadId = segments.slice(1).join("/").trim();
  if (!adeKind || !externalThreadId) {
    return null;
  }
  return {
    kind: "thread",
    adeKind,
    externalThreadId,
    webPath: "/inbox",
  };
}

function parseCaptureOrInboxDeepLink(
  host: "capture" | "inbox",
  parsed: URL,
): InkadeDeepLinkRoute {
  const title = parsed.searchParams.get("title")?.trim() || undefined;
  const text = parsed.searchParams.get("text")?.trim() || undefined;
  const url = parsed.searchParams.get("url")?.trim() || undefined;
  const spaceId = parsed.searchParams.get("spaceId")?.trim() || undefined;
  const rawTarget = parsed.searchParams.get("target")?.trim();
  const target =
    rawTarget === "daily" || rawTarget === "inbox" || rawTarget === "clip"
      ? rawTarget
      : undefined;
  const qs = new URLSearchParams();
  if (title) qs.set("title", title);
  if (text) qs.set("text", text);
  if (url) qs.set("url", url);
  if (spaceId && host === "capture") qs.set("spaceId", spaceId);
  if (target && host === "capture") qs.set("target", target);
  const queryStr = qs.toString();
  const webPath = queryStr ? `/inbox?${queryStr}` : "/inbox";

  if (host === "capture") {
    return {
      kind: "capture",
      ...(target ? { target } : {}),
      ...(title ? { title } : {}),
      ...(text ? { text } : {}),
      ...(url ? { url } : {}),
      ...(spaceId ? { spaceId } : {}),
      webPath,
    };
  }
  return {
    kind: "inbox",
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(url ? { url } : {}),
    webPath,
  };
}

function parseSettingsDeepLink(segments: readonly string[]): InkadeDeepLinkRoute {
  const section = segments[0]?.trim() || undefined;
  const webPath = section ? `/settings/${encodeURIComponent(section)}` : "/settings";
  return {
    kind: "settings",
    ...(section ? { section } : {}),
    webPath,
  };
}

/**
 * Parses an `inkade://` deep link across Desktop and Mobile routes into a typed route
 * and matching `apps/web` path. Returns `null` for non-`inkade:` URLs or invalid routes.
 */
export function parseInkadeDeepLink(rawUrl: string): InkadeDeepLinkRoute | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }

  if (parsed.protocol !== "inkade:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => safeDecodeUriComponent(segment));

  if (host === "daily") return parseDailyDeepLink(segments, parsed);
  if (host === "doc" || host === "docs") return parseDocumentDeepLink(segments, parsed);
  if (host === "task") return parseTaskDeepLink(segments, parsed);
  if (host === "project" || host === "projects") return parseProjectDeepLink(segments, parsed);
  if (host === "space" || host === "spaces") return parseSpaceDeepLink(segments);
  if (host === "entity") return parseEntityDeepLink(segments, parsed);
  if (host === "pdf") return parsePdfDeepLink(segments, trimmed);
  if (host === "thread" || host === "threads") return parseThreadDeepLink(host, segments);
  if (host === "capture" || host === "inbox") return parseCaptureOrInboxDeepLink(host, parsed);
  if (host === "tasks" && segments.length > 0) return parseTaskDeepLink(segments, parsed);
  if (Object.hasOwn(STATIC_HOST_ROUTES, host)) {
    return STATIC_HOST_ROUTES[host as keyof typeof STATIC_HOST_ROUTES];
  }
  if (host === "settings") return parseSettingsDeepLink(segments);

  return null;
}
