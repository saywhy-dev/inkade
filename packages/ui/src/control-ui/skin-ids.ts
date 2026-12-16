export const INKADE_SKIN_IDS = [
  "inkade",
  "minimal",
  "modern-apple",
  "linear",
  "sketch",
  "cuicui",
  "mastra",
  "rig",
  "xp",
  "windows-98",
] as const;

export type InkadeSkinId = (typeof INKADE_SKIN_IDS)[number];

/**
 * Skins that deliberately ignore the app's light/dark surface and always paint a classic light UI.
 * Their subtrees must be excluded from `.dark`-keyed utility variants, otherwise dark-only text
 * shades land on a light classic window (measured 1.10:1 for `indigo-300` on the Win98 face).
 * (`xp` defines its own `.dark[data-skin="xp"]` palette in `vendor/skins/xp/theme.css`.)
 */
export const INKADE_FIXED_LIGHT_SKIN_IDS = ["windows-98"] as const satisfies readonly InkadeSkinId[];

export function isFixedLightInkadeSkin(skinId: InkadeSkinId): boolean {
  return (INKADE_FIXED_LIGHT_SKIN_IDS as readonly InkadeSkinId[]).includes(skinId);
}

export function isInkadeSkinId(value: unknown): value is InkadeSkinId {
  return typeof value === "string" && (INKADE_SKIN_IDS as readonly string[]).includes(value);
}

export const DEFAULT_INKADE_SKIN_ID: InkadeSkinId = "inkade";
