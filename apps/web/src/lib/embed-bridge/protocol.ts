import type { Dispatch, SetStateAction } from "react";
import {
  CORE_ENTITY_TYPES,
  INKADE_EMBED_PROTOCOL,
  isPlainRecord,
  type AdeThreadBinding,
  type EmbedHostCapability,
  type EmbedProjectContext,
  type EntityRef,
  type HostGotoAnchorPayload,
  type HostToInkadeMessage,
  type InkadeEventPayloadMap,
  type InkadePlaceChangedPayload,
  type InkadeRouteChangedPayload,
  type InkadeSaveStateChangedPayload,
  type InkadeStatusChangedPayload,
  type InkadeToHostMessage,
  type SelectionAnchor,
} from "@inkade/core";
import { usePreferencesStore } from "../../features/shell/preferences-store.ts";
import { getEmbedSessionId, getInkadeClient } from "../api.ts";
import { getAppBasePath } from "@inkade/editor/base-path";

export interface EmbedBridgeHostInfo {
  readonly hostId: string;
  readonly hostName?: string | undefined;
  readonly capabilities: readonly EmbedHostCapability[];
  readonly projectContext?: EmbedProjectContext | undefined;
}

export interface EmbedSpawnThreadRequest {
  readonly documentId?: string | undefined;
  readonly documentTitle?: string | undefined;
  readonly target?: EntityRef | undefined;
  readonly entityTitle?: string | undefined;
  readonly nodeId?: string | null | undefined;
  readonly selectionAnchor?: SelectionAnchor | null | undefined;
  readonly prompt: string;
  readonly title: string;
  readonly projectRuleId?: string | undefined;
}

export interface EmbedBridgeApi {
  readonly connected: boolean;
  readonly hostInfo: EmbedBridgeHostInfo | null;
  readonly canSpawnThread: boolean;
  readonly canOpenThread: boolean;
  readonly canCopyClipboard: boolean;
  readonly canOpenExternalUrl: boolean;
  readonly emitRouteChanged: (payload: InkadeRouteChangedPayload) => void;
  readonly emitStatusChanged: (payload: InkadeStatusChangedPayload) => void;
  readonly emitSaveStateChanged: (payload: InkadeSaveStateChangedPayload) => void;
  readonly emitPlaceChanged: (payload: InkadePlaceChangedPayload) => void;
  readonly handleServerShellEvent: (payload: InkadeEventPayloadMap["embed.shell_event"]) => void;
  readonly requestSpawnThread: (payload: EmbedSpawnThreadRequest) => Promise<unknown>;
  readonly requestOpenThread: (binding: AdeThreadBinding) => Promise<unknown>;
  readonly requestCopy: (text: string) => Promise<boolean>;
  readonly requestOpenUrl: (url: string) => Promise<void>;
}

export interface PendingEmbedRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Exact `http(s)` origin of the embedding document, or `null` when it cannot be
 * determined. A wildcard target is never returned: without an origin we wait for the
 * host's `host.hello` and lock to its `event.origin` instead.
 */
