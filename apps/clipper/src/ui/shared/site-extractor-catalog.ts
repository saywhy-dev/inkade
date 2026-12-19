import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import type { ClipperTemplate } from "@inkade/core";
import { resolveSiteBrandByHostname, type SiteBrandId } from "@inkade/ui/icons";
import { ANTI_HOTLINK_CDN_SPECS, type AntiHotlinkCdnSpec } from "../../shared/extension-manifest-meta.ts";
import { isHostnameBlocked } from "../../shared/hostname-match.ts";

export type SiteExtractorCategory = "chinese" | "social" | "ai" | "tech" | "reading";

export type SiteExtractorTier = "inkade" | "defuddle" | "rule";

export type SiteCapabilityTag =
  | "feedTarget"
  | "lazyImages"
  | "latexMath"
  | "carousel"
  | "subjectCard"
  | "subtleAppends"
  | "audioStream"
  | "transcript"
  | "antiHotlink"
  | "threads"
  | "multiTurnAi"
  | "comments"
  | "structuredMeta"
  | "cleanProse"
  | "bbcode";

export interface SiteExtractorCatalogEntry {
  readonly id: string;
  readonly brand: SiteBrandId;
  readonly category: SiteExtractorCategory;
  readonly tier: SiteExtractorTier;
  /** Exact runtime extractor identifier (e.g. `adapter:wechat` or `defuddle:chatgpt`). */
  readonly extractorKey: string;
  readonly domains: readonly string[];
  readonly capabilities: readonly SiteCapabilityTag[];
  readonly hasDnrProtection?: boolean | undefined;
  readonly linkedTemplateId?: string | undefined;
  readonly sampleUrl: string;
}

/**
 * Unified catalog of all 34 supported site integrations:
 * - 8 Inkade Custom Adapters (covering 9 primary platforms incl. YouTube & Bilibili)
 * - 26 Defuddle built-in extractors across 22 additional platforms
 * - Dedicated template/anti-hotlink rules (arXiv, MDN, SSPAI)
 */
