import { ignoreExpectedError } from "@inkade/core/pure";
import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { isSafeProxyFetchTarget } from "../../core/proxy-fetch-guard.ts";
import { readResponseBytesCapped } from "../../core/response-body-cap.ts";

const PROXY_FETCH_TIMEOUT_MS = 10_000;
const PROXY_FETCH_MAX_BYTES = 2 * 1024 * 1024;
const PROXY_FETCH_METHODS = new Set(["GET", "HEAD"]);

/** Streams the body with a hard byte cap and abort signal. Returns null when oversized or aborted. */
async function readResponseBodyCapped(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const bytes = await readResponseBytesCapped(res.body, maxBytes, signal);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

export function handleProxyFetchMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.proxyFetch }>,
  sendResponse: SendRuntimeResponse,
  callerSignal?: AbortSignal,
): boolean {
  if (!msg.url) return false;
  let responded = false;
  const respondOnce: SendRuntimeResponse = (response) => {
    if (responded) return;
    responded = true;
    sendResponse(response);
  };
  const targetUrl = msg.url;
  const targetMethod = (msg.method ?? "GET").toUpperCase();
  const sendBlocked = (statusText: string, status = 403): void => {
    respondOnce({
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
  let timedOut = false;
  const onCallerAbort = (): void => {
    if (!controller.signal.aborted) {
      const reason: unknown = callerSignal?.reason;
      controller.abort(
        reason instanceof Error ? reason : new DOMException("Proxy fetch aborted", "AbortError"),
      );
    }
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      respondOnce({
        ok: false,
        status: 0,
        statusText: "FETCH_ABORTED",
        contentType: "",
        bodyText: "",
      });
      return true;
    }
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    const err = new Error(`Proxy fetch timed out after ${PROXY_FETCH_TIMEOUT_MS}ms`);
    err.name = "TimeoutError";
    controller.abort(err);
  }, PROXY_FETCH_TIMEOUT_MS);
  void (async () => {
    try {
      const res = await fetch(targetUrl, {
        method: targetMethod,
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel().catch((err: unknown) => {
          ignoreExpectedError(err, "stream_closed");
        });
        sendBlocked("REDIRECT_BLOCKED");
        return;
      }
      const bodyText = await readResponseBodyCapped(res, PROXY_FETCH_MAX_BYTES, controller.signal);
      if (bodyText === null) {
        if (controller.signal.aborted) {
          respondOnce({
            ok: false,
            status: 0,
            statusText: timedOut ? "FETCH_TIMEOUT" : "FETCH_ABORTED",
            contentType: "",
            bodyText: "",
          });
          return;
        }
        sendBlocked("RESPONSE_TOO_LARGE", 413);
        return;
      }
      respondOnce({
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        contentType: res.headers.get("content-type") ?? "",
        bodyText,
      });
    } catch {
      let statusText = "FETCH_ERROR";
      if (timedOut) {
        statusText = "FETCH_TIMEOUT";
      } else if (controller.signal.aborted) {
        statusText = "FETCH_ABORTED";
      }
      respondOnce({
        ok: false,
        status: 0,
        statusText,
        contentType: "",
        bodyText: "",
      });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  })();
  return true;
}
