import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { isSafeProxyFetchTarget } from "../proxy-fetch-guard.ts";

const PROXY_FETCH_TIMEOUT_MS = 10_000;
const PROXY_FETCH_MAX_BYTES = 2 * 1024 * 1024;
const PROXY_FETCH_METHODS = new Set(["GET", "HEAD"]);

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
        await reader.cancel().catch(() => { /* best-effort stream abort after byte cap exceeded */ });
        return null;
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => { /* best-effort stream abort on read failure */ });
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

export function handleProxyFetchMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.proxyFetch }>,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.url) return false;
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
