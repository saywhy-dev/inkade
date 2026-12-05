import { isSafeExternalUrl } from "@inkade/core";
import { t } from "@inkade/i18n";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import {
  loadClipperSettings,
  normalizeServerUrl,
  resolveWebAppDocUrl,
  saveClipperSettings,
} from "../../shared/storage/settings.ts";
import {
  clearPendingPairingSession,
  loadPendingPairingSession,
} from "../../shared/storage/pairing.ts";
import {
  getWebExt,
  isRestrictedTabUrl,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import type { BackgroundRuntimeMessage, SendRuntimeResponse } from "../types.ts";
import {
  broadcastClipperStateChanged,
  ensureScriptInjected,
  loadSettingsWithI18n,
  tryFlushOfflineQueue,
  updateTabClipBadge,
} from "../utils.ts";

const PROXY_FETCH_TIMEOUT_MS = 10_000;
const PROXY_FETCH_MAX_BYTES = 2 * 1024 * 1024;
const PROXY_FETCH_METHODS = new Set(["GET", "HEAD"]);

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4) return false;
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast + reserved
  );
}

function isBlockedIpv6(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare) return true;
  if (bare === "::" || bare === "::1") return true;
  // Every IPv4-mapped/embedded form, plus zone-scoped link-local addresses.
  if (bare.startsWith("::ffff:") || bare.includes("%")) return true;
  const firstHextet = Number.parseInt(bare.split(":")[0] || "0", 16);
  if (!Number.isFinite(firstHextet)) return false;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((firstHextet & 0xff00) === 0xff00) return true; // multicast ff00::/8
  return false;
}

/**
 * Fail-closed allowlist for the `INKADE_PROXY_FETCH` background bridge: only absolute http(s)
 * URLs whose host is not loopback/private/link-local/CGNAT/ULA/metadata or a `.local`/`.internal` name.
 */
export function isSafeProxyFetchTarget(raw: string): boolean {
  if (!isSafeExternalUrl(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) {
    return false;
  }
  if (host.startsWith("[")) return !isBlockedIpv6(host);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return !isBlockedIpv4(host);
  // shortcut: DNS names are not resolved, so a rebinding hostname can still reach a private IP;
  // upgrade when the background fetch gets a resolver-backed address check.
  return true;
}

/** Streams the body, aborting the download once it passes `maxBytes`. Returns null when oversized. */
async function readResponseBodyCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function dispatchUiTriggerToTab(
  tabId: number | undefined,
  messageType: string,
): Promise<void> {
  if (!tabId) return;
  const ext = getWebExt();
  if (!ext?.tabs) return;
  await ensureScriptInjected(tabId, "content-extractor.js");
  await ensureScriptInjected(tabId, "content-page-ui.js");
  try {
    await ext.tabs.sendMessage(tabId, { type: messageType });
  } catch {
    // ignore
  }
}

export async function handlePageReady(tabId: number | undefined, pageUrl: string): Promise<void> {
  if (!tabId || isRestrictedTabUrl(pageUrl)) return;
  void tryFlushOfflineQueue();
  const settings = await loadClipperSettings();
  if (!settings.serverUrl || !settings.token) return;

  const ext = getWebExt();
  try {
    const client = createClipperSdkClient(settings);
    const lookup = await lookupClipState(client, pageUrl);
    await updateTabClipBadge(tabId, lookup);

    if (settings.autoRestoreHighlights) {
      if (lookup.highlights.length > 0) {
        await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
          type: "INKADE_RENDER_HIGHLIGHTS",
          documentId: lookup.document?.id,
          highlights: lookup.highlights,
        });
      } else {
        await ext?.tabs
          ?.sendMessage(tabId, {
            type: "INKADE_RENDER_HIGHLIGHTS",
            documentId: lookup.document?.id,
            highlights: [],
          })
          .catch(() => {});
        if (settings.showFloatingToolbar) {
          await ensureScriptInjected(tabId, "content-page-ui.js");
        }
      }
    } else if (settings.showFloatingToolbar) {
      await ensureScriptInjected(tabId, "content-page-ui.js");
    }
  } catch {
    // Silent ignore when server is offline
  }
}

