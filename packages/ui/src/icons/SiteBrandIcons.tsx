import type React from "react";
import { forwardRef } from "react";
import { cn } from "../lib/utils.ts";
import { GlobeIcon } from "./semantic-icons.ts";

export const SITE_BRAND_IDS = [
  "wechat",
  "zhihu",
  "xiaohongshu",
  "jike",
  "douban",
  "v2ex",
  "xiaoyuzhou",
  "youtube",
  "bilibili",
  "sspai",
  "x",
  "threads",
  "bluesky",
  "mastodon",
  "linkedin",
  "chatgpt",
  "claude",
  "gemini",
  "grok",
  "github",
  "hackernews",
  "reddit",
  "discourse",
  "leetcode",
  "lwn",
  "medium",
  "substack",
  "nytimes",
  "wikipedia",
  "c2wiki",
  "steam",
  "gmail",
  "arxiv",
  "mdn",
  "google-docs",
  "figma",
  "notion",
  "miro",
  "excalidraw",
] as const;

export type SiteBrandId = (typeof SITE_BRAND_IDS)[number];

export interface SiteBrandMeta {
  readonly id: SiteBrandId;
  readonly name: string;
  /** Primary brand accent color for subtle tile tinting and colored glyphs. */
  readonly brandColor: string;
  /** True when the brand mark is monochrome dark ink and should adapt via currentColor in dark mode. */
  readonly darkAdapt: boolean;
  /** Representative hostnames / suffixes matched by resolveSiteBrandByHostname. */
  readonly domains: readonly string[];
}

export const SITE_BRAND_META: Readonly<Record<SiteBrandId, SiteBrandMeta>> = {
  wechat: {
    id: "wechat",
    name: "WeChat",
    brandColor: "#07C160",
    darkAdapt: false,
    domains: ["mp.weixin.qq.com", "weixin.qq.com", "mmbiz.qpic.cn"],
  },
  zhihu: {
    id: "zhihu",
    name: "Zhihu",
    brandColor: "#0066FF",
    darkAdapt: false,
    domains: ["zhihu.com", "zhuanlan.zhihu.com", "zhimg.com"],
  },
  xiaohongshu: {
    id: "xiaohongshu",
    name: "Xiaohongshu",
    brandColor: "#FF2442",
    darkAdapt: false,
    domains: ["xiaohongshu.com", "xhslink.com", "xhscdn.com"],
  },
  jike: {
    id: "jike",
    name: "Jike",
    brandColor: "#EAB308",
    darkAdapt: false,
    domains: ["okjike.com", "web.okjike.com", "m.okjike.com"],
  },
  douban: {
    id: "douban",
    name: "Douban",
    brandColor: "#00B51D",
    darkAdapt: false,
    domains: ["douban.com", "movie.douban.com", "book.douban.com", "doubanio.com"],
  },
  v2ex: {
    id: "v2ex",
    name: "V2EX",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["v2ex.com"],
  },
  xiaoyuzhou: {
    id: "xiaoyuzhou",
    name: "Xiaoyuzhou",
    brandColor: "#38B6FF",
    darkAdapt: false,
    domains: ["xiaoyuzhoufm.com"],
  },
  youtube: {
    id: "youtube",
    name: "YouTube",
    brandColor: "#FF0000",
    darkAdapt: false,
    domains: ["youtube.com", "youtu.be"],
  },
  bilibili: {
    id: "bilibili",
    name: "Bilibili",
    brandColor: "#FB7299",
    darkAdapt: false,
    domains: ["bilibili.com", "b23.tv", "hdslb.com"],
  },
  sspai: {
    id: "sspai",
    name: "SSPAI",
    brandColor: "#DA282A",
    darkAdapt: false,
    domains: ["sspai.com", "cdnfile.sspai.com"],
  },
  x: {
    id: "x",
    name: "X",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["x.com", "twitter.com", "pbs.twimg.com"],
  },
  threads: {
    id: "threads",
    name: "Threads",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["threads.net", "threads.com"],
  },
  bluesky: {
    id: "bluesky",
    name: "Bluesky",
    brandColor: "#1185FE",
    darkAdapt: false,
    domains: ["bsky.app"],
  },
  mastodon: {
    id: "mastodon",
    name: "Mastodon",
    brandColor: "#6364FF",
    darkAdapt: false,
    domains: ["mastodon.social", "fosstodon.org", "hachyderm.io"],
  },
  linkedin: {
    id: "linkedin",
    name: "LinkedIn",
    brandColor: "#0A66C2",
    darkAdapt: false,
    domains: ["linkedin.com"],
  },
  chatgpt: {
    id: "chatgpt",
    name: "ChatGPT",
    brandColor: "#10A37F",
    darkAdapt: false,
    domains: ["chatgpt.com", "chat.openai.com", "openai.com"],
  },
  claude: {
    id: "claude",
    name: "Claude",
    brandColor: "#D97757",
    darkAdapt: false,
    domains: ["claude.ai", "anthropic.com"],
  },
  gemini: {
    id: "gemini",
    name: "Gemini",
    brandColor: "#3186FF",
    darkAdapt: false,
    domains: ["gemini.google.com"],
  },
  grok: {
    id: "grok",
    name: "Grok",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["grok.com", "x.ai"],
  },
  github: {
    id: "github",
    name: "GitHub",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["github.com", "gist.github.com"],
  },
  hackernews: {
    id: "hackernews",
    name: "Hacker News",
    brandColor: "#FF6600",
    darkAdapt: false,
    domains: ["news.ycombinator.com"],
  },
  reddit: {
    id: "reddit",
    name: "Reddit",
    brandColor: "#FF4500",
    darkAdapt: false,
    domains: ["reddit.com", "old.reddit.com"],
  },
  discourse: {
    id: "discourse",
    name: "Discourse",
    brandColor: "#0088CC",
    darkAdapt: false,
    domains: ["meta.discourse.org", "discourse.org"],
  },
  leetcode: {
    id: "leetcode",
    name: "LeetCode",
    brandColor: "#FFA116",
    darkAdapt: false,
    domains: ["leetcode.com", "leetcode.cn"],
  },
  lwn: {
    id: "lwn",
    name: "LWN.net",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["lwn.net"],
  },
  medium: {
    id: "medium",
    name: "Medium",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["medium.com"],
  },
  substack: {
    id: "substack",
    name: "Substack",
    brandColor: "#FF6719",
    darkAdapt: false,
    domains: ["substack.com"],
  },
  nytimes: {
    id: "nytimes",
    name: "New York Times",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["nytimes.com"],
  },
  wikipedia: {
    id: "wikipedia",
    name: "Wikipedia",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["wikipedia.org"],
  },
  c2wiki: {
    id: "c2wiki",
    name: "C2 Wiki",
    brandColor: "#6366F1",
    darkAdapt: false,
    domains: ["wiki.c2.com"],
  },
  steam: {
    id: "steam",
    name: "Steam",
    brandColor: "#3B82F6",
    darkAdapt: true,
    domains: ["store.steampowered.com", "steamcommunity.com"],
  },
  gmail: {
    id: "gmail",
    name: "Gmail",
    brandColor: "#EA4335",
    darkAdapt: false,
    domains: ["mail.google.com"],
  },
  arxiv: {
    id: "arxiv",
    name: "arXiv",
    brandColor: "#B31B1B",
    darkAdapt: false,
    domains: ["arxiv.org"],
  },
  mdn: {
    id: "mdn",
    name: "MDN Web Docs",
    brandColor: "#0070F3",
    darkAdapt: false,
    domains: ["developer.mozilla.org"],
  },
  "google-docs": {
    id: "google-docs",
    name: "Google Docs",
    brandColor: "#4285F4",
    darkAdapt: false,
    domains: ["docs.google.com"],
  },
  figma: {
    id: "figma",
    name: "Figma",
    brandColor: "#F24E1E",
    darkAdapt: false,
    domains: ["figma.com", "www.figma.com"],
  },
  notion: {
    id: "notion",
    name: "Notion",
    brandColor: "#71717A",
    darkAdapt: true,
    domains: ["notion.so", "www.notion.so", "notion.site"],
  },
  miro: {
    id: "miro",
    name: "Miro",
    brandColor: "#EAB308",
    darkAdapt: false,
    domains: ["miro.com"],
  },
  excalidraw: {
    id: "excalidraw",
    name: "Excalidraw",
    brandColor: "#6965DB",
    darkAdapt: false,
    domains: ["excalidraw.com"],
  },
};

function matchesHostnameSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

/** Resolve a URL or hostname into a canonical SiteBrandId, or null when unrecognized. */
export function resolveSiteBrandByHostname(input: string): SiteBrandId | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;
  let host = raw;
  try {
    if (raw.includes("://")) {
      host = new URL(raw).hostname.toLowerCase();
    } else if (raw.includes("/")) {
      host = new URL(`https://${raw.replace(/^\*\./, "")}`).hostname.toLowerCase();
    } else {
      host = raw.replace(/^\*\./, "");
    }
  } catch {
    host = raw
      .replace(/^https?:\/\//, "")
      .replace(/^\*\./, "")
      .split(/[/?#]/)[0] ?? "";
  }
  host = host.replace(/^www\./, "");
  if (!host) return null;

  // Specific subdomains checked before broad suffixes (e.g. docs.google.com / mail.google.com / gemini.google.com)
  for (const id of SITE_BRAND_IDS) {
    const meta = SITE_BRAND_META[id];
    for (const d of meta.domains) {
      const cleanDomain = d.replace(/^www\./, "");
      if (matchesHostnameSuffix(host, cleanDomain)) {
        return id;
      }
    }
  }
  return null;
}

export interface SiteTriggerLike {
  readonly type?: string | undefined;
  readonly pattern: string;
}

/** Infer up to `maxCount` unique SiteBrandIds from template trigger rules (url-prefix / glob / regex / schema). */
export function resolveSiteBrandsFromTriggers(
  triggers: readonly SiteTriggerLike[],
  maxCount = 4,
): readonly SiteBrandId[] {
  const found: SiteBrandId[] = [];
  const seen = new Set<SiteBrandId>();

  const push = (brand: SiteBrandId | null) => {
    if (!brand || seen.has(brand) || found.length >= maxCount) return;
    seen.add(brand);
    found.push(brand);
  };

  for (const trigger of triggers) {
    const pattern = trigger.pattern.trim();
    if (!pattern) continue;

    // 1. Direct hostname / URL parse
    const cleaned = pattern
      .replace(/^https?:\/\//i, "")
      .replace(/^\*\./, "")
      .replace(/\\\./g, ".");
    const hostTokens = cleaned.match(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) ?? [];
    for (const token of hostTokens) {
      push(resolveSiteBrandByHostname(token));
    }

    // 2. Regex alternation fallback (e.g. (chatgpt\.com|claude\.ai))
    const lower = pattern.toLowerCase();
    for (const id of SITE_BRAND_IDS) {
      if (found.length >= maxCount) break;
      const meta = SITE_BRAND_META[id];
      if (meta.domains.some((domain) => lower.includes(domain.replace(/^www\./, "")))) {
        push(id);
      }
    }

    if (found.length >= maxCount) break;
  }

  return found;
}

export interface SiteBrandIconProps
  extends Omit<React.SVGProps<SVGSVGElement>, "children" | "title"> {
  readonly brand: SiteBrandId;
  readonly variant?: "color" | "mono" | undefined;
  readonly alt?: string | undefined;
}

function renderBrandPaths(brand: SiteBrandId, mono: boolean): {
  readonly viewBox: string;
  readonly content: React.ReactNode;
} {
  const meta = SITE_BRAND_META[brand];
  const color = mono || meta.darkAdapt ? "currentColor" : meta.brandColor;

  switch (brand) {
    // --- MIT paths from @phosphor-icons/react (256x256) ---
    case "wechat":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M232.07,186.76A80,80,0,0,0,169.58,72.59,80,80,0,1,0,23.93,138.76l-7.27,24.71a16,16,0,0,0,19.87,19.87l24.71-7.27a79,79,0,0,0,25.19,7.35,80,80,0,0,0,108.33,40.65l24.71,7.27a16,16,0,0,0,19.87-19.87ZM132,152a12,12,0,1,1,12-12A12,12,0,0,1,132,152Zm-52,0a80.32,80.32,0,0,0,1.3,14.3,63.45,63.45,0,0,1-15.49-5.85,8,8,0,0,0-6-.63L32,168l8.17-27.76a8,8,0,0,0-.63-6A64,64,0,0,1,151.68,72.43,80.12,80.12,0,0,0,80,152Zm108,0a12,12,0,1,1,12-12A12,12,0,0,1,188,152Z"
            fill={color}
          />
        ),
      };
    case "youtube":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M234.33,69.52a24,24,0,0,0-14.49-16.4C185.56,39.88,131,40,128,40s-57.56-.12-91.84,13.12a24,24,0,0,0-14.49,16.4C19.08,79.5,16,97.74,16,128s3.08,48.5,5.67,58.48a24,24,0,0,0,14.49,16.41C69,215.56,120.4,216,127.34,216h1.32c6.94,0,58.37-.44,91.18-13.11a24,24,0,0,0,14.49-16.41c2.59-10,5.67-28.22,5.67-58.48S236.92,79.5,234.33,69.52Zm-73.74,65-40,28A8,8,0,0,1,108,156V100a8,8,0,0,1,12.59-6.55l40,28a8,8,0,0,1,0,13.1Z"
            fill={color}
          />
        ),
      };
    case "x":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M215,219.85a8,8,0,0,1-7,4.15H160a8,8,0,0,1-6.75-3.71l-40.49-63.63L53.92,221.38a8,8,0,0,1-11.84-10.76l61.77-68L41.25,44.3A8,8,0,0,1,48,32H96a8,8,0,0,1,6.75,3.71l40.49,63.63,58.84-64.72a8,8,0,0,1,11.84,10.76l-61.77,67.95,62.6,98.38A8,8,0,0,1,215,219.85Z"
            fill={color}
          />
        ),
      };
    case "reddit":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M248,104a32,32,0,0,0-52.94-24.19c-16.75-8.9-36.76-14.28-57.66-15.53l5.19-31.17,17.72,2.72a24,24,0,1,0,2.87-15.74l-26-4a8,8,0,0,0-9.11,6.59L121.2,64.16c-21.84.94-42.82,6.38-60.26,15.65a32,32,0,0,0-42.59,47.74A59,59,0,0,0,16,144c0,21.93,12,42.35,33.91,57.49C70.88,216,98.61,224,128,224s57.12-8,78.09-22.51C228,186.35,240,165.93,240,144a59,59,0,0,0-2.35-16.45A32.16,32.16,0,0,0,248,104ZM72,128a16,16,0,1,1,16,16A16,16,0,0,1,72,128Zm91.75,55.07a76.18,76.18,0,0,1-71.5,0,8,8,0,1,1,7.5-14.14,60.18,60.18,0,0,0,56.5,0,8,8,0,1,1,7.5,14.14ZM168,144a16,16,0,1,1,16-16A16,16,0,0,1,168,144Z"
            fill={color}
          />
        ),
      };
    case "medium":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M136,128A64,64,0,1,1,72,64,64.07,64.07,0,0,1,136,128Zm48-64c-5.68,0-16.4,2.76-24.32,21.25C154.73,96.8,152,112,152,128s2.73,31.2,7.68,42.75C167.6,189.24,178.32,192,184,192s16.4-2.76,24.32-21.25C213.27,159.2,216,144,216,128s-2.73-31.2-7.68-42.75C200.4,66.76,189.68,64,184,64Zm56,0a8,8,0,0,0-8,8V184a8,8,0,0,0,16,0V72A8,8,0,0,0,240,64Z"
            fill={color}
          />
        ),
      };
    case "linkedin":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M216,24H40A16,16,0,0,0,24,40V216a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V40A16,16,0,0,0,216,24ZM96,176a8,8,0,0,1-16,0V112a8,8,0,0,1,16,0ZM88,96a12,12,0,1,1,12-12A12,12,0,0,1,88,96Zm96,80a8,8,0,0,1-16,0V140a20,20,0,0,0-40,0v36a8,8,0,0,1-16,0V112a8,8,0,0,1,15.79-1.78A36,36,0,0,1,184,140Z"
            fill={color}
          />
        ),
      };
    case "threads":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M138.62,128a53.54,53.54,0,0,1,13.1,1.63c-.57,8.21-3.34,15-8.11,19.61A23.89,23.89,0,0,1,127,156c-11.87,0-15-7.58-15-12.07C112,133,125.8,128,138.62,128ZM224,128c0,65.12-35.89,104-96,104S32,193.12,32,128,67.89,24,128,24,224,62.88,224,128ZM72,128c0-43.07,18.32-64,56-64,26.34,0,43,10.08,50.81,30.83a8,8,0,0,0,15-5.66C180.9,55.14,150.9,48,128,48c-26.1,0-45.52,8.7-57.72,25.86C60.8,87.19,56,105.4,56,128s4.8,40.81,14.28,54.14C82.48,199.3,101.9,208,128,208c24.45,0,39.82-8.8,48.41-16.18,10.76-9.25,17.19-21.89,17.19-33.82,0-14.3-6.59-26.79-18.56-35.17a54.16,54.16,0,0,0-7.77-4.5c-2.09-14.65-10-25.75-22.34-31.07C130.43,81,112,83.93,101.21,94.19a8,8,0,0,0,11,11.62c5.43-5.14,16.79-8,26.4-3.85a20.05,20.05,0,0,1,10.77,10.92,68.89,68.89,0,0,0-10.76-.85C113.53,112,96,125.15,96,143.93c0,16.27,13,28.07,31,28.07a40,40,0,0,0,27.75-11.29c4.7-4.59,10.11-12.2,12.17-24A25.55,25.55,0,0,1,177.6,158c0,13.71-15.76,34-49.6,34C90.32,192,72,171.07,72,128Z"
            fill={color}
          />
        ),
      };
    case "bluesky":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M128,100.17a108.42,108.42,0,0,0-8-12.64V56a8,8,0,0,1,16,0V87.53A108.42,108.42,0,0,0,128,100.17ZM232.7,50.48C229,45.7,221.84,40,209,40c-16.85,0-38.46,11.28-57.81,30.16A140.07,140.07,0,0,0,136,87.53V180a8,8,0,0,1-16,0V87.53a140.07,140.07,0,0,0-15.15-17.37C85.49,51.28,63.88,40,47,40,34.16,40,27,45.7,23.3,50.48c-6.82,8.77-12.18,24.08-.21,71.2,6.05,23.83,19.51,33,30.63,36.42A44,44,0,0,0,128,205.27a44,44,0,0,0,74.28-47.17c11.12-3.4,24.57-12.59,30.63-36.42C239.63,95.24,244.85,66.1,232.7,50.48Z"
            fill={color}
          />
        ),
      };
    case "mastodon":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M184,32H72A40,40,0,0,0,32,72V192a40,40,0,0,0,40,40h88a8,8,0,0,0,0-16H72a24,24,0,0,1-24-24v-8H184a40,40,0,0,0,40-40V72A40,40,0,0,0,184,32Zm0,104a8,8,0,0,1-16,0V104a16,16,0,0,0-32,0v32a8,8,0,0,1-16,0V104a16,16,0,0,0-32,0v32a8,8,0,0,1-16,0V104a32,32,0,0,1,56-21.13A32,32,0,0,1,184,104Z"
            fill={color}
          />
        ),
      };
    case "steam":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M231.92,132.11c-2.09,54-45.83,97.72-99.81,99.81A104.06,104.06,0,0,1,25.6,109.76a4,4,0,0,1,6.77-2.08l43,43a28,28,0,0,0,42.42,34.92l61.1-49.84a36,36,0,1,0-50.71-50.65l-43,52.74L35,87.67a4,4,0,0,1-.76-4.6,104,104,0,0,1,197.7,49ZM121.58,118.55,90.77,156.33A11.83,11.83,0,0,0,88,163.19,12.19,12.19,0,0,0,99.85,176a11.84,11.84,0,0,0,7.78-2.74l0,0,37.78-30.81A36.18,36.18,0,0,1,121.58,118.55ZM175.9,110A20,20,0,1,0,158,127.9,20,20,0,0,0,175.9,110Z"
            fill={color}
          />
        ),
      };
    case "lwn":
      return {
        viewBox: "0 0 256 256",
        content: (
          <path
            d="M161.22,209.74a4,4,0,0,1-3.31,6.26H98.1a4,4,0,0,1-3.31-6.26,40,40,0,0,1,66.43,0Zm68.93,3.37a8.29,8.29,0,0,1-6.43,2.89H184.56a4,4,0,0,1-3.76-2.65,56,56,0,0,0-105.59,0A4,4,0,0,1,71.45,216H32.23a8.2,8.2,0,0,1-6.42-2.93A8,8,0,0,1,25.75,203c.06-.07,7.64-9.78,15.12-28.72C47.77,156.8,56,127.64,56,88a72,72,0,0,1,144,0c0,39.64,8.23,68.8,15.13,86.28,7.48,18.94,15.06,28.65,15.13,28.74A8,8,0,0,1,230.15,213.11ZM88,100a12,12,0,1,0,12-12A12,12,0,0,0,88,100Zm79.16,32.42a8,8,0,0,0-10.73-3.58L128,143.06,99.58,128.84a8,8,0,0,0-7.15,14.32l32,16a8,8,0,0,0,7.15,0l32-16A8,8,0,0,0,167.16,132.42ZM168,100a12,12,0,1,0-12,12A12,12,0,0,0,168,100Z"
            fill={color}
          />
        ),
      };

    // --- MIT paths from @lobehub/icons-static-svg (24x24) ---
    case "chatgpt":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "claude":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
            fill={color}
          />
        ),
      };
    case "gemini":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"
            fill={color}
          />
        ),
      };
    case "grok":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
            fill={color}
          />
        ),
      };
    case "github":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z"
            fill={color}
          />
        ),
      };
    case "bilibili":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            clipRule="evenodd"
            d="M4.977 3.561a1.31 1.31 0 111.818-1.884l2.828 2.728c.08.078.149.163.205.254h4.277a1.32 1.32 0 01.205-.254l2.828-2.728a1.31 1.31 0 011.818 1.884L17.82 4.66h.848A5.333 5.333 0 0124 9.992v7.34a5.333 5.333 0 01-5.333 5.334H5.333A5.333 5.333 0 010 17.333V9.992a5.333 5.333 0 015.333-5.333h.781L4.977 3.56zm.356 3.67a2.667 2.667 0 00-2.666 2.667v7.529a2.667 2.667 0 002.666 2.666h13.334a2.667 2.667 0 002.666-2.666v-7.53a2.667 2.667 0 00-2.666-2.666H5.333zm1.334 5.192a1.333 1.333 0 112.666 0v1.192a1.333 1.333 0 11-2.666 0v-1.192zM16 11.09c-.736 0-1.333.597-1.333 1.333v1.192a1.333 1.333 0 102.666 0v-1.192c0-.736-.597-1.333-1.333-1.333z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "figma":
      return {
        viewBox: "0 0 24 24",
        content: mono ? (
          <path
            d="M8 24a4 4 0 01-4-4 4 4 0 014-4h4v4a4 4 0 01-4 4zm0-16a4 4 0 010-8h8a4 4 0 010 8 4 4 0 010 8 4 4 0 01-4-4 4 4 0 01-4 4 4 4 0 010-8z"
            fill="currentColor"
          />
        ) : (
          <>
            <path d="M4 20a4 4 0 014-4h4v4a4 4 0 01-8 0z" fill="#24CB71" />
            <path d="M12 0v8h4a4 4 0 000-8h-4z" fill="#FF7237" />
            <path d="M15.967 16a4 4 0 100-8 4 4 0 000 8z" fill="#00B6FF" />
            <path d="M4 4a4 4 0 004 4h4V0H8a4 4 0 00-4 4z" fill="#FF3737" />
            <path d="M4 12a4 4 0 004 4h4V8H8a4 4 0 00-4 4z" fill="#874FFF" />
          </>
        ),
      };
    case "notion":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            clipRule="evenodd"
            d="M15.257.055l-13.31.98C.874 1.128.5 1.83.5 2.667v14.559c0 .654.233 1.213.794 1.96l3.129 4.06c.513.653.98.794 1.962.745l15.457-.932c1.307-.093 1.681-.7 1.681-1.727V4.954c0-.53-.21-.684-.829-1.135l-.106-.078L18.34.755c-1.027-.746-1.45-.84-3.083-.7zm-8.521 4.63c-1.263.086-1.549.105-2.266-.477L2.647 2.76c-.186-.187-.092-.42.375-.466l12.796-.933c1.074-.094 1.634.28 2.054.606l2.195 1.587c.093.047.326.326.047.326l-13.216.794-.162.01zM5.263 21.193V7.287c0-.606.187-.886.748-.933l15.176-.886c.515-.047.748.28.748.886v13.81c0 .609-.093 1.122-.934 1.168l-14.523.84c-.842.047-1.215-.232-1.215-.98zm14.338-13.16c.093.422 0 .842-.422.89l-.699.139v10.264c-.608.327-1.168.513-1.635.513-.747 0-.934-.232-1.495-.932l-4.576-7.185v6.952l1.448.327s0 .84-1.169.84l-3.221.186c-.094-.187 0-.654.327-.747l.84-.232V9.853L7.832 9.76c-.093-.42.14-1.026.794-1.073l3.456-.232 4.763 7.279v-6.44l-1.214-.14c-.094-.513.28-.887.747-.933l3.223-.187z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };

    // --- Crisp geometric original MIT marks (24x24) ---
    case "zhihu":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M4.2 3h15.6A1.2 1.2 0 0121 4.2v15.6a1.2 1.2 0 01-1.2 1.2H4.2A1.2 1.2 0 013 19.8V4.2A1.2 1.2 0 014.2 3zm3.6 4.2l-.9 3.6h1.3l.4-1.6h1.2v2.4H6.5v1.3h3.2c-.2 1.6-.9 3-2.5 4.2l1 .9c1.3-1 2.1-2.2 2.5-3.6l1.7 2 .9-1-2.2-2.5.1-1.3h1.9v-1.3h-1.8V9.2h1.6V7.9H8.9l.3-1.1-1.4-.4v.8zm6.4.6v9h1.4v-1h2.4v1h1.4v-9h-5.2zm1.4 1.3h2.4v5.4h-2.4V9.1z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "xiaohongshu":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M5 3.5A2.5 2.5 0 017.5 1h9A2.5 2.5 0 0119 3.5V22l-7-3.8L5 22V3.5zm4.1 4.4v1.5h5.8V7.9H9.1zm0 3.2v1.5h5.8v-1.5H9.1zm2.9 3.1a1.1 1.1 0 100 2.2 1.1 1.1 0 000-2.2z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "jike":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M15.4 3.5c1.15 0 2.1.93 2.1 2.08v7.9c0 4.08-3.04 7.02-7.1 7.02-2.46 0-4.53-1.08-5.73-2.9a2.05 2.05 0 01.58-2.85 2.08 2.08 0 012.87.57c.54.82 1.31 1.24 2.28 1.24 1.82 0 2.9-1.15 2.9-3.08V9.8h-2.2a2.05 2.05 0 010-4.1h2.2v-.12c0-1.15.94-2.08 2.1-2.08z"
            fill={color}
          />
        ),
      };
    case "douban":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M3.5 4.2h17v2h-17v-2zm1.8 4h13.4v6.6H5.3V8.2zm2 1.9v2.8h9.4v-2.8H7.3zm-.5 6.3l2-.5 1 2.1H14l1-2.1 2 .5-1.1 2.1h4.6v2H3.5v-2h4.4l-1.1-2.1z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "v2ex":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M2.2 6h2.7l3 8.8L10.9 6h2.6l-4.5 12H6.7L2.2 6zm12.3 3.4c.1-2.2 1.7-3.6 4-3.6 2.3 0 3.9 1.3 3.9 3.4 0 1.4-.7 2.5-2.4 3.9l-2.3 1.9h4.8V18h-8.3v-1.8l4.1-3.4c1.1-.9 1.6-1.6 1.6-2.5 0-1-.7-1.6-1.6-1.6-1 0-1.6.7-1.7 1.8h-2.1z"
            fill={color}
          />
        ),
      };
    case "xiaoyuzhou":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M21.8 6.4c-.7-1.1-2.6-1.2-5.2-.3A6.6 6.6 0 005.5 11.4c-2.5 1.8-3.8 3.6-3.1 4.8.7 1.2 2.8 1.2 5.6.2A6.6 6.6 0 0018.5 11c2.4-1.8 3.9-3.5 3.3-4.6zM12 7.4a4.6 4.6 0 014.3 3c-2.4 1.4-5.7 3-8.6 3.7a4.6 4.6 0 014.3-6.7zm0 9.2a4.6 4.6 0 01-2.8-.9c2.5-.7 5.2-1.9 7.3-3.2a4.6 4.6 0 01-4.5 4.1z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "sspai":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M4.5 6.8c0-1 .8-1.8 1.8-1.8h12.4a1.5 1.5 0 010 3h-1.9v9.5a1.5 1.5 0 01-3 0V8h-3.6v6.5c0 2.5-1.2 4.3-3.5 4.9a1.5 1.5 0 01-.8-2.9c.9-.3 1.3-.9 1.3-2V8H6.3c-1 0-1.8-.5-1.8-1.2z"
            fill={color}
          />
        ),
      };
    case "hackernews":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M4 2h16a2 2 0 012 2v16a2 2 0 01-2 2H4a2 2 0 01-2-2V4a2 2 0 012-2zm3.4 4.2l3.6 7v4.6h2v-4.6l3.6-7h-2.3l-2.3 4.8-2.3-4.8H7.4z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "discourse":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M12.1 2C6.6 2 2 6.4 2 11.9V22l10.1-.1c5.5 0 9.9-4.5 9.9-10S17.6 2 12.1 2zm0 4.2a5.7 5.7 0 11-4.8 8.8L4.9 17l1.2-3.4a5.7 5.7 0 016-7.4z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "leetcode":
      return {
        viewBox: "0 0 24 24",
        content: (
          <>
            <path
              d="M13.5 3.4a1.3 1.3 0 00-1.8 0L4.4 10.7a3.2 3.2 0 000 4.5l5.4 5.4a3.2 3.2 0 004.5 0l3.7-3.7a1.3 1.3 0 10-1.8-1.8l-3.7 3.7a.6.6 0 01-.9 0l-5.4-5.4a.6.6 0 010-.9l7.3-7.3a1.3 1.3 0 000-1.8z"
              fill={mono ? "currentColor" : "currentColor"}
            />
            <path
              d="M10.8 11.7h8.2a1.3 1.3 0 010 2.6h-8.2a1.3 1.3 0 010-2.6z"
              fill={color}
            />
          </>
        ),
      };
    case "substack":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M4 3h16v2.6H4V3zm0 4.7h16v2.6H4V7.7zm0 4.7h16V21l-8-4.5L4 21v-8.6z"
            fill={color}
          />
        ),
      };
    case "nytimes":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M6.2 6.8c0-1.5 1.3-2.6 3.1-2.6 1.5 0 2.6.6 3.8 1.1 1.1.4 2 .7 3 .7.9 0 1.6-.4 1.9-1.1l1.5.7c-.7 1.7-2 2.6-3.8 2.6-1.1 0-2-.3-3-.7V17c0 1.4.6 2 1.8 2 .8 0 1.5-.3 2.1-.8l1 1.5c-1.1.9-2.4 1.4-4 1.4-2.8 0-4.4-1.5-4.4-4.2V7.2c-.8.1-1.3.4-1.5.9l-1.5-1.3z"
            fill={color}
          />
        ),
      };
    case "wikipedia":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M2.2 5.5h3.5v1.3l-1 .2 3.2 8.7 2.4-6.1-1.3-2.6-1-.2V5.5h4.2v1.3l-.9.2 1.2 2.5 1.1-2.5-.9-.2V5.5h3.8v1.3l-1 .2-1.8 3.9 2.4 4.8 2.9-8.7-1.1-.2V5.5h3.6v1.3l-1.1.3-4.3 12h-1.5l-2.6-5.5-2.6 5.5H7.2L3.3 7.1l-1.1-.3V5.5z"
            fill={color}
          />
        ),
      };
    case "c2wiki":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M11 8.5a4.2 4.2 0 100 7h1.9a6 6 0 110-7H11zm3.4-.9c.4-1.4 1.7-2.4 3.4-2.4 2 0 3.4 1.2 3.4 3 0 1.3-.7 2.2-2.2 3.4l-1.9 1.5h4.1v2.2h-7.1v-1.7l3.4-2.8c.9-.8 1.3-1.3 1.3-2 0-.8-.5-1.3-1.3-1.3-.8 0-1.3.5-1.4 1.4l-1.7-1.3z"
            fill={color}
          />
        ),
      };
    case "gmail":
      return {
        viewBox: "0 0 24 24",
        content: mono ? (
          <path
            d="M3.5 5A1.5 1.5 0 002 6.5v11A1.5 1.5 0 003.5 19H6v-7.5l6 4.5 6-4.5V19h2.5a1.5 1.5 0 001.5-1.5v-11A1.5 1.5 0 0020.5 5H19l-7 5.25L5 5H3.5z"
            fill="currentColor"
          />
        ) : (
          <>
            <path d="M3.5 19H6v-7.5L2 8.5v9A1.5 1.5 0 003.5 19z" fill="#4285F4" />
            <path d="M18 19h2.5a1.5 1.5 0 001.5-1.5v-9l-4 3V19z" fill="#34A853" />
            <path d="M18 5.25V11.5l4-3V6.5A1.5 1.5 0 0019.6 5.3L18 5.25z" fill="#FBBC05" />
            <path d="M6 11.5V5.25l6 4.5 6-4.5v6.25l-6 4.5-6-4.5z" fill="#EA4335" />
            <path d="M2 6.5v2l4 3V5.25l-1.6-.05A1.5 1.5 0 002 6.5z" fill="#C5221F" />
          </>
        ),
      };
    case "arxiv":
      return {
        viewBox: "0 0 24 24",
        content: (
          <>
            <path
              d="M5.4 3.6a1.4 1.4 0 012 0l11.2 11.2a1.4 1.4 0 01-2 2L5.4 5.6a1.4 1.4 0 010-2z"
              fill={color}
            />
            <path
              d="M18.6 3.6a1.4 1.4 0 010 2L7.4 16.8a1.4 1.4 0 11-2-2L16.6 3.6a1.4 1.4 0 012 0z"
              fill={mono ? "currentColor" : "#D94646"}
              opacity={mono ? 0.72 : 1}
            />
            <path
              d="M7.5 19.2c2.7 1.7 6.3 1.7 9 0"
              fill="none"
              stroke={color}
              strokeLinecap="round"
              strokeWidth="2"
            />
          </>
        ),
      };
    case "mdn":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M3 5.5h3.1l2.7 7.1 2.7-7.1h3.1V18h-2.5v-8l-2.4 6.2H7.9L5.5 10v8H3V5.5zm12.8 10h5.4V18h-5.4v-2.5z"
            fill={color}
          />
        ),
      };
    case "google-docs":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M6 2h8.2L20 7.8V20a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2zm7 1.8V8h4.2L13 3.8zM8 11.5v1.6h8v-1.6H8zm0 3.2v1.6h8v-1.6H8zm0 3.2v1.6h5.2v-1.6H8z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
    case "miro":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M17.2 4h-2.8l2.4 4.1L12.6 4H9.8l2.5 5.1L8 4H5.2l2.6 6.2L5 20h2.8l3.1-9.6L9.7 20h2.8l3.1-10.7L14.3 20h2.8L20 6.5 17.2 4z"
            fill={color}
          />
        ),
      };
    case "excalidraw":
      return {
        viewBox: "0 0 24 24",
        content: (
          <path
            d="M12 2.4l9.6 9.6-9.6 9.6L2.4 12 12 2.4zm0 3.1L5.5 12 12 18.5 18.5 12 12 5.5zm-1.1 3.4l4.2 4.2-1.4 1.4-4.2-4.2 1.4-1.4z"
            fill={color}
            fillRule="evenodd"
          />
        ),
      };
  }
}

