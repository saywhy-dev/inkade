import { normalizeBaseUrl, sanitizeRelativeWebPath } from "@inkade/core";
import { WEB_SHELL_STORAGE_KEYS } from "../storage/keys.ts";
export {
  buildMobileDocumentRoutePath,
  buildMobileProjectRoutePath,
  buildMobileSpaceRoutePath,
  mapDeepLinkToShellAction,
  type DeepLinkShellAction,
} from "./deep-link-mapper.ts";

export interface MobileEditorBootstrapInput {
  readonly platform: string;
  readonly locale?: string | null | undefined;
}

export interface ResolveWebViewShellEntryInput {
  readonly serverBaseUrl: string;
  readonly platform: string;
  readonly bundledShellOrigin?: string | null | undefined;
  readonly initialPath?: string | null | undefined;
}

export interface WebViewShellEntryResolution {
  readonly uri: string;
  readonly isBundledOffline: boolean;
  readonly bundledOrigin: string | null;
}

export interface ClassifyWebViewNavigationOptions {
  readonly bundledOrigin?: string | null | undefined;
}

export type WebViewNavigationPolicy = "allow_in_webview" | "open_external" | "block";

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Generates a lean, XSS-safe bootstrap script injected into the embedded mobile editor WebView
 * before content loads. Sets `data-mobile-editor="true"`, `data-mobile-platform`, and optional
 * i18n locale storage — NEVER injects Bearer tokens into JS/localStorage and NEVER overrides
 * `window.fetch`.
 */
export function buildMobileEditorBootstrapScript(input: MobileEditorBootstrapInput): string {
  const localeKey = safeInlineJson(WEB_SHELL_STORAGE_KEYS.locale);
  const localeLine = input.locale
    ? `if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") { window.localStorage.setItem(${localeKey}, ${safeInlineJson(input.locale)}); }`
    : "";

  return `(function () {
  try {
    ${localeLine}
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.mobileEditor = "true";
      document.documentElement.dataset.mobilePlatform = ${safeInlineJson(input.platform)};
    }
  } catch (e) {}
})(); true;`;
}

export function resolveShellRouteUrl(baseUrl: string, path?: string | null): string {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const safePath = sanitizeRelativeWebPath(path, "/daily");
  return `${normalizedBase}${safePath}`;
}

/**
 * Resolves whether the embedded editor WebView loads the local bundled offline origin
 * (`inkade-app://localhost` on iOS or `https://appassets.androidplatform.net` on Android)
 * or falls back to the configured remote server URL.
 */
export function resolveWebViewShellEntry(
  input: ResolveWebViewShellEntryInput,
): WebViewShellEntryResolution {
  const safePath = sanitizeRelativeWebPath(input.initialPath, "/daily");
  const cleanBundledOrigin = input.bundledShellOrigin?.trim().replace(/\/+$/, "") || null;
  if (cleanBundledOrigin) {
    return {
      uri: `${cleanBundledOrigin}${safePath}`,
      isBundledOffline: true,
      bundledOrigin: cleanBundledOrigin,
    };
  }
  return {
    uri: resolveShellRouteUrl(input.serverBaseUrl, safePath),
    isBundledOffline: false,
    bundledOrigin: null,
  };
}

function canonicalUrlOriginKey(parsed: URL): string {
  const proto = parsed.protocol.toLowerCase();
  if (proto === "http:" || proto === "https:") {
    return parsed.origin.toLowerCase();
  }
  return `${proto}//${parsed.host.toLowerCase()}`;
}

/**
 * Classifies WebView navigation requests so only same-origin HTTP(S) pages or the active bundled
 * offline origin (`inkade-app://localhost` / `https://appassets.androidplatform.net`) load
 * inside the WebView.
 */
export function classifyWebViewNavigation(
  requestUrl: string,
  baseUrl: string,
  options?: ClassifyWebViewNavigationOptions,
): WebViewNavigationPolicy {
  const clean = requestUrl.trim();
  if (!clean) return "block";
  if (clean === "about:blank") return "allow_in_webview";

  let req: URL;
  let base: URL;
  try {
    req = new URL(clean);
    base = new URL(baseUrl);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return "block";
  }

  const protocol = req.protocol.toLowerCase();
  if (
    protocol === "javascript:" ||
    protocol === "data:" ||
    protocol === "file:" ||
    protocol === "vbscript:" ||
    protocol === "blob:"
  ) {
    return "block";
  }

  if (options?.bundledOrigin) {
    try {
      const bundled = new URL(options.bundledOrigin);
      if (canonicalUrlOriginKey(req) === canonicalUrlOriginKey(bundled)) {
        return "allow_in_webview";
      }
    } catch {
      // Ignore malformed bundledOrigin override and continue standard origin checks.
    }
  }

  if ((protocol === "http:" || protocol === "https:") && req.origin === base.origin) {
    return "allow_in_webview";
  }

  if (/^[a-z][a-z0-9+.-]*:$/.test(protocol) && protocol !== "about:") {
    return "open_external";
  }

  return "block";
}
