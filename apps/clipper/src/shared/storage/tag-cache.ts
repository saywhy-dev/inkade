import {
  CLIPPER_TAG_CACHE_KEY,
  getLocalOnlyArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import type { CachedWorkspaceTags } from "./types.ts";

function parseTagCache(raw: unknown): CachedWorkspaceTags | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<CachedWorkspaceTags>;
  if (!Array.isArray(obj.tags) || typeof obj.fetchedAt !== "number") return null;
  const cleaned = (obj.tags as unknown[]).filter(
    (item): item is { readonly tag: string; readonly count: number } =>
      typeof item === "object" &&
      item !== null &&
      "tag" in item &&
      typeof item.tag === "string" &&
      "count" in item &&
      typeof item.count === "number",
  );
  return { tags: cleaned, fetchedAt: obj.fetchedAt };
}

export async function saveCachedWorkspaceTags(
  tags: readonly { readonly tag: string; readonly count: number }[],
): Promise<void> {
  const payload: CachedWorkspaceTags = {
    tags: tags.slice(0, 60),
    fetchedAt: Date.now(),
  };
  await writeStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY, payload);
}

export async function loadCachedWorkspaceTags(): Promise<CachedWorkspaceTags | null> {
  return readStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY, parseTagCache);
}

export async function clearCachedWorkspaceTags(): Promise<void> {
  await removeStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY);
}