export const SiteBrandIcon = forwardRef<SVGSVGElement, SiteBrandIconProps>(
  function SiteBrandIcon({ brand, variant = "color", alt, className, ...rest }, ref) {
    const { viewBox, content } = renderBrandPaths(brand, variant === "mono");
    const named = alt !== undefined || rest["aria-label"] !== undefined;
    return (
      <svg
        ref={ref}
        aria-hidden={named ? undefined : true}
        className={cn("shrink-0", className)}
        fill="none"
        height="1em"
        viewBox={viewBox}
        width="1em"
        {...rest}
      >
        {alt ? <title>{alt}</title> : null}
        {content}
      </svg>
    );
  },
);

export interface SiteBrandTileProps {
  readonly brand: SiteBrandId;
  readonly size?: "xs" | "sm" | "md" | undefined;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
}

const TILE_SIZE_CLASSES = {
  xs: "size-5 rounded-[5px]",
  sm: "size-7 rounded-[7px]",
  md: "size-8 rounded-[8px]",
} as const;

const ICON_SIZE_CLASSES = {
  xs: "size-3",
  sm: "size-4",
  md: "size-[18px]",
} as const;

/** Unified squircle brand tile adapted across all 10 Control UI skins and light/dark themes. */
export function SiteBrandTile({
  brand,
  size = "sm",
  className,
  title,
}: SiteBrandTileProps): React.ReactElement {
  const meta = SITE_BRAND_META[brand];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-border/75",
        meta.darkAdapt ? "bg-muted/70 text-foreground" : "bg-card",
        TILE_SIZE_CLASSES[size],
        className,
      )}
      style={
        meta.darkAdapt
          ? undefined
          : {
              backgroundColor: `color-mix(in srgb, ${meta.brandColor} 11%, var(--card))`,
              borderColor: `color-mix(in srgb, ${meta.brandColor} 24%, var(--border))`,
            }
      }
      title={title ?? meta.name}
    >
      <SiteBrandIcon brand={brand} className={ICON_SIZE_CLASSES[size]} />
    </span>
  );
}

