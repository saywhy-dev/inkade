import { parseFeed } from "feedsmith";
import { InkadeError } from "@inkade/core";
import { parseClipHtml } from "../../lib/clip-html-parser.ts";
import { readBytesWithLimit, safeFetchExternal, type SafeFetchTransport } from "../../lib/ssrf-fetch.ts";
import { FETCH_TIMEOUT_MS, MAX_REDIRECTS, MAX_RSS_BYTES } from "./types.ts";

export interface ParsedFeedEntry {
  readonly title: string;
  readonly url: string | null;
  readonly markdown: string;
  readonly publishedAt: string | null;
  readonly author: string | null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readTitleValue(rawTitle: unknown): string {
  if (typeof rawTitle === "string") return rawTitle.trim();
  if (rawTitle && typeof rawTitle === "object" && "value" in rawTitle) {
    return asString((rawTitle as { value?: unknown }).value);
  }
  return "";
}

function readFeedEntries(feedObj: Record<string, unknown>): Array<Record<string, unknown>> {
  if (Array.isArray(feedObj.items)) return feedObj.items as Array<Record<string, unknown>>;
  if (Array.isArray(feedObj.entries)) return feedObj.entries as Array<Record<string, unknown>>;
  return [];
}

function resolveFeedEntryUrl(item: Record<string, unknown>): string | null {
  if (typeof item.link === "string" && item.link.trim()) return item.link.trim();
  if (typeof item.url === "string" && item.url.trim()) return item.url.trim();
  if (!Array.isArray(item.links)) return null;
  const alt = item.links.find(
    (l) =>
      l &&
      typeof l === "object" &&
      typeof (l as { href?: unknown }).href === "string" &&
      (!(l as { rel?: unknown }).rel || (l as { rel?: unknown }).rel === "alternate"),
  ) as { href?: string } | undefined;
  return alt?.href ? alt.href.trim() : null;
}

function resolveFeedEntryMarkdown(
  item: Record<string, unknown>,
  linkUrl: string | null,
  feedUrl: string,
): string {
  const htmlCandidate =
    asString((item.content as { encoded?: unknown } | undefined)?.encoded) ||
    asString((item.content as { value?: unknown } | undefined)?.value) ||
    asString(item.content_html) ||
    asString(item.content) ||
    asString(item.description) ||
    asString((item.summary as { value?: unknown } | undefined)?.value) ||
    asString(item.summary) ||
    asString(item.content_text);

  if (htmlCandidate && /<[a-z][\s\S]*>/i.test(htmlCandidate)) {
    const clipped = parseClipHtml(
      `<html><body><article>${htmlCandidate}</article></body></html>`,
      linkUrl ?? feedUrl,
    );
    return clipped.markdown.trim() || htmlCandidate.replace(/<[^>]+>/g, " ").trim();
  }
  return htmlCandidate;
}

function parseSingleFeedEntry(item: Record<string, unknown>, feedUrl: string): ParsedFeedEntry {
  const titleVal = readTitleValue(item.title);
  const linkUrl = resolveFeedEntryUrl(item);
  const markdown = resolveFeedEntryMarkdown(item, linkUrl, feedUrl);
  const finalTitle = titleVal || linkUrl || "Feed Item";
  const publishedAt =
    asString(item.pubDate) ||
    asString(item.published) ||
    asString(item.updated) ||
    asString(item.date_published) ||
    null;
  const author =
    asString(item.author) ||
    asString((item.author as { name?: unknown } | undefined)?.name) ||
    asString((item.dc as { creator?: unknown } | undefined)?.creator) ||
    null;

  return {
    title: finalTitle,
    url: linkUrl,
    markdown: markdown || finalTitle,
    publishedAt,
    author,
  };
}

export function extractFeedEntries(rawFeedText: string, feedUrl: string): {
  readonly feedTitle: string;
  readonly items: ParsedFeedEntry[];
} {
  let parsed: ReturnType<typeof parseFeed>;
  try {
    parsed = parseFeed(rawFeedText);
  } catch (err) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Failed to parse feed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const feedObj = parsed.feed as Record<string, unknown>;
  const feedTitle = readTitleValue(feedObj.title) || feedUrl;
  const items = readFeedEntries(feedObj)
    .slice(0, 50)
    .map((item) => parseSingleFeedEntry(item, feedUrl));

  return { feedTitle, items };
}

export async function safeFetchFeed(
  transport: SafeFetchTransport,
  rawUrl: string,
  headers: Record<string, string>,
): Promise<{
  readonly status: number;
  readonly text: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
}> {
  const { response: res } = await safeFetchExternal(rawUrl, {
    transport,
    maxRedirects: MAX_REDIRECTS,
    init: {
      headers: {
        "user-agent": "Inkade-Feed-Reader/1.0",
        accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, */*",
        ...headers,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  });

  if (res.status === 304) {
    return {
      status: 304,
      text: "",
      etag: res.headers.get("etag"),
      lastModified: res.headers.get("last-modified"),
    };
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => { /* best-effort response drain on non-OK feed status */ });
    throw new InkadeError("VALIDATION_ERROR", `Feed fetch failed with HTTP ${res.status}`);
  }

  const bytes = await readBytesWithLimit(res, MAX_RSS_BYTES);
  return {
    status: res.status,
    text: new TextDecoder().decode(bytes),
    etag: res.headers.get("etag"),
    lastModified: res.headers.get("last-modified"),
  };
}
