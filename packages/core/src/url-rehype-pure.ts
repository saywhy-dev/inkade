import { isSafeExportHref, isSafeExportSrc } from "./utils/url.ts";

const HAST_URL_ATTRIBUTES = [
  ["a", "href"],
  ["a", "xlinkhref"],
  ["a", "xlink:href"],
  ["area", "href"],
  ["link", "href"],
  ["use", "href"],
  ["use", "xlinkhref"],
  ["use", "xlink:href"],
  ["img", "src"],
  ["source", "src"],
  ["video", "src"],
  ["audio", "src"],
  ["iframe", "src"],
  ["embed", "src"],
  ["object", "data"],
  ["form", "action"],
  ["form", "formaction"],
  ["button", "formaction"],
  ["input", "formaction"],
] as const;

interface HastLikeNode {
  readonly tagName?: unknown;
  readonly properties?: Record<string, unknown>;
  readonly children?: unknown;
}

/**
 * Rehype-compatible transformer that drops every `href`/`src`/`data`/`action`/`formaction`
 * attribute whose value fails the export allowlist, including `javascript:`, `vbscript:`,
 * `data:text/html`, `data:image/svg+xml` and whitespace/entity obfuscations.
 */
export function sanitizeHastUrlAttributes(tree: unknown): void {
  if (!tree || typeof tree !== "object") return;
  const node = tree as HastLikeNode;
  const tagName = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
  const properties = node.properties;
  if (properties && tagName) {
    for (const propKey of Object.keys(properties)) {
      const lowerAttr = propKey.toLowerCase();
      const matched = HAST_URL_ATTRIBUTES.some(
        ([allowedTag, attribute]) => allowedTag === tagName && attribute === lowerAttr,
      );
      if (!matched) continue;
      const current = properties[propKey];
      if (typeof current !== "string") continue;
      const safe =
        lowerAttr === "src" || lowerAttr === "data"
          ? isSafeExportSrc(current)
          : isSafeExportHref(current);
      if (!safe) delete properties[propKey];
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      sanitizeHastUrlAttributes(child);
    }
  }
}

/** Unified plugin wrapper so exporters can `.use(rehypeSafeUrlAttributes)`. */
export function rehypeSafeUrlAttributes(): (tree: unknown) => void {
  return (tree: unknown) => sanitizeHastUrlAttributes(tree);
}
