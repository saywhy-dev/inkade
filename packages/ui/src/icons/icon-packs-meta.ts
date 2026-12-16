import type { InkadeSkinId } from "../control-ui/skin-ids.ts";
import type { InkadeIconPackId, InkadeIconPackPreference } from "./icon-types.ts";

export const INKADE_ICON_PACK_IDS = [
  "solar-linear",
  "solar-duotone",
  "lucide",
  "phosphor",
  "pixel",
] as const satisfies readonly InkadeIconPackId[];

export const INKADE_ICON_PACK_PREFERENCES = [
  "auto",
  ...INKADE_ICON_PACK_IDS,
] as const satisfies readonly InkadeIconPackPreference[];

export const DEFAULT_INKADE_ICON_PACK_ID: InkadeIconPackId = "solar-linear";

export const DEFAULT_INKADE_ICON_PACK_PREFERENCE: InkadeIconPackPreference = "auto";

/**
 * Curated default icon pack paired with each Control UI skin when the user selects "auto".
 */
export const SKIN_DEFAULT_ICON_PACKS: Readonly<Record<InkadeSkinId, InkadeIconPackId>> = {
  inkade: "solar-linear",
  minimal: "lucide",
  "modern-apple": "solar-duotone",
  linear: "lucide",
  sketch: "phosphor",
  cuicui: "solar-duotone",
  mastra: "lucide",
  rig: "lucide",
  xp: "pixel",
  "windows-98": "pixel",
};

export function isInkadeIconPackId(value: unknown): value is InkadeIconPackId {
  return (
    typeof value === "string" &&
    (INKADE_ICON_PACK_IDS as readonly string[]).includes(value)
  );
}

export function isInkadeIconPackPreference(value: unknown): value is InkadeIconPackPreference {
  return value === "auto" || isInkadeIconPackId(value);
}

export function resolveEffectiveIconPackId(
  preference: InkadeIconPackPreference,
  skinId: InkadeSkinId,
): InkadeIconPackId {
  if (preference === "auto") {
    return SKIN_DEFAULT_ICON_PACKS[skinId];
  }
  return preference;
}
