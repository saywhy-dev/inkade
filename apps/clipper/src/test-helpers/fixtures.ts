import type { ExtractedArticle } from "@inkade/clipper-core/extractor";

export function makeSampleArticle(
  overrides: Partial<ExtractedArticle> = {},
): ExtractedArticle {
  return {
    url: "https://example.com/post",
    title: "Sample Clipped Article",
    markdown: "# Sample Clipped Article\n\nBody paragraph.",
    excerpt: "Body paragraph.",
    htmlSnapshot: "<article><h1>Sample Clipped Article</h1><p>Body paragraph.</p></article>",
    cleanHtml: "<article><h1>Sample Clipped Article</h1><p>Body paragraph.</p></article>",
    imageUrls: [],
    meta: { domain: "example.com" },
    variables: {},
    extractor: "defuddle-full",
    ...overrides,
  };
}

export function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  if (!merged.has("content-type")) {
    merged.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(body), { status, headers: merged });
}

export function createDeferredResponse(): {
  readonly sendResponse: (res: unknown) => void;
  readonly promise: Promise<unknown>;
} {
  let resolveFn!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => {
    resolveFn = resolve;
  });
  return {
    sendResponse: (res: unknown) => resolveFn(res),
    promise,
  };
}
