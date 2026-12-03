import {
  extractArticleFromDocument,
  extractArticleFromDocumentAsync,
  type ClipperFetchLike,
  type ExtractedArticle,
} from "@inkade/clipper-core/extractor";
import { parseHTML } from "linkedom";

export type ParsedClipExtractorTier = "tier0-site-adapter" | "tier1-defuddle" | "fallback";

export interface ParsedClipResult {
  readonly title: string;
  readonly markdown: string;
  readonly meta: Record<string, unknown>;
  readonly extractor: ParsedClipExtractorTier;
  readonly adapterId?: string | undefined;
}

function mapExtractedToParsedClip(extracted: ExtractedArticle): ParsedClipResult {
  if (extracted.extractor.startsWith("adapter:")) {
    return {
      title: extracted.title,
      markdown: extracted.markdown,
      meta: { ...extracted.meta },
      extractor: "tier0-site-adapter",
      adapterId: extracted.extractor.slice("adapter:".length),
    };
  }
  return {
    title: extracted.title,
    markdown: extracted.markdown,
    meta: { ...extracted.meta },
    extractor: extracted.extractor === "fallback" ? "fallback" : "tier1-defuddle",
  };
}

export function parseClipHtml(html: string, pageUrl: string): ParsedClipResult {
  const { document } = parseHTML(html);
  const extracted = extractArticleFromDocument(document, pageUrl, { useAsync: false });
  return mapExtractedToParsedClip(extracted);
}

export async function parseClipHtmlAsync(
  html: string,
  pageUrl: string,
  options?: { readonly fetchFn?: ClipperFetchLike | undefined },
): Promise<ParsedClipResult> {
  const { document } = parseHTML(html);
  const extracted = await extractArticleFromDocumentAsync(document, pageUrl, {
    useAsync: Boolean(options?.fetchFn),
    fetchFn: options?.fetchFn,
  });
  return mapExtractedToParsedClip(extracted);
}
