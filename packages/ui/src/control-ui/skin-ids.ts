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

export function isInkadeSkinId(value: unknown): value is InkadeSkinId {
  return typeof value === "string" && (INKADE_SKIN_IDS as readonly string[]).includes(value);
}

export const DEFAULT_INKADE_SKIN_ID: InkadeSkinId = "inkade";