export const SITE_EXTRACTOR_CATALOG: readonly SiteExtractorCatalogEntry[] = [
  // --- Inkade Custom Adapters (Chinese Content & Media) ---
  {
    id: "wechat",
    brand: "wechat",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:wechat",
    domains: ["mp.weixin.qq.com"],
    capabilities: ["lazyImages", "antiHotlink", "cleanProse"],
    hasDnrProtection: true,
    linkedTemplateId: "tpl_social_post",
    sampleUrl: "https://mp.weixin.qq.com/s/example",
  },
  {
    id: "zhihu",
    brand: "zhihu",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:zhihu",
    domains: ["zhihu.com", "zhuanlan.zhihu.com"],
    capabilities: ["feedTarget", "latexMath", "antiHotlink"],
    hasDnrProtection: true,
    linkedTemplateId: "tpl_social_post",
    sampleUrl: "https://zhuanlan.zhihu.com/p/123456",
  },
  {
    id: "xiaohongshu",
    brand: "xiaohongshu",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:xiaohongshu",
    domains: ["xiaohongshu.com"],
    capabilities: ["feedTarget", "carousel", "antiHotlink"],
    hasDnrProtection: true,
    linkedTemplateId: "tpl_social_post",
    sampleUrl: "https://www.xiaohongshu.com/explore/example",
  },
  {
    id: "jike",
    brand: "jike",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:jike",
    domains: ["okjike.com", "web.okjike.com", "m.okjike.com"],
    capabilities: ["feedTarget", "carousel"],
    linkedTemplateId: "tpl_social_post",
    sampleUrl: "https://web.okjike.com/originalPost/example",
  },
  {
    id: "douban",
    brand: "douban",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:douban",
    domains: ["douban.com", "book.douban.com", "movie.douban.com", "music.douban.com"],
    capabilities: ["subjectCard", "antiHotlink", "cleanProse"],
    hasDnrProtection: true,
    sampleUrl: "https://movie.douban.com/subject/1292052/",
  },
  {
    id: "v2ex",
    brand: "v2ex",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:v2ex",
    domains: ["v2ex.com"],
    capabilities: ["subtleAppends", "comments"],
    sampleUrl: "https://www.v2ex.com/t/1000000",
  },
  {
    id: "xiaoyuzhou",
    brand: "xiaoyuzhou",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:xiaoyuzhou",
    domains: ["xiaoyuzhoufm.com"],
    capabilities: ["audioStream", "structuredMeta"],
    sampleUrl: "https://www.xiaoyuzhoufm.com/episode/example",
  },
  {
    id: "youtube",
    brand: "youtube",
    category: "reading",
    tier: "inkade",
    extractorKey: "adapter:video-transcript",
    domains: ["youtube.com", "youtu.be"],
    capabilities: ["transcript", "structuredMeta"],
    linkedTemplateId: "tpl_video_notes",
    sampleUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  },
  {
    id: "bilibili",
    brand: "bilibili",
    category: "chinese",
    tier: "inkade",
    extractorKey: "adapter:video-transcript",
    domains: ["bilibili.com"],
    capabilities: ["transcript", "antiHotlink"],
    hasDnrProtection: true,
    linkedTemplateId: "tpl_video_notes",
    sampleUrl: "https://www.bilibili.com/video/BV1xx411c7mD/",
  },
  {
    id: "sspai",
    brand: "sspai",
    category: "chinese",
    tier: "rule",
    extractorKey: "defuddle-full",
    domains: ["sspai.com"],
    capabilities: ["antiHotlink", "cleanProse"],
    hasDnrProtection: true,
    sampleUrl: "https://sspai.com/post/80000",
  },

  // --- AI Conversations (Defuddle + tpl_ai_chat) ---
  {
    id: "chatgpt",
    brand: "chatgpt",
    category: "ai",
    tier: "defuddle",
    extractorKey: "defuddle:chatgpt",
    domains: ["chatgpt.com"],
    capabilities: ["multiTurnAi", "cleanProse"],
    linkedTemplateId: "tpl_ai_chat",
    sampleUrl: "https://chatgpt.com/share/example",
  },
  {
    id: "claude",
    brand: "claude",
    category: "ai",
    tier: "defuddle",
    extractorKey: "defuddle:claude",
    domains: ["claude.ai"],
    capabilities: ["multiTurnAi", "cleanProse"],
    linkedTemplateId: "tpl_ai_chat",
    sampleUrl: "https://claude.ai/chat/example",
  },
  {
    id: "gemini",
    brand: "gemini",
    category: "ai",
    tier: "defuddle",
    extractorKey: "defuddle:gemini",
    domains: ["gemini.google.com"],
    capabilities: ["multiTurnAi", "cleanProse"],
    linkedTemplateId: "tpl_ai_chat",
    sampleUrl: "https://gemini.google.com/app/example",
  },
  {
    id: "grok",
    brand: "grok",
    category: "ai",
    tier: "defuddle",
    extractorKey: "defuddle:grok",
    domains: ["grok.com"],
    capabilities: ["multiTurnAi", "cleanProse"],
    linkedTemplateId: "tpl_ai_chat",
    sampleUrl: "https://grok.com/share/example",
  },

  // --- Global Social & Feeds (Defuddle) ---
  {
    id: "x",
    brand: "x",
    category: "social",
    tier: "defuddle",
    extractorKey: "defuddle:xarticle",
    domains: ["x.com", "twitter.com"],
    capabilities: ["threads"],
    sampleUrl: "https://x.com/inkade/status/1234567890",
  },
  {
    id: "threads",
    brand: "threads",
    category: "social",
    tier: "defuddle",
    extractorKey: "defuddle:threads",
    domains: ["threads.net", "threads.com"],
    capabilities: ["threads"],
    sampleUrl: "https://www.threads.net/@inkade/post/example",
  },
  {
    id: "bluesky",
    brand: "bluesky",
    category: "social",
    tier: "defuddle",
    extractorKey: "defuddle:bluesky",
    domains: ["bsky.app"],
    capabilities: ["threads"],
    sampleUrl: "https://bsky.app/profile/example/post/123",
  },
  {
    id: "mastodon",
    brand: "mastodon",
    category: "social",
    tier: "defuddle",
    extractorKey: "defuddle:mastodon",
    domains: ["mastodon.social"],
    capabilities: ["threads"],
    sampleUrl: "https://mastodon.social/@example/12345",
  },
  {
    id: "linkedin",
    brand: "linkedin",
    category: "social",
    tier: "defuddle",
    extractorKey: "defuddle:linkedin",
    domains: ["linkedin.com"],
    capabilities: ["cleanProse", "structuredMeta"],
    sampleUrl: "https://www.linkedin.com/pulse/example",
  },

  // --- Tech, Dev & Research ---
  {
    id: "github",
    brand: "github",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:github",
    domains: ["github.com"],
    capabilities: ["structuredMeta", "comments"],
    linkedTemplateId: "tpl_github_repo",
    sampleUrl: "https://github.com/saywhy-dev/inkade",
  },
  {
    id: "hackernews",
    brand: "hackernews",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:hackernews",
    domains: ["news.ycombinator.com"],
    capabilities: ["comments"],
    sampleUrl: "https://news.ycombinator.com/item?id=12345",
  },
  {
    id: "reddit",
    brand: "reddit",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:reddit",
    domains: ["reddit.com"],
    capabilities: ["comments", "threads"],
    sampleUrl: "https://www.reddit.com/r/programming/comments/example",
  },
  {
    id: "discourse",
    brand: "discourse",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:discourse",
    domains: ["meta.discourse.org"],
    capabilities: ["comments"],
    sampleUrl: "https://meta.discourse.org/t/example/123",
  },
  {
    id: "leetcode",
    brand: "leetcode",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:leetcode",
    domains: ["leetcode.com"],
    capabilities: ["structuredMeta", "cleanProse"],
    sampleUrl: "https://leetcode.com/problems/two-sum/",
  },
  {
    id: "lwn",
    brand: "lwn",
    category: "tech",
    tier: "defuddle",
    extractorKey: "defuddle:lwn",
    domains: ["lwn.net"],
    capabilities: ["cleanProse", "comments"],
    sampleUrl: "https://lwn.net/Articles/1000000/",
  },
  {
    id: "arxiv",
    brand: "arxiv",
    category: "tech",
    tier: "rule",
    extractorKey: "defuddle-full",
    domains: ["arxiv.org"],
    capabilities: ["structuredMeta", "latexMath"],
    linkedTemplateId: "tpl_tech_paper",
    sampleUrl: "https://arxiv.org/abs/2401.00001",
  },
  {
    id: "mdn",
    brand: "mdn",
    category: "tech",
    tier: "rule",
    extractorKey: "defuddle-full",
    domains: ["developer.mozilla.org"],
    capabilities: ["structuredMeta", "cleanProse"],
    linkedTemplateId: "tpl_tech_paper",
    sampleUrl: "https://developer.mozilla.org/en-US/docs/Web/API",
  },

  // --- Long-form, Reference & Media ---
  {
    id: "medium",
    brand: "medium",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:medium",
    domains: ["medium.com"],
    capabilities: ["cleanProse"],
    sampleUrl: "https://medium.com/@inkade/example",
  },
  {
    id: "substack",
    brand: "substack",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:substack",
    domains: ["substack.com"],
    capabilities: ["cleanProse"],
    sampleUrl: "https://example.substack.com/p/article",
  },
  {
    id: "nytimes",
    brand: "nytimes",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:nytimes",
    domains: ["nytimes.com"],
    capabilities: ["cleanProse"],
    sampleUrl: "https://www.nytimes.com/2026/01/01/technology/example.html",
  },
  {
    id: "wikipedia",
    brand: "wikipedia",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:wikipedia",
    domains: ["wikipedia.org"],
    capabilities: ["cleanProse", "structuredMeta"],
    sampleUrl: "https://en.wikipedia.org/wiki/Knowledge_management",
  },
  {
    id: "c2wiki",
    brand: "c2wiki",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:c2wiki",
    domains: ["wiki.c2.com"],
    capabilities: ["cleanProse"],
    sampleUrl: "https://wiki.c2.com/?WikiWikiWeb",
  },
  {
    id: "steam",
    brand: "steam",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:bbcodedata",
    domains: ["store.steampowered.com", "steamcommunity.com"],
    capabilities: ["bbcode", "cleanProse"],
    sampleUrl: "https://store.steampowered.com/news/app/12345",
  },
  {
    id: "gmail",
    brand: "gmail",
    category: "reading",
    tier: "defuddle",
    extractorKey: "defuddle:gmail",
    domains: ["mail.google.com"],
    capabilities: ["threads", "cleanProse"],
    sampleUrl: "https://mail.google.com/mail/u/0/#inbox",
  },
] as const;

