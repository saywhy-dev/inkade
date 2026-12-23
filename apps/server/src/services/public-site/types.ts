import { createHash } from "node:crypto";
import {
  INTERNAL_HIDDEN_PROPERTY_KEYS,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type PublicSite,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type PublicSitePayload,
  type PublicSiteDocumentPayload,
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

export interface PublicSiteCacheSet {
  /** Cheapest possible invalidation index for a garden's document selection. */
  readonly selectionCache: BoundedLruCache<string, CachedSiteValue<GardenDocsSelection>>;
  readonly siteIndexCache: BoundedLruCache<
    string,
    CachedSiteValue<{
      readonly payload: PublicSitePayload;
      readonly jsonBody: string;
      readonly etag: string;
    }>
  >;
  readonly siteDocCache: BoundedLruCache<
    string,
    CachedSiteValue<{
      readonly payload: PublicSiteDocumentPayload;
      readonly jsonBody: string;
      readonly etag: string;
    }>
  >;
  readonly feedCache: BoundedLruCache<
    string,
    CachedSiteValue<{
      readonly xml: string;
      readonly etag: string;
    }>
  >;
}

export const PUBLIC_SITE_CACHE_MAX_ENTRIES = 128;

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
