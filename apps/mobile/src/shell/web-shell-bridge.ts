import {
  normalizeBaseUrl,
  parseInkadeDeepLink,
  sanitizeRelativeWebPath,
} from "@inkade/core";
import { isCaptureTarget, type CaptureTarget } from "../lib/capture-intent.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { WEB_SHELL_STORAGE_KEYS } from "../storage/keys.ts";

export interface WebShellBootstrapInput {
  readonly authMode: MobileAuthMode;
  readonly token?: string | null | undefined;
  readonly platform: string;
  readonly locale?: string | null | undefined;
}

export type DeepLinkShellAction =
  | {
      readonly kind: "capture";
      readonly params: {
        readonly target?: CaptureTarget | undefined;
        readonly url?: string | undefined;
        readonly text?: string | undefined;
        readonly title?: string | undefined;
        readonly spaceId?: string | undefined;
      };
    }
  | { readonly kind: "shell" }
  | { readonly kind: "connect" }
  | { readonly kind: "web_path"; readonly path: string };

export type WebViewNavigationPolicy = "allow_in_webview" | "open_external" | "block";

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/**
 * Generates an inline bootstrap script run inside the embedded `@inkade/web` WebView before
 * page scripts execute, injecting bearer auth token / locale and marking `data-mobile-shell="native"`.
 */
export function buildWebShellBootstrapScript(input: WebShellBootstrapInput): string {
  const cleanToken =
    input.authMode === "token" && typeof input.token === "string" && input.token.trim().length > 0
      ? input.token.trim()
      : null;

  const bootPayload = {
    version: 1,
    platform: input.platform,
    authMode: input.authMode,
    ...(cleanToken ? { token: cleanToken } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
  };

  const authKey = safeInlineJson(WEB_SHELL_STORAGE_KEYS.authToken);
  const localeKey = safeInlineJson(WEB_SHELL_STORAGE_KEYS.locale);

  return `(function () {
  try {
    window.__INKADE_MOBILE_SHELL__ = ${safeInlineJson(bootPayload)};
    if (typeof window.localStorage !== "undefined") {
      ${
        cleanToken
          ? `window.localStorage.setItem(${authKey}, ${safeInlineJson(cleanToken)});`
          : `window.localStorage.removeItem(${authKey});`
      }
      ${
        input.locale
          ? `window.localStorage.setItem(${localeKey}, ${safeInlineJson(input.locale)});`
          : ""
      }
    }
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.mobileShell = "native";
      document.documentElement.dataset.mobilePlatform = ${safeInlineJson(input.platform)};
    }
  } catch (e) {}
})(); true;`;
}

/**
 * Resolves a safe same-origin workspace URL for the embedded WebView, defaulting to `/daily`.
 */
export function resolveShellRouteUrl(baseUrl: string, path?: string | null): string {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const safePath = sanitizeRelativeWebPath(path, "/daily");
  return `${normalizedBase}${safePath}`;
}

const MOBILE_STATIC_SHELL_ACTIONS: Readonly<Record<string, DeepLinkShellAction>> = {
  shell: { kind: "shell" },
  connect: { kind: "connect" },
};

function normalizeMobileDeepLinkCandidate(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    return `inkade://${trimmed.slice(1)}`;
  }
  return trimmed;
}

/**
 * Maps `inkade://` deep links & Android Share routes into thin-shell destinations using
 * `@inkade/core` `parseInkadeDeepLink` and `sanitizeRelativeWebPath` as the protocol SSOT.
 */
export function mapDeepLinkToShellAction(url: string): DeepLinkShellAction | null {
  const candidate = normalizeMobileDeepLinkCandidate(url);
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "inkade:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const staticAction = MOBILE_STATIC_SHELL_ACTIONS[host];
  if (staticAction) {
    return staticAction;
  }

  if (host === "web") {
    return {
      kind: "web_path",
      path: sanitizeRelativeWebPath(parsed.searchParams.get("path"), "/daily"),
    };
  }

  // Handle bare share intents (`/?text=...`, `inkade://?url=...`) and explicit `inkade://share?...`.
  if (!host || host === "share") {
    const shareText = parsed.searchParams.get("text")?.trim() || undefined;
    const shareUrl = parsed.searchParams.get("url")?.trim() || undefined;
    const shareTitle = parsed.searchParams.get("title")?.trim() || undefined;
    const rawTarget = parsed.searchParams.get("target")?.trim();
    if (!host && !shareText && !shareUrl) return null;
    return {
      kind: "capture",
      params: {
        ...(isCaptureTarget(rawTarget) ? { target: rawTarget } : {}),
        ...(shareUrl ? { url: shareUrl } : {}),
        ...(shareText ? { text: shareText } : {}),
        ...(shareTitle ? { title: shareTitle } : {}),
      },
    };
  }

  const route = parseInkadeDeepLink(candidate);
  if (!route) {
    return null;
  }

  if (route.kind === "capture") {
    return {
      kind: "capture",
      params: {
        ...(route.target ? { target: route.target } : {}),
        ...(route.url ? { url: route.url } : {}),
        ...(route.text ? { text: route.text } : {}),
        ...(route.title ? { title: route.title } : {}),
        ...(route.spaceId ? { spaceId: route.spaceId } : {}),
      },
    };
  }

  if (route.kind === "inbox" && (route.text || route.url)) {
    return {
      kind: "capture",
      params: {
        ...(route.url ? { url: route.url } : {}),
        ...(route.text ? { text: route.text } : {}),
        ...(route.title ? { title: route.title } : {}),
      },
    };
  }

  return {
    kind: "web_path",
    path: sanitizeRelativeWebPath(route.webPath, "/daily"),
  };
}

/**
 * Classifies WebView navigation requests so only same-origin HTTP(S) pages load inside the shell.
 */
export function classifyWebViewNavigation(
  requestUrl: string,
  baseUrl: string,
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

  if ((protocol === "http:" || protocol === "https:") && req.origin === base.origin) {
    return "allow_in_webview";
  }

  // Allow http/https external links, mailto, and valid RFC 3986 custom deep-link schemes
  if (/^[a-z][a-z0-9+.-]*:$/.test(protocol) && protocol !== "about:") {
    return "open_external";
  }

  return "block";
}