export interface RichWebAppBlockPreset {
  readonly brand: SiteBrandId;
  readonly domain: string;
  readonly label: string;
}

export const RICH_WEB_APP_BLOCK_PRESETS: readonly RichWebAppBlockPreset[] = [
  { brand: "google-docs", domain: "docs.google.com", label: "Google Docs" },
  { brand: "figma", domain: "www.figma.com", label: "Figma" },
  { brand: "notion", domain: "www.notion.so", label: "Notion" },
  { brand: "gmail", domain: "mail.google.com", label: "Gmail" },
  { brand: "miro", domain: "miro.com", label: "Miro" },
  { brand: "excalidraw", domain: "excalidraw.com", label: "Excalidraw" },
] as const;

export interface DnrProtectionCardItem {
  readonly spec: AntiHotlinkCdnSpec;
  readonly brand: SiteBrandId;
  readonly cdnPattern: string;
  readonly refererHost: string;
}

export const DNR_PROTECTION_ITEMS: readonly DnrProtectionCardItem[] = ANTI_HOTLINK_CDN_SPECS.map(
  (spec) => {
    const brand = resolveSiteBrandByHostname(spec.referer) ?? "wechat";
    let refererHost = spec.referer;
    try {
      refererHost = new URL(spec.referer).hostname;
    } catch {
      refererHost = spec.referer;
    }
    return {
      spec,
      brand,
      cdnPattern: spec.hostPermissions[0]?.replace(/^https?:\/\//, "").replace(/\/\*$/, "") ?? spec.requestDomains[0] ?? "",
      refererHost,
    };
  },
);

export interface UrlRuleInspectionResult {
  readonly valid: boolean;
  readonly normalizedUrl: string;
  readonly hostname: string;
  readonly brand: SiteBrandId | null;
  readonly matchedSite: SiteExtractorCatalogEntry | null;
  readonly permanentDnr: DnrProtectionCardItem | null;
  readonly matchedTemplate: ClipperTemplate | null;
  readonly templateAutoMatched: boolean;
  readonly toolbarBlocked: boolean;
}

const VALID_HOSTNAME_RE =
  /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i;

function makeInvalidUrlInspection(normalizedUrl: string): UrlRuleInspectionResult {
  return {
    valid: false,
    normalizedUrl,
    hostname: "",
    brand: null,
    matchedSite: null,
    permanentDnr: null,
    matchedTemplate: null,
    templateAutoMatched: false,
    toolbarBlocked: false,
  };
}

export function inspectUrlForSiteRules(
  rawInput: string,
  templates: readonly ClipperTemplate[],
  disabledToolbarDomains: readonly string[],
  schemaTypes?: readonly string[],
): UrlRuleInspectionResult {
  const trimmed = rawInput.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return makeInvalidUrlInspection(trimmed);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return makeInvalidUrlInspection(trimmed);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return makeInvalidUrlInspection(trimmed);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname.includes("%") || !VALID_HOSTNAME_RE.test(hostname)) {
    return makeInvalidUrlInspection(trimmed);
  }

  const normalizedUrl = parsed.toString();
  const brand = resolveSiteBrandByHostname(hostname);

  let matchedSite =
    SITE_EXTRACTOR_CATALOG.find((entry) =>
      entry.domains.some((d) => {
        const clean = d.replace(/^www\./, "");
        return hostname === clean || hostname.endsWith(`.${clean}`);
      }),
    ) ?? null;

  if (!matchedSite) {
    if (/^\/@[^/]+\/\d+/.test(parsed.pathname)) {
      matchedSite = SITE_EXTRACTOR_CATALOG.find((entry) => entry.id === "mastodon") ?? null;
    } else if (/^\/t\/[^/]+\/\d+/.test(parsed.pathname)) {
      matchedSite = SITE_EXTRACTOR_CATALOG.find((entry) => entry.id === "discourse") ?? null;
    }
  }

  const permanentDnr =
    DNR_PROTECTION_ITEMS.find((item) => {
      const refClean = item.refererHost.replace(/^www\./, "");
      return (
        hostname === refClean ||
        hostname.endsWith(`.${refClean}`) ||
        item.spec.requestDomains.some((d) => hostname === d || hostname.endsWith(`.${d}`))
      );
    }) ?? null;

  const { template: matchedTemplate, autoMatched: templateAutoMatched } = matchTemplateForPage(
    templates,
    {
      url: normalizedUrl,
      ...(schemaTypes && schemaTypes.length > 0 ? { schemaTypes } : {}),
    },
  );

  const toolbarBlocked = isHostnameBlocked(hostname, disabledToolbarDomains);

  return {
    valid: true,
    normalizedUrl,
    hostname,
    brand,
    matchedSite,
    permanentDnr,
    matchedTemplate,
    templateAutoMatched,
    toolbarBlocked,
  };
}