export function handlePageAndPairingMessage(
  msg: BackgroundRuntimeMessage,
  senderTabId: number | undefined,
  senderTabUrl: string | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  const ext = getWebExt();

  if (msg.type === "INKADE_PAGE_READY" && msg.url) {
    const url = msg.url;
    void handlePageReady(senderTabId, url)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === "INKADE_SELECTION_CHANGED") {
    try {
      void Promise.resolve(
        ext?.runtime?.sendMessage?.({
          type: "INKADE_SELECTION_CHANGED",
          tabId: senderTabId,
          selection: msg.selection ?? null,
          selectionMarkdown: msg.selectionMarkdown ?? "",
        }),
      ).catch(() => {});
    } catch {
      // ignore
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "INKADE_PROXY_FETCH" && msg.url) {
    const targetUrl = msg.url;
    const targetMethod = (msg.method ?? "GET").toUpperCase();
    const sendBlocked = (statusText: string, status = 403): void => {
      sendResponse({
        ok: false,
        status,
        statusText,
        contentType: "",
        bodyText: "",
        blocked: true,
      });
    };

    if (!PROXY_FETCH_METHODS.has(targetMethod)) {
      sendBlocked("METHOD_NOT_ALLOWED");
      return true;
    }
    if (!isSafeProxyFetchTarget(targetUrl)) {
      sendBlocked("BLOCKED_URL");
      return true;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROXY_FETCH_TIMEOUT_MS);
    void (async () => {
      try {
        const res = await fetch(targetUrl, {
          method: targetMethod,
          redirect: "manual",
          signal: controller.signal,
        });
        if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
          sendBlocked("REDIRECT_BLOCKED");
          return;
        }
        const bodyText = await readResponseBodyCapped(res, PROXY_FETCH_MAX_BYTES);
        if (bodyText === null) {
          sendBlocked("RESPONSE_TOO_LARGE", 413);
          return;
        }
        sendResponse({
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          contentType: res.headers.get("content-type") ?? "",
          bodyText,
        });
      } catch {
        sendResponse({
          ok: false,
          status: 0,
          statusText: controller.signal.aborted ? "FETCH_TIMEOUT" : "FETCH_ERROR",
          contentType: "",
          bodyText: "",
        });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
  }

  if (msg.type === "INKADE_UI_OPEN_DOC" && msg.documentId) {
    const docId = msg.documentId;
    void loadClipperSettings().then((settings) => {
      const url = resolveWebAppDocUrl(settings, docId);
      void ext?.tabs?.create?.({ url });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === "INKADE_COMPLETE_PAIRING") {
    void (async () => {
      try {
        const session = await loadPendingPairingSession();
        const settings = await loadSettingsWithI18n();

        if (!session || !msg.nonce || session.nonce !== msg.nonce) {
          sendResponse({ ok: false, error: t("clipper.pairingSessionInvalid") });
          return;
        }

        if (session.expectedOrigin) {
          // A pending session pinned an origin: a missing sender URL must fail closed.
          if (!senderTabUrl) {
            sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
            return;
          }
          try {
            const senderOrigin = new URL(senderTabUrl).origin;
            if (senderOrigin !== session.expectedOrigin) {
              sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
              return;
            }
          } catch {
            sendResponse({ ok: false, error: t("clipper.pairingOriginMismatch") });
            return;
          }
        }

        const cleanServer = normalizeServerUrl(msg.serverUrl ?? "");
        const cleanWeb = normalizeServerUrl(msg.webAppUrl ?? "");
        const cleanToken = (msg.token ?? "").trim();
        if (!cleanServer || !cleanToken) {
          sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
          return;
        }

        const client = createClipperSdkClient({ serverUrl: cleanServer, token: cleanToken });
        const conn = await resolveClipperConnection(client);
        await saveClipperSettings({
          serverUrl: cleanServer,
          webAppUrl: cleanWeb,
          token: cleanToken,
          defaultSpaceId: settings.defaultSpaceId || conn.defaultSpaceId,
        });
        await clearPendingPairingSession();
        broadcastClipperStateChanged({ reason: "pairing-completed" });
        sendResponse({
          ok: true,
          tokenName: conn.tokenName,
          spacesCount: conn.visibleSpaces.length,
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  return false;
}
