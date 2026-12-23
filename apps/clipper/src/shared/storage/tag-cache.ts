import {
  CLIPPER_TAG_CACHE_KEY,
  getLocalOnlyArea,
  readStored,
  removeStored,
  writeStored,
} from "./area.ts";
import { loadActiveClipperScopeKey } from "./scope.ts";
import type { CachedWorkspaceTags } from "./types.ts";

export function parseCachedWorkspaceTags(raw: unknown): CachedWorkspaceTags | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Partial<CachedWorkspaceTags>;
  if (!Array.isArray(obj.tags) || typeof obj.fetchedAt !== "number" || !Number.isFinite(obj.fetchedAt)) {
    return null;
  }
  const cleaned = (obj.tags as unknown[]).filter(
    (item): item is { readonly tag: string; readonly count: number } =>
      typeof item === "object" &&
      item !== null &&
      !Array.isArray(item) &&
      "tag" in item &&
      typeof item.tag === "string" &&
      "count" in item &&
      typeof item.count === "number" &&
      Number.isFinite(item.count) &&
      item.count >= 0,
  );
  const scopeKey =
    typeof obj.scopeKey === "string" && obj.scopeKey.trim().length > 0
      ? obj.scopeKey.trim()
      : undefined;
  return {
    tags: cleaned,
    fetchedAt: obj.fetchedAt,
    ...(scopeKey !== undefined ? { scopeKey } : {}),
  };
}

export async function saveCachedWorkspaceTags(
  tags: readonly { readonly tag: string; readonly count: number }[],
  explicitScopeKey?: string | null,
): Promise<void> {
  const activeScope =
    explicitScopeKey !== undefined ? explicitScopeKey : await loadActiveClipperScopeKey();
  const payload: CachedWorkspaceTags = {
    tags: tags.slice(0, 60),
    fetchedAt: Date.now(),
    ...(activeScope !== null ? { scopeKey: activeScope } : {}),
  };
  await writeStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY, payload);
}

export async function loadCachedWorkspaceTags(): Promise<CachedWorkspaceTags | null> {
  const activeScope = await loadActiveClipperScopeKey();
  if (activeScope === null) return null;
  const cached = await readStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY, parseCachedWorkspaceTags);
  if (!cached) return null;
  if (cached.scopeKey !== undefined && cached.scopeKey !== activeScope) {
    return null;
  }
  return cached;
}

export async function clearCachedWorkspaceTags(): Promise<void> {
  await removeStored(getLocalOnlyArea(), CLIPPER_TAG_CACHE_KEY);
}
