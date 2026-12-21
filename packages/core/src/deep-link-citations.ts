import {
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type EntityCommentId,
  type OutlineNodeId,
} from "./ids-pure.ts";
import { CORE_ENTITY_TYPES } from "./domain-constants-pure.ts";
import type { EntityRef } from "./types/common.ts";
import type { ParsedPdfCitationUri, PdfRect } from "./types/pdf.ts";
import { safeDecodeUriComponent } from "./url-pure.ts";

/**
 * Formats a viewport-independent PDF citation URI (`inkade://pdf/{docId}#page=N&rect=x,y,w,h`).
 */
export function buildPdfCitationUri(
  docId: DocumentId | string,
  page: number,
  rects?: readonly PdfRect[],
): string {
  const base = `inkade://pdf/${docId}#page=${Math.max(1, Math.floor(page))}`;
  const first = rects?.[0];
  if (!first) return base;
  const r = [first.x, first.y, first.width, first.height]
    .map((n) => Number(n.toFixed(4)))
    .join(",");
  return `${base}&rect=${r}`;
}

/**
 * Parses and validates a PDF citation URI (`inkade://pdf/{docId}#page=N[&rect=...]`),
 * enforcing `doc_*` prefix branding on `docId`.
 */
export function parsePdfCitationUri(uri: string): ParsedPdfCitationUri | null {
  const match = /^inkade:\/\/pdf\/([^#/?\s]+)#([^?\s]+)/i.exec(uri.trim());
  if (!match?.[1] || !match[2]) return null;
  const rawDocId = safeDecodeUriComponent(match[1]).trim();
  if (!isPrefixedId(ID_PREFIXES.document, rawDocId)) return null;

  const params = new URLSearchParams(match[2]);
  const pageRaw = Number.parseInt(params.get("page") ?? "", 10);
  if (!Number.isFinite(pageRaw) || pageRaw < 1) return null;

  let rect: PdfRect | null = null;
  const rectRaw = params.get("rect");
  if (rectRaw) {
    const parts = rectRaw.split(",").map((s) => Number.parseFloat(s));
    const [x = 0, y = 0, width = 0, height = 0] = parts;
    if (
      parts.length === 4 &&
      parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
    ) {
      rect = { x, y, width, height };
    }
  }

  return {
    docId: rawDocId,
    page: pageRaw,
    rect,
  };
}

/**
 * Formats an Outliner node deep link (`inkade://doc/{docId}#node={nodeId}`).
 */
export function buildOutlineBlockDeepLink(
  docId: DocumentId | string,
  nodeId: OutlineNodeId | string,
): string {
  return `inkade://doc/${docId}#node=${nodeId}`;
}

/**
 * Parses and validates an Outliner block deep link (`inkade://doc/{docId}#node={nodeId}`),
 * enforcing `doc_*` and `nod_*` prefix branding.
 */
export function parseOutlineBlockDeepLink(
  uri: string,
): { readonly docId: DocumentId; readonly nodeId: OutlineNodeId } | null {
  const match = /^inkade:\/\/doc\/([^#/?\s]+)#node=([^\s&]+)/i.exec(uri.trim());
  if (!match?.[1] || !match[2]) return null;
  const rawDocId = safeDecodeUriComponent(match[1]).trim();
  const rawNodeId = safeDecodeUriComponent(match[2]).trim();
  if (!isPrefixedId(ID_PREFIXES.document, rawDocId)) return null;
  if (!isPrefixedId(ID_PREFIXES.outlineNode, rawNodeId)) return null;
  return {
    docId: rawDocId,
    nodeId: rawNodeId,
  };
}

/**
 * Formats a generalized entity-comment deep link (`inkade://entity/{entityType}/{entityId}#comment={commentId}`).
 */
export function buildEntityCommentDeepLink(
  target: EntityRef,
  commentId: EntityCommentId | string,
): string {
  return `inkade://entity/${encodeURIComponent(target.entityType)}/${encodeURIComponent(target.entityId)}#comment=${encodeURIComponent(commentId)}`;
}

/**
 * Parses a generalized entity-comment deep link (`inkade://entity/{entityType}/{entityId}#comment={commentId}`).
 */
export function parseEntityCommentDeepLink(
  uri: string,
): { readonly target: EntityRef; readonly commentId: EntityCommentId } | null {
  const match = /^inkade:\/\/entity\/([^#/?\s]+)\/([^#/?\s]+)#comment=([^\s&]+)/i.exec(uri.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const rawEntityType = safeDecodeUriComponent(match[1]).trim();
  if (!CORE_ENTITY_TYPES.is(rawEntityType)) return null;
  const entityId = safeDecodeUriComponent(match[2]).trim();
  const commentId = safeDecodeUriComponent(match[3]).trim();
  if (!entityId || !isPrefixedId(ID_PREFIXES.entityComment, commentId)) return null;
  return {
    target: { entityType: rawEntityType, entityId },
    commentId,
  };
}
