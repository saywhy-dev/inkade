import { buildPdfCitationUri, parsePdfCitationUri } from "./deep-link-citations.ts";
import { adeKindSchema, type AdeKind } from "./hosts.ts";
import { ID_PREFIXES, isPrefixedId, isValidDailyDate, type DocumentId } from "./ids.ts";
import type { PdfRect } from "./types/pdf.ts";
import { safeDecodeUriComponent } from "./url.ts";

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type InkadeDeepLinkRoute =
  | { readonly kind: "daily"; readonly date?: string | undefined; readonly nodeId?: string | undefined; readonly webPath: string }
  | { readonly kind: "document"; readonly documentId: string; readonly nodeId?: string | undefined; readonly webPath: string }
  | { readonly kind: "thread"; readonly adeKind: AdeKind; readonly externalThreadId: string; readonly webPath: string }
  | { readonly kind: "threads"; readonly webPath: "/threads" }
  | {
      readonly kind: "capture";
      readonly target?: "daily" | "inbox" | "clip" | undefined;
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
  | { readonly kind: "ask"; readonly webPath: "/ask" }
  | { readonly kind: "connect"; readonly webPath: "/connect" }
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
  ask: { kind: "ask", webPath: "/ask" },
  connect: { kind: "connect", webPath: "/connect" },
  trash: { kind: "trash", webPath: "/trash" },
};

function parseFragmentNodeId(hash: string): string | undefined {
  const rawHash = hash.replace(/^#/, "").trim();
  if (!rawHash) return undefined;
  const params = new URLSearchParams(rawHash);
  const nodeId = params.get("node")?.trim();
  return nodeId || undefined;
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
  const nodeId = parseFragmentNodeId(parsed.hash);
  const base = `/docs/${encodeURIComponent(documentId)}`;
  const webPath = nodeId ? `${base}?nodeId=${encodeURIComponent(nodeId)}` : base;
  return {
    kind: "document",
    documentId,
    ...(nodeId ? { nodeId } : {}),
    webPath,
  };
}

function parsePdfDeepLink(
  segments: readonly string[],
  trimmed: string,
): InkadeDeepLinkRoute | null {
  const documentId = segments[0]?.trim();
  if (!documentId) return null;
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
    return { kind: "threads", webPath: "/threads" };
  }
  const rawAde = segments[0]?.trim() ?? "";
  const parsedAde = adeKindSchema.safeParse(rawAde);
  const externalThreadId = segments.slice(1).join("/").trim();
  if (!parsedAde.success || !externalThreadId) {
    return null;
  }
  const adeKind: AdeKind = parsedAde.data;
  const qs = new URLSearchParams({
    ade: adeKind,
    threadId: externalThreadId,
  });
  return {
    kind: "thread",
    adeKind,
    externalThreadId,
    webPath: `/threads?${qs.toString()}`,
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
  if (host === "pdf") return parsePdfDeepLink(segments, trimmed);
  if (host === "thread" || host === "threads") return parseThreadDeepLink(host, segments);
  if (host === "capture" || host === "inbox") return parseCaptureOrInboxDeepLink(host, parsed);
  if (Object.hasOwn(STATIC_HOST_ROUTES, host)) {
    return STATIC_HOST_ROUTES[host as keyof typeof STATIC_HOST_ROUTES];
  }
  if (host === "settings") return parseSettingsDeepLink(segments);

  return null;
}

/**
 * Formats a typed `InkadeDeepLinkRoute` (excluding `webPath`) back into a canonical `inkade://` URI.
 */
export function formatInkadeDeepLink(
  route: DistributiveOmit<InkadeDeepLinkRoute, "webPath">,
): string {
  switch (route.kind) {
    case "daily": {
      const base = route.date
        ? `inkade://daily/${encodeURIComponent(route.date)}`
        : "inkade://daily";
      return route.nodeId ? `${base}?nodeId=${encodeURIComponent(route.nodeId)}` : base;
    }
    case "document": {
      const base = `inkade://doc/${encodeURIComponent(route.documentId)}`;
      return route.nodeId ? `${base}#node=${encodeURIComponent(route.nodeId)}` : base;
    }
    case "pdf": {
      if (route.page !== undefined) {
        return buildPdfCitationUri(
          route.documentId,
          route.page,
          route.rect ? [route.rect] : undefined,
        );
      }
      return `inkade://pdf/${encodeURIComponent(route.documentId)}`;
    }
    case "thread":
      return `inkade://thread/${encodeURIComponent(route.adeKind)}/${encodeURIComponent(route.externalThreadId)}`;
    case "threads":
      return "inkade://threads";
    case "capture":
    case "inbox": {
      const qs = new URLSearchParams();
      if (route.title) qs.set("title", route.title);
      if (route.text) qs.set("text", route.text);
      if (route.url) qs.set("url", route.url);
      if (route.kind === "capture") {
        if (route.spaceId) qs.set("spaceId", route.spaceId);
        if (route.target) qs.set("target", route.target);
      }
      const q = qs.toString();
      return q ? `inkade://${route.kind}?${q}` : `inkade://${route.kind}`;
    }
    case "tasks":
    case "library":
    case "graph":
    case "ask":
    case "connect":
    case "trash":
      return `inkade://${route.kind}`;
    case "settings":
      return route.section
        ? `inkade://settings/${encodeURIComponent(route.section)}`
        : "inkade://settings";
  }
}

/**
 * Extracts and validates a branded `DocumentId` from an internal `/docs/:id` or `inkade://doc/:id` href.
 * Rejects `/docs/new`, malformed encodings, and unprefixed IDs.
 */
export function parseInternalDocumentHref(href: string): DocumentId | null {
  const trimmed = href.trim();
  if (!trimmed) return null;

  let candidate: string | null = null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? "";
    const match = /^\/docs\/([^/]+)$/i.exec(pathOnly);
    if (match?.[1]) {
      candidate = safeDecodeUriComponent(match[1]).trim();
    }
  } else if (/^inkade:\/\/docs?\//i.test(trimmed)) {
    const route = parseInkadeDeepLink(trimmed);
    if (route?.kind === "document") {
      candidate = route.documentId.trim();
    }
  }

  if (!candidate || candidate.toLowerCase() === "new") {
    return null;
  }
  return isPrefixedId(ID_PREFIXES.document, candidate) ? candidate : null;
}
