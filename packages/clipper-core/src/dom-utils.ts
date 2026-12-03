import { pickBestSrcsetCandidate } from "./markdown.ts";

export const DEFAULT_MAX_EXTRACTED_IMAGES = 30;

export type ClipperFetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface SiteAdapterExecutionContext {
  readonly pointerTargetElement?: Element | null | undefined;
  readonly fetchFn?: ClipperFetchLike | undefined;
}

export interface SiteAdapterResult {
  readonly id: string;
  readonly title?: string | undefined;
  readonly author?: string | undefined;
  readonly published?: string | undefined;
  readonly site?: string | undefined;
  readonly description?: string | undefined;
  readonly image?: string | undefined;
  readonly contentHtml?: string | undefined;
  readonly markdown?: string | undefined;
  readonly imageUrls?: readonly string[] | undefined;
  readonly variables?: Readonly<Record<string, string>> | undefined;
}

export type SiteAdapterExecutor = (
  doc: Document,
  pageUrl: string,
  ctx: SiteAdapterExecutionContext,
) => Promise<SiteAdapterResult | null> | SiteAdapterResult | null;

/**
 * Resolves a candidate DOM image or link URL against `baseUrl`, filtering out non-HTTP(S) schemes.
 */
export function resolveAbsoluteHttpUrl(
  rawSrc: string | null | undefined,
  baseUrl: string,
): string | null {
  if (!rawSrc) return null;
  const trimmed = rawSrc.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts deduplicated http/https image URLs from an HTML fragment or document element,
 * resolving relative paths and lazy-loaded attributes.
 */
export function collectImageUrlsFromDocument(
  root: ParentNode,
  baseUrl: string,
  limit = DEFAULT_MAX_EXTRACTED_IMAGES,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const images = root.querySelectorAll("img");
  for (const img of images) {
    if (urls.length >= limit) break;
    const candidate =
      img.getAttribute("data-original") ??
      img.getAttribute("data-actualsrc") ??
      img.getAttribute("data-src") ??
      pickBestSrcsetCandidate(img.getAttribute("srcset")) ??
      img.getAttribute("src");
    const resolved = resolveAbsoluteHttpUrl(candidate, baseUrl);
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      urls.push(resolved);
    }
  }
  return urls;
}

/**
 * Derives a safe upload filename for a mirrored image URL and resolved MIME type.
 */
export function inferClipImageFilename(imageUrl: string, mimeType: string, idx: number): string {
  try {
    const pathname = new URL(imageUrl).pathname;
    const last = pathname.split("/").filter(Boolean).pop();
    if (last && /\.[a-zA-Z0-9]{2,5}$/.test(last)) {
      if (mimeType === "image/webp" && !last.toLowerCase().endsWith(".webp")) {
        return `${last.replace(/\.[^.]+$/, "")}.webp`.slice(0, 120);
      }
      return last.slice(0, 120);
    }
  } catch {
    // ignore malformed URL
  }
  const ext = mimeType.includes("webp")
    ? "webp"
    : mimeType.includes("png")
      ? "png"
      : mimeType.includes("gif")
        ? "gif"
        : mimeType.includes("svg")
          ? "svg"
          : "jpg";
  return `clip-image-${idx + 1}.${ext}`;
}