export interface SiteBrandMosaicProps {
  readonly brands: readonly SiteBrandId[];
  readonly size?: "sm" | "md" | undefined;
  readonly className?: string | undefined;
  readonly fallbackLabel?: string | undefined;
}

/**
 * Renders 1 brand as a crisp SiteBrandTile, 2–4 brands as a 2x2 miniature mosaic tile,
 * or 0 brands as a clean generic web tile (ideal for Template Studio cards).
 */
export function SiteBrandMosaic({
  brands,
  size = "md",
  className,
  fallbackLabel,
}: SiteBrandMosaicProps): React.ReactElement {
  if (brands.length === 0) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center border border-border/75 bg-muted/65 text-muted-foreground",
          TILE_SIZE_CLASSES[size],
          className,
        )}
        title={fallbackLabel}
      >
        <GlobeIcon className={ICON_SIZE_CLASSES[size]} />
      </span>
    );
  }
  if (brands.length === 1) {
    return <SiteBrandTile brand={brands[0]!} className={className} size={size} />;
  }

  const shown = brands.slice(0, 4);
  if (shown.length === 2) {
    return (
      <span
        className={cn(
          "inline-grid shrink-0 grid-cols-2 grid-rows-2 place-items-center gap-[1px] border border-border/75 bg-muted/45 p-[3px]",
          TILE_SIZE_CLASSES[size],
          className,
        )}
        title={shown.map((id) => SITE_BRAND_META[id].name).join(" · ")}
      >
        <SiteBrandIcon
          brand={shown[0]!}
          className={cn(
            "col-start-1 row-start-1",
            size === "sm" ? "size-2.5" : "size-3",
            SITE_BRAND_META[shown[0]!].darkAdapt ? "text-foreground" : undefined,
          )}
        />
        <SiteBrandIcon
          brand={shown[1]!}
          className={cn(
            "col-start-2 row-start-2",
            size === "sm" ? "size-2.5" : "size-3",
            SITE_BRAND_META[shown[1]!].darkAdapt ? "text-foreground" : undefined,
          )}
        />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-grid shrink-0 grid-cols-2 grid-rows-2 place-items-center gap-[2px] border border-border/75 bg-muted/45 p-[3px]",
        TILE_SIZE_CLASSES[size],
        className,
      )}
      title={shown.map((id) => SITE_BRAND_META[id].name).join(" · ")}
    >
      {shown.map((id) => (
        <SiteBrandIcon
          brand={id}
          className={cn(
            size === "sm" ? "size-2.5" : "size-3",
            SITE_BRAND_META[id].darkAdapt ? "text-foreground" : undefined,
          )}
          key={id}
        />
      ))}
    </span>
  );
}
