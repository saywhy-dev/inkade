import type { SiteAdapterExecutionContext, SiteAdapterResult } from "../dom-utils.ts";
import { doubanAdapter } from "./douban.ts";
import { jikeAdapter } from "./jike.ts";
import { safeParseUrl, type SiteAdapter } from "./types.ts";
import { v2exAdapter } from "./v2ex.ts";
import { videoTranscriptAdapter } from "./video-transcript.ts";
import { wechatAdapter } from "./wechat.ts";
import { xiaohongshuAdapter } from "./xiaohongshu.ts";
import { xiaoyuzhouAdapter } from "./xiaoyuzhou.ts";
import { zhihuAdapter } from "./zhihu.ts";

export const BUILTIN_SITE_ADAPTERS: readonly SiteAdapter[] = [
  wechatAdapter,
  zhihuAdapter,
  xiaohongshuAdapter,
  jikeAdapter,
  doubanAdapter,
  v2exAdapter,
  xiaoyuzhouAdapter,
  videoTranscriptAdapter,
];

export function matchSiteAdapter(
  rawUrl: string,
  adapters: readonly SiteAdapter[] = BUILTIN_SITE_ADAPTERS,
): SiteAdapter | null {
  const parsed = safeParseUrl(rawUrl);
  if (!parsed) return null;
  for (const adapter of adapters) {
    if (adapter.match(parsed)) return adapter;
  }
  return null;
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(
    value &&
      (value instanceof Promise ||
        (typeof value === "object" && typeof (value as { then?: unknown }).then === "function")),
  );
}

/**
 * Runs matching synchronous site adapters without awaiting asynchronous caption fetches.
 */
export function extractWithSiteAdaptersSync(
  doc: Document,
  pageUrl: string,
  ctx: SiteAdapterExecutionContext = {},
  adapters: readonly SiteAdapter[] = BUILTIN_SITE_ADAPTERS,
): SiteAdapterResult | null {
  const adapter = matchSiteAdapter(pageUrl, adapters);
  if (!adapter) return null;
  const outcome = adapter.extract(doc, pageUrl, ctx);
  if (!outcome || isPromiseLike(outcome)) {
    return null;
  }
  return outcome;
}

export async function extractWithSiteAdapters(
  doc: Document,
  pageUrl: string,
  ctx: SiteAdapterExecutionContext = {},
  adapters: readonly SiteAdapter[] = BUILTIN_SITE_ADAPTERS,
): Promise<SiteAdapterResult | null> {
  const adapter = matchSiteAdapter(pageUrl, adapters);
  if (!adapter) return null;
  return adapter.extract(doc, pageUrl, ctx);
}
