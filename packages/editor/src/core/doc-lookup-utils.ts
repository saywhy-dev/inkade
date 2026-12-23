import { safeDecodeUriComponent } from "@inkade/core/pure";

/**
 * Parses internal document routes (`/docs/:id` or `inkade://doc/:id`), returning null for
 * external URLs or the `/docs/new` composer route.
 */
export function parseInternalDocHref(href: string | undefined): string | null {
  if (!href) return null;
  const match = /^\/docs\/([^/?#]+)|^inkade:\/\/doc\/([^/?#]+)/i.exec(href);
  if (!match) return null;
  const docId = safeDecodeUriComponent(match[1] ?? match[2] ?? "");
  return docId && docId !== "new" ? docId : null;
}

/**
 * Builds a case-insensitive lookup index keyed by document title, slug, and id.
 */
export function buildDocsByKeyIndex<
  T extends { readonly id: string; readonly slug: string; readonly title: string },
>(docs: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const doc of docs) {
    const titleKey = doc.title.trim().toLowerCase();
    const slugKey = doc.slug.trim().toLowerCase();
    const idKey = doc.id.trim().toLowerCase();
    if (titleKey) map.set(titleKey, doc);
    if (slugKey) map.set(slugKey, doc);
    if (idKey) map.set(idKey, doc);
  }
  return map;
}

export function lookupDocByKey<T>(
  docsByKey: ReadonlyMap<string, T> | undefined,
  rawKey: string | null | undefined,
): T | undefined {
  if (!docsByKey || !rawKey) return undefined;
  const normalized = rawKey.trim().toLowerCase();
  return normalized ? docsByKey.get(normalized) : undefined;
}
