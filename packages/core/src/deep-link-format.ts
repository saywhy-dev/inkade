import { buildPdfCitationUri } from "./deep-link-citations.ts";
import {
  parseInkadeDeepLink,
  type DistributiveOmit,
  type InkadeDeepLinkRoute,
} from "./deep-link.ts";
import { ID_PREFIXES, isPrefixedId, type DocumentId } from "./ids-pure.ts";
import { safeDecodeUriComponent } from "./url-pure.ts";

function appendCommentFragment(base: string, commentId?: string): string {
  return commentId ? `${base}#comment=${encodeURIComponent(commentId)}` : base;
}

function formatCaptureOrInboxDeepLink(
  route: Extract<DistributiveOmit<InkadeDeepLinkRoute, "webPath">, { kind: "capture" | "inbox" }>,
): string {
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

function formatDocumentDeepLink(
  route: Extract<DistributiveOmit<InkadeDeepLinkRoute, "webPath">, { kind: "document" }>,
): string {
  const base = `inkade://doc/${encodeURIComponent(route.documentId)}`;
  const parts: string[] = [];
  if (route.nodeId) parts.push(`node=${encodeURIComponent(route.nodeId)}`);
  if (route.commentId) parts.push(`comment=${encodeURIComponent(route.commentId)}`);
  return parts.length > 0 ? `${base}#${parts.join("&")}` : base;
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
    case "document":
      return formatDocumentDeepLink(route);
    case "task":
      return appendCommentFragment(`inkade://task/${encodeURIComponent(route.taskId)}`, route.commentId);
    case "project":
      return appendCommentFragment(`inkade://project/${encodeURIComponent(route.projectId)}`, route.commentId);
    case "space":
      return `inkade://space/${encodeURIComponent(route.spaceId)}`;
    case "entity":
      return appendCommentFragment(
        `inkade://entity/${encodeURIComponent(route.entityType)}/${encodeURIComponent(route.entityId)}`,
        route.commentId,
      );
    case "pdf":
      return route.page !== undefined
        ? buildPdfCitationUri(route.documentId, route.page, route.rect ? [route.rect] : undefined)
        : `inkade://pdf/${encodeURIComponent(route.documentId)}`;
    case "thread":
      return `inkade://thread/${encodeURIComponent(route.adeKind)}/${encodeURIComponent(route.externalThreadId)}`;
    case "threads":
      return "inkade://threads";
    case "capture":
    case "inbox":
      return formatCaptureOrInboxDeepLink(route);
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
