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

  const items: ParsedFeedEntry[] = [];
  let feedTitle = feedUrl;

  const feedObj = parsed.feed as Record<string, unknown>;
  if (typeof feedObj.title === "string" && feedObj.title.trim()) {
    feedTitle = feedObj.title.trim();
  } else if (
    feedObj.title &&
    typeof feedObj.title === "object" &&
    "value" in feedObj.title &&
    typeof (feedObj.title as { value?: unknown }).value === "string"
  ) {
    feedTitle = ((feedObj.title as { value: string }).value).trim() || feedTitle;
  }

  const rawEntries = Array.isArray(feedObj.items)
    ? (feedObj.items as Array<Record<string, unknown>>)
    : Array.isArray(feedObj.entries)
      ? (feedObj.entries as Array<Record<string, unknown>>)
      : [];

  for (const item of rawEntries.slice(0, 50)) {
    const titleVal =
      typeof item.title === "string"
        ? item.title.trim()
        : item.title && typeof item.title === "object" && "value" in item.title
          ? asString((item.title as { value?: unknown }).value)
          : "";

    let linkUrl: string | null = null;
    if (typeof item.link === "string" && item.link.trim()) {
      linkUrl = item.link.trim();
    } else if (typeof item.url === "string" && item.url.trim()) {
      linkUrl = item.url.trim();
    } else if (Array.isArray(item.links)) {
      const alt = item.links.find(
        (l) =>
          l &&
          typeof l === "object" &&
          typeof (l as { href?: unknown }).href === "string" &&
          (!(l as { rel?: unknown }).rel || (l as { rel?: unknown }).rel === "alternate"),
      ) as { href?: string } | undefined;
      if (alt?.href) linkUrl = alt.href.trim();
    }

    const htmlCandidate =
      asString((item.content as { encoded?: unknown } | undefined)?.encoded) ||
      asString((item.content as { value?: unknown } | undefined)?.value) ||
      asString(item.content_html) ||
      asString(item.content) ||
      asString(item.description) ||
      asString((item.summary as { value?: unknown } | undefined)?.value) ||
      asString(item.summary) ||
      asString(item.content_text);

    let markdown = htmlCandidate;
    if (htmlCandidate && /<[a-z][\s\S]*>/i.test(htmlCandidate)) {
      const clipped = parseClipHtml(
        `<html><body><article>${htmlCandidate}</article></body></html>`,
        linkUrl ?? feedUrl,
      );
      markdown = clipped.markdown.trim() || htmlCandidate.replace(/<[^>]+>/g, " ").trim();
    }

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

    items.push({
      title: finalTitle,
      url: linkUrl,
      markdown: markdown || finalTitle,
      publishedAt,
      author,
    });
  }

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
