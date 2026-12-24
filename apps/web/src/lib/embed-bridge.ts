import type { AdeThreadBinding, InkadeEventPayloadMap } from "@inkade/core";
import { INKADE_EMBED_PROTOCOL, type InkadeToHostMessage } from "@inkade/core/pure";
import {
  EMBED_HOST_CAPABILITIES,
  parseHostToInkadeMessage,
  type EmbedHostCapability,
  type HostGotoAnchorPayload,
  type HostToInkadeMessage,
} from "@inkade/core/embed-bridge";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { getEmbedSessionId } from "./api.ts";
import {
  buildInkadeReadyMessage,
  buildOpenThreadRequestMessage,
  createEmbedRequestId,
  dispatchHostMessage,
  getReferrerOrigin,
  isHttpOrigin,
  postMessageToEmbedHost,
  resolveParentOriginFromReferrer,
  type EmbedBridgeApi,
  type EmbedBridgeHostInfo,
  type EmbedSpawnThreadRequest,
  type PendingEmbedRequest,
} from "./embed-bridge/protocol.ts";

export { resolveParentOriginFromReferrer, type EmbedBridgeApi, type EmbedBridgeHostInfo };

function useEmbedBridgeActions(
  enabled: boolean,
  postToHost: (msg: InkadeToHostMessage) => boolean,
  sendRequest: (build: (requestId: string) => InkadeToHostMessage) => Promise<unknown>,
) {
  const createEmitter = useCallback(
    <
      TType extends
        | "inkade.route_changed"
        | "inkade.status_changed"
        | "inkade.save_state_changed"
        | "inkade.place_changed",
    >(
      type: TType,
    ) =>
      (payload: Extract<InkadeToHostMessage, { readonly type: TType }>["payload"]) => {
        if (!enabled) return;
        postToHost({
          protocol: INKADE_EMBED_PROTOCOL,
          type,
          payload,
        } as Extract<InkadeToHostMessage, { readonly type: TType }>);
      },
    [enabled, postToHost],
  );

  const emitRouteChanged = useMemo(() => createEmitter("inkade.route_changed"), [createEmitter]);
  const emitStatusChanged = useMemo(() => createEmitter("inkade.status_changed"), [createEmitter]);
  const emitSaveStateChanged = useMemo(
    () => createEmitter("inkade.save_state_changed"),
    [createEmitter],
  );
  const emitPlaceChanged = useMemo(() => createEmitter("inkade.place_changed"), [createEmitter]);

  const requestSpawnThread = useCallback(
    (payload: EmbedSpawnThreadRequest) =>
      sendRequest((requestId) => ({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.spawn_thread",
        requestId,
        payload,
      })),
    [sendRequest],
  );
  const requestOpenThread = useCallback(
    (binding: AdeThreadBinding) =>
      sendRequest((requestId) => buildOpenThreadRequestMessage(requestId, binding)),
    [sendRequest],
  );
  const requestCopy = useCallback(
    async (text: string): Promise<boolean> => {
      await sendRequest((requestId) => ({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.copy",
        requestId,
        payload: { text },
      }));
      return true;
    },
    [sendRequest],
  );
  const requestOpenUrl = useCallback(
    async (url: string): Promise<void> => {
      await sendRequest((requestId) => ({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.request.open_url",
        requestId,
        payload: { url },
      }));
    },
    [sendRequest],
  );

  return {
    emitRouteChanged,
    emitStatusChanged,
    emitSaveStateChanged,
    emitPlaceChanged,
    requestSpawnThread,
    requestOpenThread,
    requestCopy,
    requestOpenUrl,
  };
}

function useEmbedBridgeLifecycle(args: {
  readonly enabled: boolean;
  readonly embedSessionId: string | null;
  readonly currentPathRef: RefObject<string>;
  readonly lockedOriginRef: RefObject<string | null>;
  readonly pendingRequestsRef: RefObject<Map<string, PendingEmbedRequest>>;
  readonly handleParsedHostMessage: (msg: HostToInkadeMessage) => void;
  readonly postToHost: (msg: InkadeToHostMessage) => boolean;
}): void {
  const {
    enabled,
    embedSessionId,
    currentPathRef,
    lockedOriginRef,
    pendingRequestsRef,
    handleParsedHostMessage,
    postToHost,
  } = args;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const sendReady = (): void => {
      postToHost(buildInkadeReadyMessage(currentPathRef.current));
    };
    if (window.parent === window) {
      if (!embedSessionId) return;
      sendReady();
      return;
    }

    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window.parent) return;
      if (lockedOriginRef.current !== null && event.origin !== lockedOriginRef.current) return;
      const msg = parseHostToInkadeMessage(event.data);
      if (!msg) return;
      if (msg.type === "host.hello") {
        if (lockedOriginRef.current === null && isHttpOrigin(event.origin)) {
          lockedOriginRef.current = event.origin;
          sendReady();
        }
        handleParsedHostMessage(msg);
        return;
      }
      if (lockedOriginRef.current === null) return;
      handleParsedHostMessage(msg);
    };

    if (lockedOriginRef.current === null) {
      const referrerOrigin = getReferrerOrigin();
      if (referrerOrigin) lockedOriginRef.current = referrerOrigin;
    }
    window.addEventListener("message", onMessage);
    sendReady();

    const pendingMap = pendingRequestsRef.current;
    return () => {
      window.removeEventListener("message", onMessage);
      for (const [, req] of pendingMap) {
        clearTimeout(req.timer);
        req.reject(new Error("Host bridge closed"));
      }
      pendingMap.clear();
    };
  }, [
    currentPathRef,
    embedSessionId,
    enabled,
    handleParsedHostMessage,
    lockedOriginRef,
    pendingRequestsRef,
    postToHost,
  ]);
}

