import { createHash } from "node:crypto";
import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  utf8ByteLength,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type PublicSite,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type PublicSiteSpaceInfo,
  type Space,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { BoundedLruCache } from "../../lib/bounded-cache.ts";
import { sanitizeForwardedPrefix } from "../../lib/forwarded-origin.ts";

/** Resolves the configured/forwarded sub-path prefix used by public share/site URLs. */
export function resolvePublicBasePath(explicit?: string | null): string {
  return sanitizeForwardedPrefix(explicit ?? process.env.INKADE_BASE_PATH ?? "");
}

/** The concrete kernel every public-garden read path resolves its stores through. */
export type PublicSiteServiceKernel = InkadeDbKernel;

export interface GardenDocsSelection {
  readonly activeSpaces: readonly Space[];
  readonly schemas: Awaited<
    ReturnType<PublicSiteServiceKernel["object"]["listPropertySchemas"]>
  > | null;
  readonly matchingDocs: readonly DocumentSummary[];
  readonly docsWatermark: string;
  /** Approximate retained bytes of the WeakMap-attached `PublicWikilinkKeySet`. */
  readonly wikilinkKeySetBytes?: number | undefined;
}

import type { PublicWikilinkKeySet } from "../public-view-renderer.ts";

export interface ResolvedGardenContext {
  readonly site: PublicSite;
  readonly meta: PublicSiteMeta;
  readonly spaces: readonly PublicSiteSpaceInfo[];
  readonly schemaFields: readonly PropertyFieldDefinition[];
  readonly visibleDocs: readonly DocumentSummary[];
  readonly visibleSummaries: readonly PublicSiteDocSummary[];
  readonly sanitizedSummaryDocs: readonly DocumentSummary[];
  readonly wikilinkKeySet: PublicWikilinkKeySet;
}

export interface CachedPublicJsonResponse<T> {
  readonly payload: T;
  readonly jsonBody: string;
  readonly etag: string;
  readonly cacheHit: boolean;
}

export interface CachedPublicFeedResponse {
  readonly xml: string;
  readonly etag: string;
  readonly cacheHit: boolean;
}

export interface CachedSiteValue<V> {
  readonly siteId: string;
  readonly value: V;
}

export interface CachedSerializedJsonValue {
  readonly jsonBody: string;
  readonly etag: string;
}

export interface CachedSerializedFeedValue {
  readonly xml: string;
  readonly etag: string;
}

export interface PublicSiteCacheSet {
  /** Cheapest possible invalidation index for a garden's document selection. */
  readonly selectionCache: BoundedLruCache<string, CachedSiteValue<GardenDocsSelection>>;
  readonly siteIndexCache: BoundedLruCache<string, CachedSiteValue<CachedSerializedJsonValue>>;
  readonly siteDocCache: BoundedLruCache<string, CachedSiteValue<CachedSerializedJsonValue>>;
  readonly feedCache: BoundedLruCache<string, CachedSiteValue<CachedSerializedFeedValue>>;
}

export interface PublicSiteBucketStats {
  readonly entries: number;
  readonly totalBytes: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
}

export interface PublicSiteCacheStats {
  readonly selection: PublicSiteBucketStats;
  readonly siteIndex: PublicSiteBucketStats;
  readonly siteDoc: PublicSiteBucketStats;
  readonly feed: PublicSiteBucketStats;
  readonly totalBytes: number;
}

export interface PublicSiteServiceOptions {
  readonly cacheMaxEntries?: number | undefined;
  readonly selectionCacheMaxBytes?: number | undefined;
  readonly siteIndexCacheMaxBytes?: number | undefined;
  readonly siteDocCacheMaxBytes?: number | undefined;
  readonly feedCacheMaxBytes?: number | undefined;
}

export const PUBLIC_SITE_CACHE_MAX_ENTRIES = 128;
export const PUBLIC_SITE_SELECTION_CACHE_MAX_BYTES = 4 * 1024 * 1024;
export const PUBLIC_SITE_INDEX_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const PUBLIC_SITE_DOC_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const PUBLIC_SITE_FEED_CACHE_MAX_BYTES = 4 * 1024 * 1024;

