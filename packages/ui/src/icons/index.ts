export {
  AntigravityLogo,
  ClaudeCodeLogo,
  CodexLogo,
  CopilotLogo,
  CursorLogo,
  GeminiLogo,
  InkadeLogo,
  McpLogo,
  OpenCodeLogo,
  PiLogo,
  type BrandIconProps,
} from "./BrandIcons.tsx";
export { INKADE_ICON_NAMES, type InkadeIconName } from "./catalog.ts";
export {
  InkadeIcon,
  useIconPack,
  type InkadeDynamicIconProps,
} from "./context.tsx";
export {
  HOST_BRAND_MAP,
  HOST_BRAND_REGISTRY,
  HostBrandIcon,
  KNOWN_BRAND_HOST_KINDS,
  normalizeHostSlug,
  resolveHostBrand,
  type HostBadgeTone,
  type HostBrandDescriptor,
  type HostBrandIconComponent,
  type HostBrandIconProps,
} from "./host-registry.tsx";
export {
  DEFAULT_INKADE_ICON_PACK_ID,
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  INKADE_ICON_PACK_IDS,
  INKADE_ICON_PACK_PREFERENCES,
  isInkadeIconPackId,
  isInkadeIconPackPreference,
  resolveEffectiveIconPackId,
  SKIN_DEFAULT_ICON_PACKS,
} from "./icon-packs-meta.ts";
export type {
  InkadeIconComponent,
  InkadeIconContextValue,
  InkadeIconPack,
  InkadeIconPackId,
  InkadeIconPackPreference,
  InkadeIconProps,
} from "./icon-types.ts";
export * from "./semantic-icons.ts";
export {
  resolveSiteBrandByHostname,
  resolveSiteBrandsFromTriggers,
  SITE_BRAND_IDS,
  SITE_BRAND_META,
  SiteBrandIcon,
  SiteBrandMosaic,
  SiteBrandTile,
  type SiteBrandIconProps,
  type SiteBrandId,
  type SiteBrandMeta,
  type SiteBrandMosaicProps,
  type SiteBrandTileProps,
  type SiteTriggerLike,
} from "./SiteBrandIcons.tsx";
export type { SolarCustomIconProps } from "./SolarCustomIcons.tsx";
