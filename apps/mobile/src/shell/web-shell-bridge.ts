import {
  isValidDailyDate,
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
  readonly enableNativeRpcBridge?: boolean | undefined;
  readonly offlineShellOrigin?: string | null | undefined;
  readonly serverOrigin?: string | null | undefined;
  readonly cachedWhoami?: unknown;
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
  | { readonly kind: "native_route"; readonly path: string };

export type WebViewNavigationPolicy = "allow_in_webview" | "open_external" | "block";

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function buildNativeRpcBridgeSnippet(): string {
  return `
    if (!window.__INKADE_MOBILE_BRIDGE__) {
      var rpcSeq = 0;
      var pendingRpc = new Map();
      window.addEventListener("inkade:mobile-bridge-response", function (evt) {
        var detail = evt && evt.detail;
        if (!detail || typeof detail.requestId !== "string") return;
        var entry = pendingRpc.get(detail.requestId);
        if (!entry) return;
        pendingRpc.delete(detail.requestId);
        entry.resolve(detail);
      });
      var rpcCall = function (payload) {
        return new Promise(function (resolve, reject) {
          if (!window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== "function") {
            reject(new Error("ReactNativeWebView bridge unavailable"));
            return;
          }
          rpcSeq += 1;
          var requestId = "mob_rpc_" + rpcSeq + "_" + Date.now();
          var timer = setTimeout(function () {
            pendingRpc.delete(requestId);
            reject(new Error("Mobile bridge request timed out"));
          }, 30000);
          pendingRpc.set(requestId, {
            resolve: function (res) { clearTimeout(timer); resolve(res); },
            reject: function (err) { clearTimeout(timer); reject(err); }
          });
          window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({}, payload, { requestId: requestId })));
        });
      };
      var base64ToBytes = function (b64) {
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i += 1) { bytes[i] = bin.charCodeAt(i); }
        return bytes;
      };
      var bufferToBase64 = function (buf) {
        var bytes = new Uint8Array(buf);
        var chunks = [];
        for (var i = 0; i < bytes.length; i += 32768) {
          chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)));
        }
        return btoa(chunks.join(""));
      };
      var origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
      window.__INKADE_MOBILE_BRIDGE__ = {
        version: 1,
        request: rpcCall,
        searchFts: function (query, opts) {
          return rpcCall(Object.assign({ kind: "sqlite_fts_search", query: query }, opts || {}));
        },
        getReplicaEntity: function (entityType, entityId) {
          return rpcCall({ kind: "sqlite_replica_get", entityType: entityType, entityId: entityId });
        },
        listReplicaEntities: function (entityType, opts) {
          return rpcCall(Object.assign({ kind: "sqlite_replica_list", entityType: entityType }, opts || {}));
        },
        enqueueOutbox: function (op, clientId) {
          return rpcCall({ kind: "sqlite_outbox_enqueue", op: op, clientId: clientId });
        },
        getOutboxStats: function () {
          return rpcCall({ kind: "sqlite_outbox_stats" });
        }
      };
      var serializeFormData = function (fd) {
        var boundary = "----InkadeMobileBoundary" + Date.now().toString(36) + Math.random().toString(36).slice(2);
        var enc = new TextEncoder();
        var parts = [];
        var chain = Promise.resolve();
        fd.forEach(function (val, key) {
          chain = chain.then(function () {
            var safeName = String(key).replace(/"/g, "%22");
            if (typeof Blob !== "undefined" && val instanceof Blob) {
              var fname = (typeof val.name === "string" && val.name) ? val.name.replace(/"/g, "%22") : "blob";
              var mime = val.type || "application/octet-stream";
              parts.push(enc.encode("--" + boundary + "\\r\\nContent-Disposition: form-data; name=\\"" + safeName + "\\"; filename=\\"" + fname + "\\"\\r\\nContent-Type: " + mime + "\\r\\n\\r\\n"));
              return val.arrayBuffer().then(function (ab) {
                parts.push(new Uint8Array(ab));
                parts.push(enc.encode("\\r\\n"));
              });
            }
            parts.push(enc.encode("--" + boundary + "\\r\\nContent-Disposition: form-data; name=\\"" + safeName + "\\"\\r\\n\\r\\n" + String(val) + "\\r\\n"));
          });
        });
        return chain.then(function () {
          parts.push(enc.encode("--" + boundary + "--\\r\\n"));
          var total = 0;
          for (var i = 0; i < parts.length; i += 1) { total += parts[i].byteLength; }
          var merged = new Uint8Array(total);
          var offset = 0;
          for (var j = 0; j < parts.length; j += 1) { merged.set(parts[j], offset); offset += parts[j].byteLength; }
          return { boundary: boundary, bodyBase64: bufferToBase64(merged.buffer) };
        });
      };
      if (origFetch) {
        window.fetch = function (reqInput, reqInit) {
          try {
            var isRequestObj = typeof Request !== "undefined" && reqInput instanceof Request;
            var rawUrl = typeof reqInput === "string" ? reqInput : (reqInput && reqInput.url) || "";
            var parsed = new URL(rawUrl, window.location.href);
            var reqMethod = ((reqInit && reqInit.method) || (isRequestObj && reqInput.method) || "GET").toUpperCase();
            var isAttachDownload = (reqMethod === "GET" || reqMethod === "HEAD") && /^\\/api\\/v1\\/attachments\\/[A-Za-z0-9_-]+\\/download$/.test(parsed.pathname);
            var isApiPath = parsed.pathname.indexOf("/api/v1/") === 0 || parsed.pathname === "/api/auth/sign-out";
            var sameShell = rawUrl.startsWith("/") || (parsed.protocol === window.location.protocol && parsed.host === window.location.host);
            if (sameShell && isApiPath && !isAttachDownload) {
              var headers = {};
              if (isRequestObj && reqInput.headers) {
                reqInput.headers.forEach(function (v, k) { headers[k] = v; });
              }
              if (reqInit && reqInit.headers) {
                new Headers(reqInit.headers).forEach(function (v, k) { headers[k] = v; });
              }
              var rawBody = (reqInit && reqInit.body !== undefined) ? reqInit.body : undefined;
              var bodyPromise;
              if (rawBody === undefined && isRequestObj && reqMethod !== "GET" && reqMethod !== "HEAD") {
                bodyPromise = reqInput.clone().arrayBuffer().then(function (ab) {
                  return ab.byteLength > 0 ? { bodyBase64: bufferToBase64(ab) } : {};
                });
              } else if (rawBody === undefined || rawBody === null) {
                bodyPromise = Promise.resolve({});
              } else if (typeof FormData !== "undefined" && rawBody instanceof FormData) {
                bodyPromise = serializeFormData(rawBody).then(function (mp) {
                  headers["content-type"] = "multipart/form-data; boundary=" + mp.boundary;
                  return { bodyBase64: mp.bodyBase64 };
                });
              } else if (typeof rawBody === "string") {
                bodyPromise = Promise.resolve({ bodyText: rawBody });
              } else if (rawBody instanceof ArrayBuffer) {
                bodyPromise = Promise.resolve({ bodyBase64: bufferToBase64(rawBody) });
              } else if (ArrayBuffer.isView(rawBody)) {
                var sliced = rawBody.buffer.slice(rawBody.byteOffset, rawBody.byteOffset + rawBody.byteLength);
                bodyPromise = Promise.resolve({ bodyBase64: bufferToBase64(sliced) });
              } else if (typeof Blob !== "undefined" && rawBody instanceof Blob) {
                bodyPromise = rawBody.arrayBuffer().then(function (ab) { return { bodyBase64: bufferToBase64(ab) }; });
              } else if (typeof URLSearchParams !== "undefined" && rawBody instanceof URLSearchParams) {
                if (!headers["content-type"] && !headers["Content-Type"]) {
                  headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
                }
                bodyPromise = Promise.resolve({ bodyText: rawBody.toString() });
              } else {
                bodyPromise = Promise.resolve({ bodyText: String(rawBody) });
              }
              return bodyPromise.then(function (bp) {
                return rpcCall(Object.assign({ kind: "http_request", path: parsed.pathname + parsed.search, method: reqMethod, headers: headers }, bp));
              }).then(function (resp) {
                if (resp.status === 0) {
                  return Promise.reject(new TypeError(resp.errorMessage || "Network request failed"));
                }
                var status = resp.status || 500;
                var body = (status === 204 || status === 304) ? null : (typeof resp.bodyBase64 === "string" ? base64ToBytes(resp.bodyBase64) : (resp.bodyText !== undefined ? resp.bodyText : null));
                return new Response(body, { status: status, headers: resp.headers || {} });
              });
            }
          } catch (bridgeErr) {}
          return origFetch(reqInput, reqInit);
        };
      }
    }`;
}

/**
 * Generates an inline bootstrap script run inside the embedded `@inkade/web` WebView before
 * page scripts execute, injecting native bridge capabilities / locale and marking `data-mobile-shell="native"`.
 * When `enableNativeRpcBridge` is enabled for the bundled offline shell, bearer tokens are NOT
 * exposed into JS/localStorage; API requests travel over the native Keychain-backed HTTP bridge.
 */
export function buildWebShellBootstrapScript(input: WebShellBootstrapInput): string {
  const exposeTokenInJs = !input.enableNativeRpcBridge;
  const cleanToken =
    exposeTokenInJs &&
    input.authMode === "token" &&
    typeof input.token === "string" &&
    input.token.trim().length > 0
      ? input.token.trim()
      : null;

  const bootPayload = {
    version: 1,
    platform: input.platform,
    authMode: input.authMode,
    ...(cleanToken ? { token: cleanToken } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.enableNativeRpcBridge ? { nativeBridge: true } : {}),
    ...(input.offlineShellOrigin ? { offlineShellOrigin: input.offlineShellOrigin } : {}),
    ...(input.serverOrigin ? { serverOrigin: input.serverOrigin } : {}),
    ...(input.cachedWhoami ? { cachedWhoami: input.cachedWhoami } : {}),
  };

  const authKey = safeInlineJson(WEB_SHELL_STORAGE_KEYS.authToken);
  const localeKey = safeInlineJson(WEB_SHELL_STORAGE_KEYS.locale);
  const rpcSnippet = input.enableNativeRpcBridge ? buildNativeRpcBridgeSnippet() : "";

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
    }${rpcSnippet}
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.mobileShell = "native";
      document.documentElement.dataset.mobilePlatform = ${safeInlineJson(input.platform)};
    }
  } catch (e) {}
})(); true;`;
}

/**
 * Builds the canonical native Expo Router path for a Document Detail screen.
 */
export function buildMobileDocumentRoutePath(documentId: string): string {
  return `/doc/${encodeURIComponent(documentId)}`;
}

export function resolveShellRouteUrl(baseUrl: string, path?: string | null): string {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const safePath = sanitizeRelativeWebPath(path, "/daily");
  return `${normalizedBase}${safePath}`;
}

/**
 * Resolves whether the embedded WebView loads the local bundled offline shell origin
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

function mapSanitizedWebPathToNativeAction(safePath: string): DeepLinkShellAction {
  if (/^\/web(?:$|[/?])/i.test(safePath)) {
    return { kind: "native_route", path: "/(tabs)/daily" };
  }
  const nested = mapDeepLinkToShellAction(safePath);
  return nested ?? { kind: "native_route", path: "/(tabs)/daily" };
}

/**
 * Maps `inkade://` deep links & Android Share routes into native Expo Router destinations using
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

  if (host === "search") {
    const q = parsed.searchParams.get("q")?.trim();
    return {
      kind: "native_route",
      path: q ? `/search?q=${encodeURIComponent(q)}` : "/search",
    };
  }

  if (host === "web") {
    const safePath = sanitizeRelativeWebPath(parsed.searchParams.get("path"), "/daily");
    return mapSanitizedWebPathToNativeAction(safePath);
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

  switch (route.kind) {
    case "capture":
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
    case "inbox":
      if (route.text || route.url) {
        return {
          kind: "capture",
          params: {
            ...(route.url ? { url: route.url } : {}),
            ...(route.text ? { text: route.text } : {}),
            ...(route.title ? { title: route.title } : {}),
          },
        };
      }
      return { kind: "native_route", path: "/(tabs)/inbox" };
    case "document": {
      if (route.documentId.toLowerCase() === "new") {
        return { kind: "capture", params: {} };
      }
      const docBase = buildMobileDocumentRoutePath(route.documentId);
      const qs = new URLSearchParams();
      const nodeId = route.nodeId ?? (parsed.searchParams.get("nodeId")?.trim() || undefined);
      if (nodeId) qs.set("nodeId", nodeId);
      if (parsed.searchParams.get("mode") === "edit") qs.set("mode", "edit");
      const query = qs.toString();
      return {
        kind: "native_route",
        path: query ? `${docBase}?${query}` : docBase,
      };
    }
    case "pdf": {
      const pdfBase = buildMobileDocumentRoutePath(route.documentId);
      return {
        kind: "native_route",
        path: route.page !== undefined ? `${pdfBase}?page=${route.page}` : pdfBase,
      };
    }
    case "daily": {
      const qs = new URLSearchParams();
      const rawQueryDate = parsed.searchParams.get("date")?.trim();
      const date =
        route.date ?? (rawQueryDate && isValidDailyDate(rawQueryDate) ? rawQueryDate : undefined);
      const nodeId = route.nodeId ?? (parsed.searchParams.get("nodeId")?.trim() || undefined);
      if (date) qs.set("date", date);
      if (nodeId) qs.set("nodeId", nodeId);
      const query = qs.toString();
      return {
        kind: "native_route",
        path: query ? `/(tabs)/daily?${query}` : "/(tabs)/daily",
      };
    }
    case "library": {
      const qs = new URLSearchParams();
      const view = parsed.searchParams.get("view")?.trim();
      const spaceId = parsed.searchParams.get("spaceId")?.trim();
      if (view) qs.set("view", view);
      if (spaceId) qs.set("spaceId", spaceId);
      const query = qs.toString();
      return {
        kind: "native_route",
        path: query ? `/(tabs)/library?${query}` : "/(tabs)/library",
      };
    }
    case "trash":
      return { kind: "native_route", path: "/(tabs)/library?view=trash" };
    case "tasks":
      return { kind: "native_route", path: "/tasks" };
    case "threads": {
      const qs = new URLSearchParams();
      const ade = parsed.searchParams.get("ade")?.trim();
      const threadId = parsed.searchParams.get("threadId")?.trim();
      if (ade) qs.set("ade", ade);
      if (threadId) qs.set("threadId", threadId);
      const query = qs.toString();
      return {
        kind: "native_route",
        path: query ? `/(tabs)/threads?${query}` : "/(tabs)/threads",
      };
    }
    case "thread": {
      const qs = new URLSearchParams({
        ade: route.adeKind,
        threadId: route.externalThreadId,
      });
      return { kind: "native_route", path: `/(tabs)/threads?${qs.toString()}` };
    }
    case "settings": {
      const section = route.section ?? (parsed.searchParams.get("section")?.trim() || undefined);
      return {
        kind: "native_route",
        path: section
          ? `/settings?section=${encodeURIComponent(section)}`
          : "/settings",
      };
    }
    case "ask": {
      const q = parsed.searchParams.get("q")?.trim();
      return {
        kind: "native_route",
        path: q ? `/search?q=${encodeURIComponent(q)}` : "/search",
      };
    }
    case "graph":
      return { kind: "native_route", path: "/(tabs)/library" };
    case "connect":
      return { kind: "connect" };
  }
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
 * offline shell origin (`inkade-app://localhost` / `https://appassets.androidplatform.net`) load
 * inside the shell.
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

  // Allow http/https external links, mailto, and valid RFC 3986 custom deep-link schemes
  if (/^[a-z][a-z0-9+.-]*:$/.test(protocol) && protocol !== "about:") {
    return "open_external";
  }

  return "block";
}
