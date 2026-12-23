import {
  RICH_WEB_APP_BLOCK_PRESETS,
  type SiteCapabilityTag,
  type SiteExtractorCategory,
  type SiteExtractorCatalogEntry,
} from "../../shared/site-extractor-catalog.ts";
import type { ClipperTranslateFn } from "../../shared/clipper-ui-helpers.ts";

export type SiteFilterCategory = "all" | SiteExtractorCategory;

export const PRESET_DOMAINS = new Set<string>(RICH_WEB_APP_BLOCK_PRESETS.map((p) => p.domain));
export const GENERIC_EXTRACTOR_KEY = "defuddle-full";

const SITE_NAME_KEYS = {
  wechat: "clipper.sitesNameWechat",
  zhihu: "clipper.sitesNameZhihu",
  xiaohongshu: "clipper.sitesNameXiaohongshu",
  jike: "clipper.sitesNameJike",
  douban: "clipper.sitesNameDouban",
  v2ex: "clipper.sitesNameV2ex",
  xiaoyuzhou: "clipper.sitesNameXiaoyuzhou",
  youtube: "clipper.sitesNameYoutube",
  bilibili: "clipper.sitesNameBilibili",
  sspai: "clipper.sitesNameSspai",
  chatgpt: "clipper.sitesNameChatgpt",
  claude: "clipper.sitesNameClaude",
  gemini: "clipper.sitesNameGemini",
  grok: "clipper.sitesNameGrok",
  x: "clipper.sitesNameX",
  threads: "clipper.sitesNameThreads",
  bluesky: "clipper.sitesNameBluesky",
  mastodon: "clipper.sitesNameMastodon",
  linkedin: "clipper.sitesNameLinkedin",
  github: "clipper.sitesNameGithub",
  hackernews: "clipper.sitesNameHackernews",
  reddit: "clipper.sitesNameReddit",
  discourse: "clipper.sitesNameDiscourse",
  leetcode: "clipper.sitesNameLeetcode",
  lwn: "clipper.sitesNameLwn",
  arxiv: "clipper.sitesNameArxiv",
  mdn: "clipper.sitesNameMdn",
  medium: "clipper.sitesNameMedium",
  substack: "clipper.sitesNameSubstack",
  nytimes: "clipper.sitesNameNytimes",
  wikipedia: "clipper.sitesNameWikipedia",
  c2wiki: "clipper.sitesNameC2wiki",
  steam: "clipper.sitesNameSteam",
  gmail: "clipper.sitesNameGmail",
} as const satisfies Record<string, `clipper.sitesName${string}`>;

export const CAPABILITY_KEYS: Readonly<Record<SiteCapabilityTag, string>> = {
  feedTarget: "clipper.sitesCapFeedTarget",
  lazyImages: "clipper.sitesCapLazyImages",
  latexMath: "clipper.sitesCapLatexMath",
  carousel: "clipper.sitesCapCarousel",
  subjectCard: "clipper.sitesCapSubjectCard",
  subtleAppends: "clipper.sitesCapSubtleAppends",
  audioStream: "clipper.sitesCapAudioStream",
  transcript: "clipper.sitesCapTranscript",
  antiHotlink: "clipper.sitesCapAntiHotlink",
  threads: "clipper.sitesCapThreads",
  multiTurnAi: "clipper.sitesCapMultiTurnAi",
  comments: "clipper.sitesCapComments",
  structuredMeta: "clipper.sitesCapStructuredMeta",
  cleanProse: "clipper.sitesCapCleanProse",
  bbcode: "clipper.sitesCapBbcode",
};

export function resolveSiteDisplayName(t: ClipperTranslateFn, siteId: string): string {
  if (Object.hasOwn(SITE_NAME_KEYS, siteId)) {
    return t(SITE_NAME_KEYS[siteId as keyof typeof SITE_NAME_KEYS]);
  }
  return siteId;
}

export function resolveDnrDisplayName(t: ClipperTranslateFn, brand: string): string {
  if (Object.hasOwn(SITE_NAME_KEYS, brand)) {
    return t(SITE_NAME_KEYS[brand as keyof typeof SITE_NAME_KEYS]);
  }
  return brand;
}

export function parseDomainsText(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\r\n,]+/)
        .map((line) => line.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function getTierBadgeVariant(
  tier: SiteExtractorCatalogEntry["tier"],
): "default" | "secondary" | "outline" {
  if (tier === "inkade") return "default";
  if (tier === "defuddle") return "secondary";
  return "outline";
}

export function getTierLabelKey(
  tier: SiteExtractorCatalogEntry["tier"],
): "clipper.sitesTierInkade" | "clipper.sitesTierDefuddle" | "clipper.sitesTierRule" {
  if (tier === "inkade") return "clipper.sitesTierInkade";
  if (tier === "defuddle") return "clipper.sitesTierDefuddle";
  return "clipper.sitesTierRule";
}
