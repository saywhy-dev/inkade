export const CLIPPER_ROOT_ELEMENT_ID = "inkade-clipper-root";
export const CLIPPER_UI_CHROME_ATTR = "data-inkade-ui-chrome";
export const DEFAULT_MAX_EXTRACTED_IMAGES = 30;

const MIME_EXTENSION_MAP: readonly (readonly [string, string])[] = [
  ["webp", "webp"],
  ["png", "png"],
  ["gif", "gif"],
  ["svg", "svg"],
];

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

/** Parses `rawUrl` safely without throwing on malformed input. */
export function safeParseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

/** Extracts the hostname from `rawUrl`, returning `""` for invalid URLs. */
export function safeDomain(rawUrl: string): string {
  return safeParseUrl(rawUrl)?.hostname ?? "";
}

/** Runtime type guard for promises and thenables returned by sync/async extractors. */
export function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(
    value &&
      (value instanceof Promise ||
        (typeof value === "object" && typeof (value as { then?: unknown }).then === "function")),
  );
}

/** Formats multi-line text as a Markdown blockquote (`>` on blank lines). */
export function formatMarkdownBlockquote(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/**
 * Selects the highest-resolution image candidate from an HTML `srcset` attribute.
 */
export function pickBestSrcsetCandidate(srcset: string | null): string | null {
  if (!srcset) return null;
  const candidates = srcset
    .split(",")
    .map((entry) => entry.trim().split(/\s+/))
    .filter((parts) => Boolean(parts[0]))
    .map((parts) => ({
      url: parts[0]!,
      weight: parts[1]?.endsWith("w")
        ? Number.parseInt(parts[1], 10) || 0
        : parts[1]?.endsWith("x")
          ? Math.round((Number.parseFloat(parts[1]) || 1) * 1000)
          : 0,
    }));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0]?.url ?? null;
}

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
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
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
  const parsed = safeParseUrl(imageUrl);
  if (parsed) {
    const last = parsed.pathname.split("/").filter(Boolean).pop();
    if (last && /\.[a-zA-Z0-9]{2,5}$/.test(last)) {
      if (mimeType === "image/webp" && !last.toLowerCase().endsWith(".webp")) {
        return `${last.replace(/\.[^.]+$/, "")}.webp`.slice(0, 120);
      }
      return last.slice(0, 120);
    }
  }
  const ext = MIME_EXTENSION_MAP.find(([needle]) => mimeType.includes(needle))?.[1] ?? "jpg";
  return `clip-image-${idx + 1}.${ext}`;
}