export function useEmbedBridge(options: {
  readonly enabled: boolean;
  readonly currentPath: string;
  readonly onNavigatePath: (path: string) => void;
  readonly onGotoAnchor?: ((payload: HostGotoAnchorPayload) => void) | undefined;
}): EmbedBridgeApi {
  const { enabled, currentPath, onNavigatePath, onGotoAnchor } = options;
  const [hostInfo, setHostInfo] = useState<EmbedBridgeHostInfo | null>(null);
  const lockedOriginRef = useRef<string | null>(null);
  const pendingRequestsRef = useRef<Map<string, PendingEmbedRequest>>(new Map());
  const navigateRef = useRef(onNavigatePath);
  const gotoAnchorRef = useRef(onGotoAnchor);
  const currentPathRef = useRef(currentPath);
  useLayoutEffect(() => {
    navigateRef.current = onNavigatePath;
    gotoAnchorRef.current = onGotoAnchor;
    currentPathRef.current = currentPath;
  });

  const embedSessionId = enabled ? getEmbedSessionId() : null;
  const isTopLevelTicketMode =
    enabled && typeof window !== "undefined" && window.parent === window && Boolean(embedSessionId);

  const postToHost = useCallback(
    (msg: InkadeToHostMessage): boolean => postMessageToEmbedHost(msg, lockedOriginRef.current),
    [],
  );

  const handleParsedHostMessage = useCallback((msg: HostToInkadeMessage): void => {
    dispatchHostMessage(msg, {
      setHostInfo,
      onNavigatePath: (path) => navigateRef.current(path),
      onGotoAnchor: (payload) => gotoAnchorRef.current?.(payload),
      pendingRequests: pendingRequestsRef.current,
    });
  }, []);

  const handleServerShellEvent = useCallback(
    (payload: InkadeEventPayloadMap["embed.shell_event"]): void => {
      if (!enabled || payload.direction !== "host_to_inkade") return;
      const activeSessionId = getEmbedSessionId();
      if (activeSessionId && payload.embedSessionId && payload.embedSessionId !== activeSessionId) {
        return;
      }
      handleParsedHostMessage(payload.message);
    },
    [enabled, handleParsedHostMessage],
  );

  useEmbedBridgeLifecycle({
    enabled,
    embedSessionId,
    currentPathRef,
    lockedOriginRef,
    pendingRequestsRef,
    handleParsedHostMessage,
    postToHost,
  });

  const sendRequest = useCallback(
    (build: (requestId: string) => InkadeToHostMessage): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const hasParentFrame = typeof window !== "undefined" && window.parent !== window;
        const canSendFrame = hasParentFrame && lockedOriginRef.current !== null;
        const canSendTicket = !hasParentFrame && Boolean(getEmbedSessionId());
        if (!enabled || (!canSendFrame && !canSendTicket)) {
          reject(new Error("Host bridge is not connected"));
          return;
        }
        const requestId = createEmbedRequestId();
        const timer = setTimeout(() => {
          pendingRequestsRef.current.delete(requestId);
          reject(new Error("Host bridge request timed out"));
        }, 15_000);
        pendingRequestsRef.current.set(requestId, { resolve, reject, timer });
        if (!postToHost(build(requestId))) {
          clearTimeout(timer);
          pendingRequestsRef.current.delete(requestId);
          reject(new Error("Unable to post message to host window"));
        }
      }),
    [enabled, postToHost],
  );

  const actions = useEmbedBridgeActions(enabled, postToHost, sendRequest);
  const capabilitiesSet = useMemo(
    () => new Set<EmbedHostCapability>(hostInfo?.capabilities ?? []),
    [hostInfo?.capabilities],
  );

  return useMemo(
    () => ({
      connected: Boolean(hostInfo) || isTopLevelTicketMode,
      hostInfo,
      canSpawnThread: capabilitiesSet.has(EMBED_HOST_CAPABILITIES.byKey.SpawnThread),
      canOpenThread: capabilitiesSet.has(EMBED_HOST_CAPABILITIES.byKey.OpenThread),
      canCopyClipboard: capabilitiesSet.has(EMBED_HOST_CAPABILITIES.byKey.CopyClipboard),
      canOpenExternalUrl: capabilitiesSet.has(EMBED_HOST_CAPABILITIES.byKey.OpenExternalUrl),
      handleServerShellEvent,
      ...actions,
    }),
    [actions, capabilitiesSet, handleServerShellEvent, hostInfo, isTopLevelTicketMode],
  );
}
