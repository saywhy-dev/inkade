import { asSpaceId, DEFAULT_SERVER_URL, normalizeBaseUrl, type Space, type SpaceId } from "@inkade/core";
import { toggleQuickCaptureWindow } from "@inkade/desktop/bridge";
import { createInkadeClient, type WhoAmIScopeResponse } from "@inkade/sdk";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getStoredBearerToken, TOKEN_STORAGE_KEY } from "../../lib/api.ts";
import { hasActiveOverlayInDom, isImeEvent } from "../../lib/shortcuts.ts";
import { readStorageString } from "../../lib/storage.ts";
import { normalizeCaptureServerUrl, resolveDefaultInboxSpaceId } from "./quick-capture-core.ts";
import {
  clearCachedCaptureWhoami,
  QUICK_CAPTURE_STORAGE_KEYS,
  readCachedCaptureSpaces,
  readCachedCaptureWhoami,
  readQuickCaptureConnection,
  saveQuickCaptureConnection,
  saveQuickCaptureSpaceId,
  writeCachedCaptureSpaces,
  writeCachedCaptureWhoami,
} from "./quick-capture-storage.ts";

export interface QuickCaptureConnectionState {
  readonly serverUrl: string;
  readonly token: string;
  readonly spaceId: SpaceId | "";
  readonly showSettings: boolean;
}

function applyQuickCaptureStorageEvent(
  event: StorageEvent,
  setConnState: React.Dispatch<React.SetStateAction<QuickCaptureConnectionState>>,
  setSessionData: React.Dispatch<
    React.SetStateAction<{
      readonly spaces: readonly Space[];
      readonly whoami: WhoAmIScopeResponse | null;
    }>
  >,
): void {
  if (event.key === null) {
    writeCachedCaptureSpaces([]);
    clearCachedCaptureWhoami();
    setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
    setSessionData({ spaces: [], whoami: null });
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
      clearCachedCaptureWhoami();
      setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
      setSessionData({ spaces: [], whoami: null });
    } else if (desktopToken) {
      setConnState((prev) => ({ ...prev, token: desktopToken }));
    }
  }
  if (event.key === QUICK_CAPTURE_STORAGE_KEYS.spaceId) {
    const nextSpace = (
      event.newValue ?? readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.spaceId) ?? ""
    ).trim();
    setConnState((prev) => ({ ...prev, spaceId: nextSpace ? asSpaceId(nextSpace) : "" }));
  }
}

export function useQuickCapturePageSession() {
  const [connState, setConnState] = useState<QuickCaptureConnectionState>(() => {
    const initial = readQuickCaptureConnection(DEFAULT_SERVER_URL);
    return { ...initial, showSettings: !initial.token };
  });
  const spaceIdRef = useRef(connState.spaceId);
  useLayoutEffect(() => {
    spaceIdRef.current = connState.spaceId;
  });

  const [sessionData, setSessionData] = useState<{
    readonly spaces: readonly Space[];
    readonly whoami: WhoAmIScopeResponse | null;
  }>(() => {
    const initial = readQuickCaptureConnection(DEFAULT_SERVER_URL);
    if (!initial.token) return { spaces: [], whoami: null };
    return {
      spaces: readCachedCaptureSpaces(),
      whoami: readCachedCaptureWhoami(initial.serverUrl, initial.token),
    };
  });

  const client = useMemo(
    () =>
      createInkadeClient({
        baseUrl: normalizeCaptureServerUrl(connState.serverUrl, DEFAULT_SERVER_URL),
        token: connState.token.trim(),
      }),
    [connState.serverUrl, connState.token],
  );

  useEffect(() => {
    if (!connState.serverUrl.trim() || !connState.token.trim()) {
      setSessionData({ spaces: [], whoami: null });
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const whoami = await client.auth.whoami();
        if (cancelled) return;
        const visible = whoami.visibleSpaces.filter((s) => s.archivedAt === null);
        setSessionData({ spaces: visible, whoami });
        writeCachedCaptureSpaces(visible);
        writeCachedCaptureWhoami(connState.serverUrl, connState.token, whoami);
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
      applyQuickCaptureStorageEvent(event, setConnState, setSessionData);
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

  const persistConnection = useCallback((): void => {
    saveQuickCaptureConnection({
      serverUrl: normalizeBaseUrl(connState.serverUrl),
      token: connState.token.trim(),
      spaceId: connState.spaceId,
    });
    setConnState((prev) => ({ ...prev, showSettings: false }));
  }, [connState]);

  const selectSpaceId = useCallback(
    (nextSpaceId: SpaceId | ""): void => {
      setConnState((prev) => ({ ...prev, spaceId: nextSpaceId }));
      saveQuickCaptureSpaceId(nextSpaceId);
    },
    [],
  );

  // Stable identity: the page feeds this session object into `useLayoutEffect` / provider deps, so a
  // fresh object per render re-seeded the whoami cache on every unrelated state tick.
  return useMemo(
    () => ({
      connState,
      setConnState,
      spaces: sessionData.spaces,
      whoami: sessionData.whoami,
      client,
      persistConnection,
      selectSpaceId,
    }),
    [connState, setConnState, sessionData.spaces, sessionData.whoami, client, persistConnection, selectSpaceId],
  );
}
