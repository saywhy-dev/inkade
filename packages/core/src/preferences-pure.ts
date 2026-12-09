/**
 * Zod-free preference constants and guards. Lightweight clients can read canonical skin /
 * icon-pack ids and validate enum values without evaluating the preference Zod schemas.
 */

export const UI_SKIN_IDS = [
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
export type UiSkinIdPref = (typeof UI_SKIN_IDS)[number];

export const ICON_PACK_PREFERENCES = [
  "auto",
  "solar-linear",
  "solar-duotone",
  "lucide",
  "phosphor",
  "pixel",
] as const;
export type IconPackPreferencePref = (typeof ICON_PACK_PREFERENCES)[number];

export function isEnumValue<const T extends readonly string[]>(
  allowed: T,
  value: unknown,
): value is T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function makeEnumGuard<const T extends readonly string[]>(
  allowed: T,
): (value: unknown) => value is T[number] {
  return (value: unknown): value is T[number] => isEnumValue(allowed, value);
}