export function resolveParentOriginFromReferrer(
  referrer: string | undefined | null,
): string | null {
  if (!referrer) return null;
  try {
    const parsed = new URL(referrer);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname ? parsed.origin : null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function getReferrerOrigin(): string | null {
  if (typeof document === "undefined") return null;
  return resolveParentOriginFromReferrer(document.referrer);
}

export function isHttpOrigin(raw: string | undefined): raw is string {
  if (!raw || raw === "null") return false;
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname)
    );
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

function applyHostCssVars(
  hostId: string,
  cssVars?: Readonly<Record<string, string>>,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-inkade-host", hostId);
  if (!cssVars) return;
  for (const [key, val] of Object.entries(cssVars)) {
    if (key.startsWith("--") && typeof val === "string") {
      root.style.setProperty(key, val);
    }
  }
}

function stripBasePathPrefix(rawPath: string): string {
  const base = getAppBasePath();
  const normalized = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  if (base && (normalized === base || normalized.startsWith(`${base}/`))) {
    return normalized.slice(base.length) || "/";
  }
  return normalized;
}

export function postMessageToEmbedHost(
  msg: InkadeToHostMessage,
  lockedOrigin: string | null,
): boolean {
  if (typeof window === "undefined") return false;
  if (window.parent === window) {
    const activeSessionId = getEmbedSessionId();
    if (!activeSessionId) return false;
    void getInkadeClient()
      .auth.emitEmbedShellEvent({
        embedSessionId: activeSessionId,
        message: msg,
      })
      .catch(() => {
        /* best-effort embed event mirror */
      });
    return true;
  }
  if (!lockedOrigin) return false;
  window.parent.postMessage(msg, lockedOrigin);
  return true;
}

export function dispatchHostMessage(
  msg: HostToInkadeMessage,
  deps: {
    readonly setHostInfo: Dispatch<SetStateAction<EmbedBridgeHostInfo | null>>;
    readonly onNavigatePath: (path: string) => void;
    readonly onGotoAnchor?: ((payload: HostGotoAnchorPayload) => void) | undefined;
    readonly pendingRequests: Map<string, PendingEmbedRequest>;
  },
): void {
  if (msg.type === "host.hello") {
    deps.setHostInfo({
      hostId: msg.payload.hostId,
      hostName: msg.payload.hostName,
      capabilities: msg.payload.capabilities,
      projectContext: msg.payload.projectContext,
    });
    applyHostCssVars(msg.payload.hostId, msg.payload.cssVars);
    if (msg.payload.theme) {
      usePreferencesStore.getState().setThemePreference(msg.payload.theme);
    }
    return;
  }

  switch (msg.type) {
    case "host.navigate":
      deps.onNavigatePath(stripBasePathPrefix(msg.payload.path));
      break;
    case "host.goto_anchor":
      deps.onGotoAnchor?.(msg.payload);
      break;
    case "host.theme_changed":
      usePreferencesStore.getState().setThemePreference(msg.payload.theme);
      break;
    case "host.context_changed":
      deps.setHostInfo((prev) => (prev ? { ...prev, projectContext: msg.payload } : prev));
      break;
    case "host.response": {
      const pending = deps.pendingRequests.get(msg.requestId);
      if (!pending) break;
      deps.pendingRequests.delete(msg.requestId);
      clearTimeout(pending.timer);
      if (msg.payload.ok) pending.resolve(msg.payload.result);
      else pending.reject(new Error(msg.payload.error || "Host bridge request failed"));
      break;
    }
  }
}

export function createEmbedRequestId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function buildInkadeReadyMessage(currentPath: string): InkadeToHostMessage {
  return {
    protocol: INKADE_EMBED_PROTOCOL,
    type: "inkade.ready",
    payload: { version: "0.1.0", currentPath },
  };
}

export function buildOpenThreadRequestMessage(
  requestId: string,
  binding: AdeThreadBinding,
): InkadeToHostMessage {
  const anchorNodeId =
    binding.target.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode
      ? binding.target.entityId
      : isPlainRecord(binding.anchor) && typeof binding.anchor.nodeId === "string"
        ? binding.anchor.nodeId
        : null;
  return {
    protocol: INKADE_EMBED_PROTOCOL,
    type: "inkade.request.open_thread",
    requestId,
    payload: {
      binding: {
        id: binding.id,
        workspaceId: binding.workspaceId,
        target: binding.target,
        ...(binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? { documentId: binding.target.entityId }
          : {}),
        nodeId: anchorNodeId,
        adeKind: binding.adeKind,
        externalWorkspaceId: binding.externalWorkspaceId,
        externalThreadId: binding.externalThreadId,
        deepLink: binding.deepLink,
        title: binding.title,
        status: binding.status,
      },
    },
  };
}