const CACHE_ENTRY_OVERHEAD_BYTES = 128;

export function estimateCachedJsonBytes(
  entry: CachedSiteValue<CachedSerializedJsonValue>,
  key: string,
): number {
  return (
    CACHE_ENTRY_OVERHEAD_BYTES +
    key.length +
    entry.siteId.length +
    utf8ByteLength(entry.value.jsonBody) +
    entry.value.etag.length
  );
}

export function estimateCachedFeedBytes(
  entry: CachedSiteValue<CachedSerializedFeedValue>,
  key: string,
): number {
  return (
    CACHE_ENTRY_OVERHEAD_BYTES +
    key.length +
    entry.siteId.length +
    utf8ByteLength(entry.value.xml) +
    entry.value.etag.length
  );
}

function estimatePropertyValueBytes(propVal: unknown, depth = 0): number {
  if (depth > 4) return 32;
  if (typeof propVal === "string") return 16 + propVal.length * 2;
  if (typeof propVal === "number" || typeof propVal === "boolean") return 16;
  if (propVal === null || propVal === undefined) return 8;
  if (Array.isArray(propVal)) {
    const cap = Math.min(propVal.length, 64);
    let total = 32;
    for (let i = 0; i < cap; i += 1) {
      total += estimatePropertyValueBytes(propVal[i], depth + 1);
    }
    if (propVal.length > cap) {
      total += (propVal.length - cap) * 32;
    }
    return total;
  }
  if (typeof propVal === "object") {
    const entries = Object.entries(propVal);
    const cap = Math.min(entries.length, 64);
    let total = 48;
    for (let i = 0; i < cap; i += 1) {
      const entry = entries[i];
      if (!entry) continue;
      total += 24 + entry[0].length * 2 + estimatePropertyValueBytes(entry[1], depth + 1);
    }
    if (entries.length > cap) {
      total += (entries.length - cap) * 48;
    }
    return total;
  }
  return 32;
}

export function estimateGardenSelectionBytes(
  entry: CachedSiteValue<GardenDocsSelection>,
  key: string,
): number {
  const sel = entry.value;
  let bytes =
    CACHE_ENTRY_OVERHEAD_BYTES +
    key.length +
    entry.siteId.length +
    sel.docsWatermark.length +
    (sel.wikilinkKeySetBytes ?? 0);
  for (const space of sel.activeSpaces) {
    bytes += 96 + space.id.length + space.name.length + space.slug.length;
  }
  if (sel.schemas) {
    for (const schema of sel.schemas) {
      bytes += 128 + schema.fields.length * 160;
    }
  }
  for (const doc of sel.matchingDocs) {
    bytes +=
      256 +
      doc.id.length +
      doc.title.length * 2 +
      doc.slug.length +
      doc.excerpt.length * 2 +
      (doc.sourceUrl?.length ?? 0);
    for (const tag of doc.tags) {
      bytes += 16 + tag.length * 2;
    }
    if (doc.properties) {
      for (const [propKey, propVal] of Object.entries(doc.properties)) {
        bytes += 32 + propKey.length * 2 + estimatePropertyValueBytes(propVal);
      }
    }
  }
  return bytes;
}

export function buildStrongEtag(content: string): string {
  const hash = createHash("sha256").update(content).digest("base64url").slice(0, 27);
  return `"${hash}"`;
}

export function sanitizeExposedFieldKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const rawKey of keys) {
    const key = rawKey.trim();
    if (!key || key.startsWith("_") || INTERNAL_HIDDEN_PROPERTY_KEYS.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    clean.push(key);
  }
  return clean;
}

export function toPublicMeta(site: PublicSite): PublicSiteMeta {
  return {
    id: site.id,
    slug: site.slug,
    title: site.title,
    subtitle: site.subtitle,
    sourceType: site.sourceType,
    sourceId: site.sourceId,
    exposedFields: site.exposedFields,
    enableRss: site.enableRss,
    createdAt: site.createdAt,
    updatedAt: site.updatedAt,
  };
}
