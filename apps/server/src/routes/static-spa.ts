import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Hono } from "hono";
import { sanitizeForwardedPrefix } from "../lib/forwarded-origin.ts";
import { safeJsonForInlineScript } from "../lib/inline-script.ts";
import type { ServerLogger } from "../logger.ts";
import type { InkadeAppEnv } from "../types.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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

function injectHtmlBaseAndPrefix(html: string, prefix: string): string {
  const baseHref = prefix ? `${prefix}/` : "/";
  const injection = `<base href="${baseHref}" /><script>window.__INKADE_BASE_PATH__=${safeJsonForInlineScript(prefix)};</script>`;
  const headMatch = /<head[^>]*>/i.exec(html);
  if (!headMatch) {
    return `${injection}${html}`;
  }
  const insertAt = headMatch.index + headMatch[0].length;
  return `${html.slice(0, insertAt)}${injection}${html.slice(insertAt)}`;
}

export interface RegisterStaticSpaOptions {
  readonly webDistDir?: string | undefined;
  readonly configuredBasePath: string;
  readonly logger: ServerLogger;
}

/**
 * Registers optional static SPA asset serving with reverse-proxy prefix injection and traversal protection.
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

  if (!webDistRaw || !existsSync(webDistRaw)) {
    return;
  }

  const webRoot = resolve(webDistRaw);
  app.get("*", async (c) => {
    const reqPrefix = sanitizeForwardedPrefix(
      c.req.header("x-forwarded-prefix") ?? options.configuredBasePath,
    );
    const rawPath = c.req.path;
    const reqPath =
      reqPrefix && (rawPath === reqPrefix || rawPath.startsWith(`${reqPrefix}/`))
        ? rawPath.slice(reqPrefix.length) || "/"
        : rawPath;
    if (
      reqPath.startsWith("/api/") ||
      reqPath === "/mcp" ||
      reqPath === "/sandbox" ||
      reqPath.startsWith("/sandbox/")
    ) {
      return c.notFound();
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
    if (!targetFile && !extname(reqPath)) {
      targetFile = join(webRoot, "index.html");
    }
    if (!targetFile) {
      return c.notFound();
    }

    try {
      const bytes = await readFile(targetFile);
      const lowerTarget = targetFile.toLowerCase();
      const contentType =
        CONTENT_TYPES[extname(targetFile).toLowerCase()] ?? "application/octet-stream";
      const isHtml = lowerTarget.endsWith(".html");
      const isMutableShellFile =
        isHtml ||
        lowerTarget.endsWith("/sw.js") ||
        lowerTarget.endsWith("/registersw.js") ||
        lowerTarget.endsWith("/manifest.webmanifest");
      const cacheControl = reqPath.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : isMutableShellFile
          ? "no-cache"
          : "public, max-age=3600";
      const body = isHtml
        ? injectHtmlBaseAndPrefix(bytes.toString("utf8"), reqPrefix)
        : new Uint8Array(bytes);
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": contentType,
          "cache-control": cacheControl,
        },
      });
    } catch (err) {
      options.logger.warn({ err, targetFile }, "Failed to read static SPA asset");
      return c.notFound();
    }
  });
}
