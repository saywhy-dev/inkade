import {
  INKADE_EMBED_PROTOCOL,
  normalizeBaseUrl,
  parseInkadeToHostMessage,
  tryParseOrigin,
} from "@inkade/core/pure";
import type { InkadeToHostMessage } from "@inkade/core/pure";
import type {
  EmbedHostCapability,
  EmbedHostTheme,
  EmbedProjectContext,
  HostGotoAnchorPayload,
  HostHelloPayload,
  HostToInkadeMessage,
  InkadePlaceChangedPayload,
  InkadeReadyPayload,
  InkadeRequestOpenThreadPayload,
  InkadeRequestSpawnThreadPayload,
  InkadeRouteChangedPayload,
  InkadeSaveStateChangedPayload,
  InkadeStatusChangedPayload,
} from "@inkade/core/embed-bridge";
import { createAbortError, createTimeoutError } from "./errors.ts";
import { composeSignalWithDeadline, type FetchLike } from "./http-transport.ts";
import {
  DEFAULT_SSE_CONNECT_TIMEOUT_MS,
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  subscribeInkadeEvents,
  type InkadeSseSubscription,
} from "./sse.ts";

const DEFAULT_EMBED_HTTP_RELAY_TIMEOUT_MS = 10_000;

export interface EmbedMessageEventLike {
  readonly data: unknown;
  readonly origin?: string | undefined;
  readonly source?: unknown;
}

