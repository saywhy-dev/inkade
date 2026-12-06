import { asSpaceId, DEFAULT_SERVER_URL, normalizeBaseUrl, type Space, type SpaceId } from "@inkade/core";
import { toggleQuickCaptureWindow } from "@inkade/desktop/bridge";
import { createInkadeClient } from "@inkade/sdk";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getStoredBearerToken, TOKEN_STORAGE_KEY } from "../../lib/api.ts";
import { hasActiveOverlayInDom, isImeEvent } from "../../lib/shortcuts.ts";
import { readStorageString } from "../../lib/storage.ts";
import { normalizeCaptureServerUrl, resolveDefaultInboxSpaceId } from "./quick-capture-core.ts";
import {
  createQuickCaptureOfflineBackend,
  flushQuickCaptureOfflineQueue,
  QUICK_CAPTURE_STORAGE_KEYS,
  readCachedCaptureSpaces,
  readQuickCaptureConnection,
  saveQuickCaptureConnection,
  saveQuickCaptureSpaceId,
  writeCachedCaptureSpaces,
} from "./quick-capture-offline.ts";

export function useQuickCapturePageSession(onStatusMessage: (status: { readonly kind: "success" | "error"; readonly text: string }) => void, formatFlushedStatus: (count: number) => string) {
  const [connState, setConnState] = useState(() => {
    const initial = readQuickCaptureConnection(DEFAULT_SERVER_URL);
    return { ...initial, showSettings: !initial.token };
  });
  const spaceIdRef = useRef(connState.spaceId);
  useLayoutEffect(() => {
    spaceIdRef.current = connState.spaceId;
  });

  const [spacesState, setSpacesState] = useState<{
    readonly spaces: readonly Space[];
    readonly pendingOfflineCount: number;
  }>(() => ({
    spaces: readQuickCaptureConnection(DEFAULT_SERVER_URL).token ? readCachedCaptureSpaces() : [],
    pendingOfflineCount: 0,
  }));

  const offlineBackend = useMemo(() => createQuickCaptureOfflineBackend(), []);
  const client = useMemo(
    () =>
      createInkadeClient({
        baseUrl: normalizeCaptureServerUrl(connState.serverUrl, DEFAULT_SERVER_URL),
        token: connState.token.trim(),
      }),
    [connState.serverUrl, connState.token],
  );

  const refreshPendingOfflineCount = useCallback(async () => {
    const items = await offlineBackend.listMutations();
    setSpacesState((prev) => ({ ...prev, pendingOfflineCount: items.length }));
  }, [offlineBackend]);

  const flushOfflineQueue = useCallback(async () => {
    if (!connState.serverUrl.trim() || !connState.token.trim()) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const pending = await offlineBackend.listMutations();
    if (pending.length === 0) {
      setSpacesState((prev) => ({ ...prev, pendingOfflineCount: 0 }));
      return;
    }
    try {
      const res = await flushQuickCaptureOfflineQueue(offlineBackend, client);
      await refreshPendingOfflineCount();
      if (res.applied.length > 0) {
        onStatusMessage({ kind: "success", text: formatFlushedStatus(res.applied.length) });
      }
    } catch (err) {
      console.warn("[quick-capture] offline queue flush deferred", err);
    }
  }, [client, connState.serverUrl, connState.token, formatFlushedStatus, offlineBackend, onStatusMessage, refreshPendingOfflineCount]);

  useEffect(() => {
    void refreshPendingOfflineCount();
    void flushOfflineQueue();
    const onOnline = () => void flushOfflineQueue();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flushOfflineQueue, refreshPendingOfflineCount]);

  useEffect(() => {
    if (!connState.serverUrl.trim() || !connState.token.trim()) {
      setSpacesState((prev) => ({ ...prev, spaces: [] }));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const whoami = await client.auth.whoami();
        if (cancelled) return;
        const visible = whoami.visibleSpaces.filter((s) => s.archivedAt === null);
        setSpacesState((prev) => ({ ...prev, spaces: visible }));
        writeCachedCaptureSpaces(visible);
        if (!spaceIdRef.current && visible[0]) {
          const defaultId = resolveDefaultInboxSpaceId(visible) ?? visible[0].id;
          setConnState((prev) => ({ ...prev, spaceId: defaultId }));
          saveQuickCaptureSpaceId(defaultId);
        }
      } catch (err) {
        console.warn("[quick-capture] spaces refresh skipped offline", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, connState.serverUrl, connState.token]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) {
        writeCachedCaptureSpaces([]);
        setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
        setSpacesState((prev) => ({ ...prev, spaces: [] }));
        return;
      }
      if (event.key === QUICK_CAPTURE_STORAGE_KEYS.token || event.key === TOKEN_STORAGE_KEY) {
        const desktopToken = (
          event.key === QUICK_CAPTURE_STORAGE_KEYS.token
            ? (event.newValue ?? readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.token) ?? "")
            : (readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.token) ?? "")
        ).trim();
        const authToken = (
          event.key === TOKEN_STORAGE_KEY
            ? (event.newValue ?? getStoredBearerToken() ?? "")
            : (getStoredBearerToken() ?? "")
        ).trim();
        if (!desktopToken && !authToken) {
          writeCachedCaptureSpaces([]);
          setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
          setSpacesState((prev) => ({ ...prev, spaces: [] }));
        } else if (desktopToken) {
          setConnState((prev) => ({ ...prev, token: desktopToken }));
        }
      }
      if (event.key === QUICK_CAPTURE_STORAGE_KEYS.spaceId) {
        const nextSpace = (event.newValue ?? readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.spaceId) ?? "").trim();
        setConnState((prev) => ({ ...prev, spaceId: nextSpace ? asSpaceId(nextSpace) : "" }));
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeEvent(event) || hasActiveOverlayInDom()) return;
      event.preventDefault();
      if (connState.showSettings) setConnState((prev) => ({ ...prev, showSettings: false }));
      else void toggleQuickCaptureWindow(false);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [connState.showSettings]);

  const persistConnection = (): void => {
    saveQuickCaptureConnection({
      serverUrl: normalizeBaseUrl(connState.serverUrl),
      token: connState.token.trim(),
      spaceId: connState.spaceId,
    });
    setConnState((prev) => ({ ...prev, showSettings: false }));
  };

  const selectSpaceId = (nextSpaceId: SpaceId | ""): void => {
    setConnState((prev) => ({ ...prev, spaceId: nextSpaceId }));
    saveQuickCaptureSpaceId(nextSpaceId);
  };

  return {
    connState,
    setConnState,
    spaces: spacesState.spaces,
    pendingOfflineCount: spacesState.pendingOfflineCount,
    client,
    offlineBackend,
    refreshPendingOfflineCount,
    persistConnection,
    selectSpaceId,
  };
}
