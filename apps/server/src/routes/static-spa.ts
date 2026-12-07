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
  const stripped = html.replace(/<base\b[^>]*>\s*/gi, "");
  const injection = `<base href="${baseHref}" /><script>window.__INKADE_BASE_PATH__=${safeJsonForInlineScript(prefix)};</script>`;
  const headMatch = /<head[^>]*>/i.exec(stripped);
  if (!headMatch) {
    return `${injection}${stripped}`;
  }
  const insertAt = headMatch.index + headMatch[0].length;
  return `${stripped.slice(0, insertAt)}${injection}${stripped.slice(insertAt)}`;
}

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

export interface RegisterStaticSpaOptions {
  readonly webDistDir?: string | undefined;
  readonly configuredBasePath: string;
  readonly logger: ServerLogger;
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
    app.get("*", (c) => {
      const reqPrefix = sanitizeForwardedPrefix(
        c.req.header("x-forwarded-prefix") ?? options.configuredBasePath,
      );
      const reqPath = resolveRequestSubpath(c.req.path, reqPrefix);
      if (isNonSpaEndpoint(reqPath) || extname(reqPath) !== "") {
        return c.notFound();
      }
      return new Response(injectHtmlBaseAndPrefix(SIDECAR_FALLBACK_HTML, reqPrefix), {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      });
    });
    return;
  }

  const webRoot = resolve(webDistRaw);
  app.get("*", async (c) => {
    const reqPrefix = sanitizeForwardedPrefix(
      c.req.header("x-forwarded-prefix") ?? options.configuredBasePath,
    );
    const reqPath = resolveRequestSubpath(c.req.path, reqPrefix);
    if (isNonSpaEndpoint(reqPath)) {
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