export interface EmbedWindowTargetLike {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface EmbedIframeLike {
  readonly contentWindow: EmbedWindowTargetLike | null;
  readonly src?: string | undefined;
  addEventListener?(type: "load", listener: () => void): void;
  removeEventListener?(type: "load", listener: () => void): void;
}

export interface EmbedHostWindowLike {
  addEventListener(type: "message", listener: (event: EmbedMessageEventLike) => void): void;
  removeEventListener(type: "message", listener: (event: EmbedMessageEventLike) => void): void;
}

export interface InkadeEmbedHostOptions {
  readonly hostId: string;
  readonly hostName?: string | undefined;
  readonly capabilities?: readonly EmbedHostCapability[] | undefined;
  readonly theme?: EmbedHostTheme | undefined;
  readonly cssVars?: Readonly<Record<string, string>> | undefined;
  readonly projectContext?: EmbedProjectContext | undefined;
  readonly targetOrigin?: string | undefined;
  readonly hostWindow?: EmbedHostWindowLike | undefined;
  readonly onReady?: ((payload: InkadeReadyPayload) => void) | undefined;
  readonly onRouteChange?: ((payload: InkadeRouteChangedPayload) => void) | undefined;
  readonly onStatusChange?: ((payload: InkadeStatusChangedPayload) => void) | undefined;
  readonly onSaveStateChange?: ((payload: InkadeSaveStateChangedPayload) => void) | undefined;
  readonly onPlaceChange?: ((payload: InkadePlaceChangedPayload) => void) | undefined;
  readonly onSpawnThread?: (payload: InkadeRequestSpawnThreadPayload) => unknown;
  readonly onOpenThread?: (payload: InkadeRequestOpenThreadPayload) => unknown;
  readonly onCopy?: ((text: string) => Promise<boolean | void> | boolean | void) | undefined;
  readonly onOpenUrl?: ((url: string) => Promise<void> | void) | undefined;
  readonly serverBaseUrl?: string | undefined;
  readonly authToken?: string | undefined;
  readonly embedSessionId?: string | undefined;
  readonly fetch?: FetchLike | typeof fetch | undefined;
  readonly relayTimeoutMs?: number | undefined;
  readonly onRelayError?: ((error: unknown) => void) | undefined;
}

export interface InkadeEmbedHostController {
  readonly sendHello: (override?: Partial<Omit<HostHelloPayload, "hostId">>) => void;
  readonly navigate: (path: string) => void;
  readonly gotoAnchor: (payload: HostGotoAnchorPayload) => void;
  readonly setTheme: (theme: EmbedHostTheme) => void;
  readonly setContext: (context: EmbedProjectContext) => void;
  readonly destroy: () => void;
}

function parseHttpOrigin(raw: string): string | null {
  const parsed = tryParseOrigin(raw);
  return parsed?.hostname ? parsed.origin : null;
}

/**
 * Resolves the exact origin host messages may be posted to. A wildcard target is never
 * returned: the caller must supply an `http(s)` origin or an iframe with an `http(s)` src.
 */
function inferTargetOrigin(iframe: EmbedIframeLike | null, explicitOrigin?: string): string {
  const explicit = explicitOrigin?.trim();
  if (explicit) {
    const parsed = parseHttpOrigin(explicit);
    if (parsed) return parsed;
    throw new Error(
      `createInkadeEmbedHost: targetOrigin "${explicit}" is not an absolute http(s) origin`,
    );
  }
  const src = iframe?.src?.trim();
  if (src) {
    const parsed = parseHttpOrigin(src);
    if (parsed) return parsed;
  }
  throw new Error(
    "createInkadeEmbedHost: an explicit http(s) targetOrigin or an iframe with an http(s) src is required",
  );
}

function resolveHostWindow(explicit?: EmbedHostWindowLike): EmbedHostWindowLike | null {
  if (explicit) return explicit;
  const g = globalThis as unknown as {
    window?: EmbedHostWindowLike | undefined;
  };
  if (
    g.window &&
    typeof g.window.addEventListener === "function" &&
    typeof g.window.removeEventListener === "function"
  ) {
    return g.window;
  }
  return null;
}

function buildHostHelloPayload(
  options: InkadeEmbedHostOptions,
  override?: Partial<Omit<HostHelloPayload, "hostId">>,
): HostHelloPayload {
  const theme = override?.theme ?? options.theme;
  const hostName = override?.hostName ?? options.hostName;
  const cssVars = override?.cssVars ?? options.cssVars;
  const projectContext = override?.projectContext ?? options.projectContext;
  return {
    hostId: options.hostId,
    capabilities: [...(override?.capabilities ?? options.capabilities ?? [])],
    ...(hostName ? { hostName } : {}),
    ...(theme ? { theme } : {}),
    ...(cssVars ? { cssVars: { ...cssVars } } : {}),
    ...(projectContext ? { projectContext } : {}),
  };
}

function relayHostMessageViaHttp(
  fetchFn: FetchLike,
  serverBaseUrl: string,
  options: InkadeEmbedHostOptions,
  message: HostToInkadeMessage,
  destroySignal: AbortSignal,
): void {
  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (options.authToken) {
    headers.set("authorization", `Bearer ${options.authToken}`);
  }
  const timeoutMs = options.relayTimeoutMs ?? DEFAULT_EMBED_HTTP_RELAY_TIMEOUT_MS;
  const composed = composeSignalWithDeadline(destroySignal, timeoutMs, {
    message: `Embed HTTP relay timed out after ${timeoutMs}ms`,
    outcomeMayBeUnknown: true,
  });
  const requestPromise = fetchFn(`${serverBaseUrl}/api/v1/embed/command`, {
    method: "POST",
    headers,
    signal: composed.signal,
    body: JSON.stringify({
      ...(options.embedSessionId ? { embedSessionId: options.embedSessionId } : {}),
      message,
    }),
  });
  let settled = false;
  const onAbort = (): void => {
    if (settled) return;
    settled = true;
    composed.cleanup();
    let reason: Error;
    if (composed.didTimeout()) {
      reason =
        composed.getTimeoutError() ??
        createTimeoutError(`Embed HTTP relay timed out after ${timeoutMs}ms`, {
          outcomeMayBeUnknown: true,
        });
    } else if (composed.signal.reason instanceof Error) {
      reason = composed.signal.reason;
    } else {
      reason = createAbortError("Embed HTTP relay aborted");
    }
    options.onRelayError?.(reason);
  };
  if (composed.signal.aborted) {
    void requestPromise.then(undefined, () => undefined);
    onAbort();
    return;
  }
  composed.signal.addEventListener("abort", onAbort, { once: true });
  void requestPromise.then(
    () => {
      if (settled) return;
      settled = true;
      composed.signal.removeEventListener("abort", onAbort);
      composed.cleanup();
    },
    (err: unknown) => {
      if (settled) return;
      settled = true;
      composed.signal.removeEventListener("abort", onAbort);
      composed.cleanup();
      options.onRelayError?.(
        composed.didTimeout()
          ? (composed.getTimeoutError() ?? err)
          : err,
      );
    },
  );
}

async function resolveEmbedHostRequest(
  requestId: string,
  fn: (() => unknown) | undefined,
  unsupportedLabel: string,
  reply: (requestId: string, result: unknown, ok?: boolean, error?: string) => void,
): Promise<void> {
  if (!fn) {
    reply(requestId, undefined, false, unsupportedLabel);
    return;
  }
  try {
    const result = await fn();
    reply(requestId, result ?? { handled: true }, true);
  } catch (err) {
    reply(requestId, undefined, false, err instanceof Error ? err.message : String(err));
  }
}

function dispatchInkadeMessage(
  msg: InkadeToHostMessage,
  options: InkadeEmbedHostOptions,
  sendHello: () => void,
  reply: (requestId: string, result: unknown, ok?: boolean, error?: string) => void,
): void {
  switch (msg.type) {
    case "inkade.ready":
      sendHello();
      options.onReady?.(msg.payload);
      return;
    case "inkade.route_changed":
      options.onRouteChange?.(msg.payload);
      return;
    case "inkade.status_changed":
      options.onStatusChange?.(msg.payload);
      return;
    case "inkade.save_state_changed":
      options.onSaveStateChange?.(msg.payload);
      return;
    case "inkade.place_changed":
      options.onPlaceChange?.(msg.payload);
      return;
    case "inkade.request.spawn_thread":
      void resolveEmbedHostRequest(
        msg.requestId,
        options.onSpawnThread ? () => options.onSpawnThread?.(msg.payload) : undefined,
        "spawn_thread capability not configured on host",
        reply,
      );
      return;
    case "inkade.request.open_thread":
      void resolveEmbedHostRequest(
        msg.requestId,
        options.onOpenThread ? () => options.onOpenThread?.(msg.payload) : undefined,
        "open_thread capability not configured on host",
        reply,
      );
      return;
    case "inkade.request.copy":
      void resolveEmbedHostRequest(
        msg.requestId,
        options.onCopy ? () => options.onCopy?.(msg.payload.text) : undefined,
        "copy_clipboard capability not configured on host",
        reply,
      );
      return;
    case "inkade.request.open_url":
      void resolveEmbedHostRequest(
        msg.requestId,
        options.onOpenUrl ? () => options.onOpenUrl?.(msg.payload.url) : undefined,
        "open_external_url capability not configured on host",
        reply,
      );
      return;
  }
}

function createEmbedSseRelaySubscription(
  serverBaseUrl: string | undefined,
  options: InkadeEmbedHostOptions,
  fetchFn: FetchLike,
  destroySignal: AbortSignal,
  isDestroyed: () => boolean,
  onMessage: (msg: InkadeToHostMessage) => void,
): InkadeSseSubscription | null {
  if (!serverBaseUrl || !options.authToken) return null;
  const hasSessionScope = options.embedSessionId !== undefined;
  let reportedUnscopedDrop = false;
  return subscribeInkadeEvents(
    {
      baseUrl: serverBaseUrl,
      token: options.authToken,
      fetch: fetchFn,
      connectTimeoutMs: DEFAULT_SSE_CONNECT_TIMEOUT_MS,
      idleTimeoutMs: DEFAULT_SSE_IDLE_TIMEOUT_MS,
      signal: destroySignal,
    },
    {
      onError: (err) => {
        if (!isDestroyed()) options.onRelayError?.(err);
      },
      onEvent: (event) => {
        if (isDestroyed() || event.type !== "embed.shell_event") return;
        if (event.payload.direction !== "inkade_to_host") return;
        const eventSessionId = event.payload.embedSessionId;
        // Fail closed on session scoping: two embed panels (or a WebView + tab) share one token, so a
        // relay host must never execute another session's `spawn_thread` / `open_url` / copy request.
        if (hasSessionScope) {
          if (eventSessionId !== options.embedSessionId) return;
        } else if (eventSessionId) {
          if (!reportedUnscopedDrop) {
            reportedUnscopedDrop = true;
            options.onRelayError?.(
              new Error(
                `embed shell event for session "${eventSessionId}" ignored: host has no embedSessionId`,
              ),
            );
          }
          return;
        }
        onMessage(event.payload.message);
      },
    },
  );
}

export function createInkadeEmbedHost(
  iframe: EmbedIframeLike | null,
  options: InkadeEmbedHostOptions,
): InkadeEmbedHostController {
  const targetOrigin = iframe ? inferTargetOrigin(iframe, options.targetOrigin) : null;
  const hostWindow = iframe ? resolveHostWindow(options.hostWindow) : null;
  const serverBaseUrl = options.serverBaseUrl ? normalizeBaseUrl(options.serverBaseUrl) : undefined;
  const fetchFn: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const destroyController = new AbortController();
  let destroyed = false;

  const post = (message: HostToInkadeMessage): void => {
    if (destroyed) return;
    const win = iframe?.contentWindow;
    if (win && typeof win.postMessage === "function" && targetOrigin) {
      win.postMessage(message, targetOrigin);
      return;
    }
    if (serverBaseUrl && (options.authToken || options.embedSessionId)) {
      relayHostMessageViaHttp(fetchFn, serverBaseUrl, options, message, destroyController.signal);
    }
  };

  const sendHello = (override?: Partial<Omit<HostHelloPayload, "hostId">>): void => {
    post({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.hello",
      payload: buildHostHelloPayload(options, override),
    });
  };

  const reply = (requestId: string, result: unknown, ok = true, error?: string): void => {
    post({
      protocol: INKADE_EMBED_PROTOCOL,
      type: "host.response",
      requestId,
      payload: {
        ok,
        ...(result !== undefined ? { result } : {}),
        ...(error ? { error } : {}),
      },
    });
  };

  const handleInkadeMessage = (msg: InkadeToHostMessage): void =>
    dispatchInkadeMessage(msg, options, () => sendHello(), reply);

  const onMessage = (event: EmbedMessageEventLike): void => {
    if (destroyed || !targetOrigin) return;
    if (iframe?.contentWindow && event.source && event.source !== iframe.contentWindow) return;
    if (event.origin && event.origin !== targetOrigin) return;
    const msg = parseInkadeToHostMessage(event.data);
    if (msg) handleInkadeMessage(msg);
  };

  const onIframeLoad = (): void => {
    sendHello();
  };

  hostWindow?.addEventListener("message", onMessage);
  iframe?.addEventListener?.("load", onIframeLoad);
  const sseSub = createEmbedSseRelaySubscription(
    serverBaseUrl,
    options,
    fetchFn,
    destroyController.signal,
    () => destroyed,
    handleInkadeMessage,
  );
  sendHello();

  return {
    sendHello,
    navigate: (path) => post({ protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path } }),
    gotoAnchor: (payload) =>
      post({ protocol: INKADE_EMBED_PROTOCOL, type: "host.goto_anchor", payload }),
    setTheme: (theme) =>
      post({ protocol: INKADE_EMBED_PROTOCOL, type: "host.theme_changed", payload: { theme } }),
    setContext: (context) =>
      post({ protocol: INKADE_EMBED_PROTOCOL, type: "host.context_changed", payload: context }),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      destroyController.abort(createAbortError("Embed host destroyed"));
      hostWindow?.removeEventListener("message", onMessage);
      iframe?.removeEventListener?.("load", onIframeLoad);
      sseSub?.unsubscribe();
    },
  };
}
