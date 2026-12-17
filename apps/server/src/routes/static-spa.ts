import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { safeDecodeUriComponent } from "@inkade/core";
import type { Hono } from "hono";
import { sanitizeForwardedPrefix } from "../lib/forwarded-origin.ts";
import type { ServerLogger } from "../logger.ts";
import type { InkadeAppEnv } from "../types.ts";
import {
  injectSpaHeadHtml,
  resolvePublicPageSeoMeta,
  type PublicSeoServices,
} from "./public-seo-meta.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const SIDECAR_FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Inkade Sidecar</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    main { max-width: 520px; width: 100%; border: 1px solid rgba(128, 128, 128, 0.25); border-radius: 12px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p { margin: 0 0 16px; line-height: 1.5; opacity: 0.85; }
    ul { margin: 0; padding-left: 18px; line-height: 1.8; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
  </style>
</head>
<body>
  <div id="root">
    <main>
      <h1>Inkade Local Sidecar</h1>
      <p>The local Inkade API and MCP sidecar is running. Open the Inkade Desktop app to access the full workspace UI.</p>
      <ul>
        <li>Health probe: <a href="./api/v1/health"><code>/api/v1/health</code></a></li>
        <li>MCP endpoint: <code>/mcp</code></li>
      </ul>
    </main>
  </div>
</body>
</html>
`;

function resolveRequestSubpath(rawPath: string, reqPrefix: string): string {
  if (reqPrefix && (rawPath === reqPrefix || rawPath.startsWith(`${reqPrefix}/`))) {
    return rawPath.slice(reqPrefix.length) || "/";
  }
  return rawPath;
}

function extractRawUrlPathname(rawUrl: string): string {
  const withoutQuery = rawUrl.split(/[?#]/, 1)[0] ?? "/";
  const schemeIdx = withoutQuery.indexOf("://");
  if (schemeIdx === -1) return withoutQuery;
  const slashIdx = withoutQuery.indexOf("/", schemeIdx + 3);
  return slashIdx === -1 ? "/" : withoutQuery.slice(slashIdx);
}

function isNonSpaEndpoint(reqPath: string): boolean {
  return (
    reqPath === "/api" ||
    reqPath.startsWith("/api/") ||
    reqPath === "/mcp" ||
    reqPath.startsWith("/mcp/") ||
    reqPath === "/internal" ||
    reqPath.startsWith("/internal/") ||
    reqPath === "/sandbox" ||
    reqPath.startsWith("/sandbox/") ||
    reqPath === "/events" ||
    reqPath.startsWith("/events/")
  );
}

const MAX_STATIC_CACHE_ENTRIES = 64;
const MAX_STATIC_CACHE_TOTAL_BYTES = 16 * 1024 * 1024;
const PRECOMPRESSIBLE_ASSET_EXTS = new Set([".js", ".css", ".wasm", ".svg"]);

interface CachedStaticAsset {
  readonly mtimeMs: number;
  readonly size: number;
  readonly rawBytes: Uint8Array<ArrayBuffer>;
  readonly htmlTemplate: string | null;
  readonly rawEtag: string;
  readonly brBytes: Uint8Array<ArrayBuffer> | null;
  readonly brMtimeMs: number | null;
  readonly brEtag: string | null;
  readonly gzBytes: Uint8Array<ArrayBuffer> | null;
  readonly gzMtimeMs: number | null;
  readonly gzEtag: string | null;
  readonly totalBytes: number;
}

function computeStrongEtag(bytes: Uint8Array, variant: string): string {
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  return `"${digest}-${variant}"`;
}

function matchesIfNoneMatch(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const normalizeTag = (tag: string): string => tag.trim().replace(/^W\//i, "");
  const target = normalizeTag(etag);
  return trimmed.split(",").some((candidate) => normalizeTag(candidate) === target);
}

function parseAcceptEncodingQuality(header: string | undefined, targetCoding: "br" | "gzip"): number {
  if (!header) return 0;
  let explicitQ: number | null = null;
  let wildcardQ: number | null = null;
  for (const part of header.split(",")) {
    const [rawCoding, ...params] = part.trim().split(";");
    const coding = rawCoding?.trim().toLowerCase();
    if (!coding) continue;
    let q = 1;
    for (const param of params) {
      const [key, val] = param.trim().split("=");
      if (key?.trim().toLowerCase() === "q" && val !== undefined) {
        const parsed = Number.parseFloat(val.trim());
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      }
    }
    if (coding === targetCoding || (targetCoding === "gzip" && coding === "x-gzip")) {
      explicitQ = q;
    } else if (coding === "*") {
      wildcardQ = q;
    }
  }
  return explicitQ ?? wildcardQ ?? 0;
}

function negotiatePrecompressedEncoding(
  acceptEncoding: string | undefined,
  hasBr: boolean,
  hasGz: boolean,
): "br" | "gzip" | null {
  if (!acceptEncoding || (!hasBr && !hasGz)) return null;
  const brQ = parseAcceptEncodingQuality(acceptEncoding, "br");
  const gzQ = parseAcceptEncodingQuality(acceptEncoding, "gzip");
  if (hasBr && brQ > 0 && (!hasGz || brQ >= gzQ)) {
    return "br";
  }
  if (hasGz && gzQ > 0) {
    return "gzip";
  }
  return null;
}

async function tryStatRegularFile(
  filePath: string,
): Promise<{ readonly mtimeMs: number; readonly size: number } | null> {
  if (!existsSync(filePath)) return null;
  const info = await stat(filePath);
  return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : null;
}

function isMutableShellPath(targetFile: string): boolean {
  const normalized = (sep === "\\" ? targetFile.replace(/\\/g, "/") : targetFile).toLowerCase();
  return (
    normalized.endsWith("/sw.js") ||
    normalized.endsWith("/registersw.js") ||
    normalized.endsWith("/manifest.webmanifest") ||
    normalized.endsWith("/prewarm-manifest.json")
  );
}

async function buildHtmlResponse(args: {
  readonly template: string;
  readonly reqPrefix: string;
  readonly reqPath: string;
  readonly ifNoneMatch: string | undefined;
  readonly options: RegisterStaticSpaOptions;
}): Promise<Response> {
  const seoMeta = await resolvePublicPageSeoMeta(
    args.reqPath,
    args.options.publicSeoServices,
    args.options.logger,
  );
  const html = injectSpaHeadHtml(args.template, args.reqPrefix, seoMeta);
  const htmlBytes = Buffer.from(html, "utf8");
  const etag = computeStrongEtag(htmlBytes, "html");
  const vary =
    args.options.trustProxy === true ? "X-Forwarded-Prefix, Accept-Encoding" : "Accept-Encoding";
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-cache",
    etag,
    vary,
  };
  if (matchesIfNoneMatch(args.ifNoneMatch, etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(htmlBytes, {
    status: 200,
    headers: {
      ...headers,
      "content-length": String(htmlBytes.byteLength),
    },
  });
}

export interface RegisterStaticSpaOptions {
  readonly webDistDir?: string | undefined;
  readonly configuredBasePath: string;
  readonly logger: ServerLogger;
  readonly publicSeoServices?: PublicSeoServices | undefined;
  /** Honour `X-Forwarded-Prefix` only when the deployment trusts a reverse proxy. */
  readonly trustProxy?: boolean | undefined;
}

/**
 * Registers optional static SPA asset serving with reverse-proxy prefix injection, traversal protection,
 * and a standalone status landing shell when compiled without an external `web/dist` directory.
 */
export function registerStaticSpaRoutes(
  app: Hono<InkadeAppEnv>,
  options: RegisterStaticSpaOptions,
): void {
  const defaultWebDist = resolve(import.meta.dir, "../../../web/dist");
  const configuredWebDist = options.webDistDir ?? process.env.INKADE_WEB_DIST_DIR;
  const disableStatic = process.env.INKADE_DISABLE_STATIC === "true";
  const webDistRaw =
    configuredWebDist ??
    (!disableStatic && existsSync(join(defaultWebDist, "index.html"))
      ? defaultWebDist
      : undefined);

  if (!webDistRaw || !existsSync(join(resolve(webDistRaw), "index.html"))) {
    if (disableStatic && !options.webDistDir) {
      return;
    }
    app.get("*", async (c) => {
      const reqPrefix = sanitizeForwardedPrefix(
        options.trustProxy === true
          ? (c.req.header("x-forwarded-prefix") ?? options.configuredBasePath)
          : options.configuredBasePath,
      );
      const reqPath = resolveRequestSubpath(c.req.path, reqPrefix);
      if (isNonSpaEndpoint(reqPath) || extname(reqPath) !== "") {
        return c.notFound();
      }
      return buildHtmlResponse({
        template: SIDECAR_FALLBACK_HTML,
        reqPrefix,
        reqPath,
        ifNoneMatch: c.req.header("if-none-match"),
        options,
      });
    });
    return;
  }

  const webRoot = resolve(webDistRaw);
  const assetCache = new Map<string, CachedStaticAsset>();
  let totalCacheBytes = 0;

  const deleteCacheEntry = (key: string): void => {
    const existing = assetCache.get(key);
    if (!existing) return;
    totalCacheBytes -= existing.totalBytes;
    assetCache.delete(key);
  };

  const getOrLoadCachedAsset = async (
    targetFile: string,
    isHtml: boolean,
  ): Promise<CachedStaticAsset> => {
    const rawStat = await stat(targetFile);
    const ext = extname(targetFile).toLowerCase();
    const canPrecompress = !isHtml && PRECOMPRESSIBLE_ASSET_EXTS.has(ext);
    const [brInfo, gzInfo] = canPrecompress
      ? await Promise.all([
          tryStatRegularFile(`${targetFile}.br`),
          tryStatRegularFile(`${targetFile}.gz`),
        ])
      : [null, null];

    const cached = assetCache.get(targetFile);
    if (
      cached &&
      cached.mtimeMs === rawStat.mtimeMs &&
      cached.size === rawStat.size &&
      cached.brMtimeMs === (brInfo?.mtimeMs ?? null) &&
      cached.gzMtimeMs === (gzInfo?.mtimeMs ?? null)
    ) {
      assetCache.delete(targetFile);
      assetCache.set(targetFile, cached);
      return cached;
    }

    if (cached) {
      deleteCacheEntry(targetFile);
    }

    const [rawBuf, brBuf, gzBuf] = await Promise.all([
      readFile(targetFile),
      brInfo ? readFile(`${targetFile}.br`) : Promise.resolve(null),
      gzInfo ? readFile(`${targetFile}.gz`) : Promise.resolve(null),
    ]);

    const rawBytes = new Uint8Array(rawBuf);
    const brBytes = brBuf ? new Uint8Array(brBuf) : null;
    const gzBytes = gzBuf ? new Uint8Array(gzBuf) : null;
    const entry: CachedStaticAsset = {
      mtimeMs: rawStat.mtimeMs,
      size: rawStat.size,
      rawBytes,
      htmlTemplate: isHtml ? rawBuf.toString("utf8") : null,
      rawEtag: isHtml ? "" : computeStrongEtag(rawBytes, "id"),
      brBytes,
      brMtimeMs: brInfo?.mtimeMs ?? null,
      brEtag: brBytes ? computeStrongEtag(brBytes, "br") : null,
      gzBytes,
      gzMtimeMs: gzInfo?.mtimeMs ?? null,
      gzEtag: gzBytes ? computeStrongEtag(gzBytes, "gz") : null,
      totalBytes:
        rawBytes.byteLength + (brBytes?.byteLength ?? 0) + (gzBytes?.byteLength ?? 0),
    };

    if (entry.totalBytes <= MAX_STATIC_CACHE_TOTAL_BYTES) {
      while (
        assetCache.size >= MAX_STATIC_CACHE_ENTRIES ||
        totalCacheBytes + entry.totalBytes > MAX_STATIC_CACHE_TOTAL_BYTES
      ) {
        const oldestKey = assetCache.keys().next().value;
        if (oldestKey === undefined) break;
        deleteCacheEntry(oldestKey);
      }
      assetCache.set(targetFile, entry);
      totalCacheBytes += entry.totalBytes;
    }

    return entry;
  };

  app.get("*", async (c) => {
    const reqPrefix = sanitizeForwardedPrefix(
      options.trustProxy === true
        ? (c.req.header("x-forwarded-prefix") ?? options.configuredBasePath)
        : options.configuredBasePath,
    );
    const reqPath = resolveRequestSubpath(c.req.path, reqPrefix);
    if (isNonSpaEndpoint(reqPath)) {
      return c.notFound();
    }
    const rawPathname = extractRawUrlPathname(c.req.url);
    for (const candidatePath of [rawPathname, safeDecodeUriComponent(rawPathname), safeDecodeUriComponent(reqPath)]) {
      if (candidatePath.includes("\0") || candidatePath.split(/[\\/]/).includes("..")) {
        return c.notFound();
      }
    }
    const relative = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const candidate = resolve(webRoot, relative);
    const isInsideRoot = candidate === webRoot || candidate.startsWith(webRoot + sep);
    if (!isInsideRoot) {
      return c.notFound();
    }

    let targetFile: string | null = null;
    if (existsSync(candidate)) {
      const info = await stat(candidate);
      if (info.isFile()) {
        targetFile = candidate;
      }
    }
    if (!targetFile && !extname(reqPath) && reqPath !== "/assets" && !reqPath.startsWith("/assets/")) {
      targetFile = join(webRoot, "index.html");
    }
    if (!targetFile) {
      return c.notFound();
    }

    try {
      const lowerTarget = targetFile.toLowerCase();
      const isHtml = lowerTarget.endsWith(".html");
      const entry = await getOrLoadCachedAsset(targetFile, isHtml);

      if (isHtml) {
        return await buildHtmlResponse({
          template: entry.htmlTemplate ?? Buffer.from(entry.rawBytes).toString("utf8"),
          reqPrefix,
          reqPath,
          ifNoneMatch: c.req.header("if-none-match"),
          options,
        });
      }

      const contentType =
        CONTENT_TYPES[extname(targetFile).toLowerCase()] ?? "application/octet-stream";
      const isMutableShellFile = isMutableShellPath(targetFile);
      const cacheControl = reqPath.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : isMutableShellFile
          ? "no-cache"
          : "public, max-age=3600";

      const selectedEncoding = negotiatePrecompressedEncoding(
        c.req.header("accept-encoding"),
        entry.brBytes !== null,
        entry.gzBytes !== null,
      );
      const variant =
        selectedEncoding === "br" && entry.brBytes !== null && entry.brEtag !== null
          ? { body: entry.brBytes, etag: entry.brEtag }
          : selectedEncoding === "gzip" && entry.gzBytes !== null && entry.gzEtag !== null
            ? { body: entry.gzBytes, etag: entry.gzEtag }
            : { body: entry.rawBytes, etag: entry.rawEtag };
      const { body, etag } = variant;

      const headers: Record<string, string> = {
        "content-type": contentType,
        "cache-control": cacheControl,
        etag,
        ...(selectedEncoding !== null || entry.brBytes !== null || entry.gzBytes !== null
          ? { vary: "Accept-Encoding" }
          : {}),
        ...(selectedEncoding !== null ? { "content-encoding": selectedEncoding } : {}),
      };

      if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(body, {
        status: 200,
        headers: {
          ...headers,
          "content-length": String(body.byteLength),
        },
      });
    } catch (err) {
      options.logger.warn({ err, targetFile }, "Failed to read static SPA asset");
      return c.notFound();
    }
  });
}
