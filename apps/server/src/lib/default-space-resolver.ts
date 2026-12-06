import { InkadeError, type Space, type SpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";

export type DefaultSpacePreset = "inbox" | "research" | "daily";

const PRESET_TO_SEED_ID: Readonly<Record<DefaultSpacePreset, SpaceId>> = {
  inbox: DEFAULT_SPACE_IDS.inbox,
  research: DEFAULT_SPACE_IDS.research,
  daily: DEFAULT_SPACE_IDS.daily,
};

export interface ResolveTargetSpaceOptions {
  readonly preferredSpaceId?: SpaceId | null | undefined;
  readonly preferredPresets?: readonly DefaultSpacePreset[] | undefined;
  readonly fallbackKind?: Space["defaultKind"] | undefined;
  readonly allowArchivedPreferred?: boolean | undefined;
  readonly allowFirstActiveFallback?: boolean | undefined;
}

/**
 * Resolves the target Space according to caller preference, canonical workspace preset slugs/IDs,
 * matching default kind, and optional active-space fallback.
 */
export function resolveFallbackSpace(
  allSpaces: readonly Space[],
  options: ResolveTargetSpaceOptions = {},
): Space | null {
  const active = allSpaces.filter((space) => space.archivedAt === null);

  if (options.preferredSpaceId) {
    const pool = options.allowArchivedPreferred ? allSpaces : active;
    const explicit = pool.find((space) => space.id === options.preferredSpaceId);
    if (explicit) return explicit;
  }

  for (const preset of options.preferredPresets ?? []) {
    const seedId = PRESET_TO_SEED_ID[preset];
    const matched =
      active.find((space) => space.id === seedId) ??
      active.find((space) => space.slug === preset);
    if (matched) return matched;
  }

  if (options.fallbackKind) {
    const byKind = active.find((space) => space.defaultKind === options.fallbackKind);
    if (byKind) return byKind;
  }

  if (options.allowFirstActiveFallback !== false) {
    return active[0] ?? null;
  }
  return null;
}

export function resolveTargetSpaceOrThrow(
  allSpaces: readonly Space[],
  options: ResolveTargetSpaceOptions & { readonly notFoundMessage?: string | undefined },
): Space {
  const found = resolveFallbackSpace(allSpaces, options);
  if (!found) {
    throw new InkadeError("NOT_FOUND", options.notFoundMessage ?? "No target space available");
  }
  return found;
}
