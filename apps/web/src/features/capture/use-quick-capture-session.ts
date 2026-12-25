import { asSpaceId, DEFAULT_SERVER_URL, normalizeBaseUrl, type Space, type SpaceId } from "@inkade/core";
import {
  detectTauriRuntime,
  getLocalSidecarStatus,
  toggleQuickCaptureWindow,
} from "@inkade/desktop/bridge";
import { getAppBasePath } from "@inkade/editor/base-path";
import { createInkadeClient, InkadeApiError, type WhoAmIScopeResponse } from "@inkade/sdk";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createSidecarAwareFetch,
  getStoredBearerToken,
  setSidecarSecret,
  TOKEN_STORAGE_KEY,
} from "../../lib/api.ts";
import { readDesktopModePreference } from "../../lib/desktop-runtime.ts";
import { hasActiveOverlayInDom, isImeEvent } from "../../lib/shortcuts.ts";
import { readStorageString } from "../../lib/storage.ts";
import {
  getProtocolMismatchFlagKey,
  readProtocolMismatchFlag,
} from "../../lib/protocol-mismatch-storage.ts";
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

/**
 * Cache identity for a Local Standalone Sidecar session. The Sidecar authenticates through
 * `X-Inkade-Sidecar-Secret` instead of a Bearer token, and the secret must never reach storage,
 * so the (non-secret) sentinel keeps the whoami cache keyed without hashing the secret.
 */
const LOCAL_SIDECAR_CACHE_IDENTITY = "local-sidecar";

interface SidecarSession {
  readonly active: boolean;
  readonly secret: string | null;
}

const NO_SIDECAR_SESSION: SidecarSession = { active: false, secret: null };

function readDesktopMode(): ReturnType<typeof readDesktopModePreference> {
  try {
    return readDesktopModePreference();
  } catch {
    // intentional-fallback: unreadable desktop preferences must not break quick capture
    return null;
  }
}

/** True when the Sidecar probe still has to settle before the token panel is shown or hidden. */
function shouldDeferSettingsUntilSidecarProbe(): boolean {
  if (detectTauriRuntime() === null) return false;
  return readDesktopMode() !== "remote";
}

function resolveDefaultQuickCaptureServerUrl(): string {
  if (detectTauriRuntime() !== null) return DEFAULT_SERVER_URL;
  if (typeof window !== "undefined" && window.location?.origin) {
    return normalizeBaseUrl(`${window.location.origin}${getAppBasePath()}`) || DEFAULT_SERVER_URL;
  }
  return DEFAULT_SERVER_URL;
}

function applyQuickCaptureStorageEvent(
  event: StorageEvent,
  setConnState: React.Dispatch<React.SetStateAction<QuickCaptureConnectionState>>,
  setSameOriginSessionActive: React.Dispatch<React.SetStateAction<boolean>>,
  setSignedOutByStorage: React.Dispatch<React.SetStateAction<boolean>>,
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
    setSameOriginSessionActive(false);
    setSignedOutByStorage(true);
    setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
    setSessionData({ spaces: [], whoami: null });
    return;
  }
  if (event.key === QUICK_CAPTURE_STORAGE_KEYS.serverUrl && detectTauriRuntime() !== null) {
    // Local Standalone Sidecar restarts can pick a new port; mirror the new URL across windows.
    const nextServerUrl = (
      event.newValue ?? readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.serverUrl) ?? ""
    ).trim();
    if (nextServerUrl) {
      setConnState((prev) => (prev.serverUrl === nextServerUrl ? prev : { ...prev, serverUrl: nextServerUrl }));
    }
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
      setSameOriginSessionActive(false);
      setSignedOutByStorage(true);
      setConnState((prev) => ({ ...prev, token: "", spaceId: "", showSettings: true }));
      setSessionData({ spaces: [], whoami: null });
    } else if (desktopToken) {
      setSignedOutByStorage(false);
      setConnState((prev) => ({ ...prev, token: desktopToken }));
    } else if (authToken) {
      setSignedOutByStorage(false);
    }
  }
  if (event.key === QUICK_CAPTURE_STORAGE_KEYS.spaceId) {
    const nextSpace = (
      event.newValue ?? readStorageString(window.localStorage, QUICK_CAPTURE_STORAGE_KEYS.spaceId) ?? ""
    ).trim();
    setConnState((prev) => ({ ...prev, spaceId: nextSpace ? asSpaceId(nextSpace) : "" }));
  }
}

function useQuickCaptureSidecarProbe(
  setSidecarSession: React.Dispatch<React.SetStateAction<SidecarSession>>,
  setConnState: React.Dispatch<React.SetStateAction<QuickCaptureConnectionState>>,
  settingsTouchedByUserRef: React.MutableRefObject<boolean>,
): () => Promise<void> {
  // Inside the Tauri shell the local Standalone Sidecar authenticates with a per-launch secret
  // instead of a Bearer token. The secret only ever lives in React state (never in storage), and
  // the URL is re-read on focus so a restarted Sidecar with a new port keeps working.
  const probeLocalSidecar = useCallback(async (): Promise<void> => {
    if (detectTauriRuntime() === null) return;
    // An explicit Remote self-hosted config is authoritative; never hijack it with a stale Sidecar.
    if (readDesktopMode() === "remote") return;
    try {
      const status = await getLocalSidecarStatus();
      const sidecarUrl = status.url;
      if (!status.running || !sidecarUrl) {
        setSidecarSecret(null);
        setSidecarSession(NO_SIDECAR_SESSION);
        setConnState((prev) =>
          prev.token.trim() || prev.showSettings ? prev : { ...prev, showSettings: true },
        );
        return;
      }
      // Keep the shared in-memory Sidecar secret in sync so WebSyncProvider does not defer startup
      // in this standalone window (still never persisted to localStorage).
      setSidecarSecret(status.secret);
      setSidecarSession({ active: true, secret: status.secret });
      setConnState((prev) => {
        if (settingsTouchedByUserRef.current) {
          return prev.serverUrl === sidecarUrl ? prev : { ...prev, serverUrl: sidecarUrl };
        }
        return prev.serverUrl === sidecarUrl && !prev.showSettings
          ? prev
          : { ...prev, serverUrl: sidecarUrl, showSettings: false };
      });
    } catch (err) {
      console.warn("[quick-capture] local sidecar probe skipped", err);
    }
  }, [setConnState, setSidecarSession, settingsTouchedByUserRef]);

  useEffect(() => {
    void probeLocalSidecar();
    const onFocus = (): void => {
      void probeLocalSidecar();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [probeLocalSidecar]);

  return probeLocalSidecar;
}

function useQuickCaptureWindowSync(params: {
  readonly serverUrl: string;
  readonly showSettings: boolean;
  readonly probeLocalSidecar: () => Promise<void>;
  readonly setProtocolMismatchBlocked: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConnState: React.Dispatch<React.SetStateAction<QuickCaptureConnectionState>>;
  readonly setSameOriginSessionActive: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setSignedOutByStorage: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setSessionData: React.Dispatch<
    React.SetStateAction<{
      readonly spaces: readonly Space[];
      readonly whoami: WhoAmIScopeResponse | null;
    }>
  >;
}): void {
  const { serverUrl, showSettings, probeLocalSidecar, setProtocolMismatchBlocked, setConnState, setSameOriginSessionActive, setSignedOutByStorage, setSessionData } = params;
  useEffect(() => {
    const normalizedServerUrl = normalizeCaptureServerUrl(
      serverUrl,
      resolveDefaultQuickCaptureServerUrl(),
    );
    const mismatchFlagKey = getProtocolMismatchFlagKey(normalizedServerUrl);
    setProtocolMismatchBlocked(readProtocolMismatchFlag(normalizedServerUrl));
    const onStorage = (event: StorageEvent) => {
      applyQuickCaptureStorageEvent(
        event,
        setConnState,
        setSameOriginSessionActive,
        setSignedOutByStorage,
        setSessionData,
      );
      if (event.key === mismatchFlagKey || event.key === null) {
        setProtocolMismatchBlocked(readProtocolMismatchFlag(normalizedServerUrl));
      }
      if (event.key === QUICK_CAPTURE_STORAGE_KEYS.serverUrl || event.key === null) {
        void probeLocalSidecar();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeEvent(event) || hasActiveOverlayInDom()) return;
      event.preventDefault();
      if (showSettings) setConnState((prev) => ({ ...prev, showSettings: false }));
      else void toggleQuickCaptureWindow(false);
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [serverUrl, showSettings, probeLocalSidecar, setProtocolMismatchBlocked, setConnState, setSameOriginSessionActive, setSignedOutByStorage, setSessionData]);
}

function useQuickCaptureWhoamiSync(params: {
  readonly client: ReturnType<typeof createInkadeClient>;
  readonly serverUrl: string;
  readonly cacheCredential: string;
  readonly hasConnectionCreds: boolean;
  readonly canProbeSameOriginSession: boolean;
  readonly spaceIdRef: React.MutableRefObject<SpaceId | "">;
  readonly settingsTouchedByUserRef: React.MutableRefObject<boolean>;
  readonly setSameOriginSessionActive: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConnState: React.Dispatch<React.SetStateAction<QuickCaptureConnectionState>>;
  readonly setSessionData: React.Dispatch<
    React.SetStateAction<{
      readonly spaces: readonly Space[];
      readonly whoami: WhoAmIScopeResponse | null;
    }>
  >;
}): void {
  const {
    client,
    serverUrl,
    cacheCredential,
    hasConnectionCreds,
    canProbeSameOriginSession,
    spaceIdRef,
    settingsTouchedByUserRef,
    setSameOriginSessionActive,
    setConnState,
    setSessionData,
  } = params;
  const lastFetchedWhoamiKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hasConnectionCreds && !canProbeSameOriginSession) {
      lastFetchedWhoamiKeyRef.current = null;
      setSessionData({ spaces: [], whoami: null });
      return;
    }
    // Deduplicate: when same-origin probe succeeds and flips sameOriginSessionActive false->true,
    // do not fire a redundant second GET /api/v1/whoami for the identical server/credential pair.
    const credKey = `${serverUrl}|${cacheCredential}`;
    if (lastFetchedWhoamiKeyRef.current === credKey) return;
    lastFetchedWhoamiKeyRef.current = credKey;
    let cancelled = false;
    void (async () => {
      try {
        const whoami = await client.auth.whoami();
        if (cancelled) return;
        const visible = whoami.visibleSpaces.filter((s) => s.archivedAt === null);
        if (canProbeSameOriginSession) {
          setSameOriginSessionActive(true);
          if (!settingsTouchedByUserRef.current) {
            setConnState((prev) => (prev.showSettings ? { ...prev, showSettings: false } : prev));
          }
        }
        setSessionData({ spaces: visible, whoami });
        writeCachedCaptureSpaces(visible);
        if (cacheCredential) {
          writeCachedCaptureWhoami(serverUrl, cacheCredential, whoami);
        }
        if (!spaceIdRef.current && visible[0]) {
          const defaultId = resolveDefaultInboxSpaceId(visible) ?? visible[0].id;
          setConnState((prev) => ({ ...prev, spaceId: defaultId }));
          saveQuickCaptureSpaceId(defaultId);
        }
      } catch (err) {
        if (cancelled) return;
        lastFetchedWhoamiKeyRef.current = null;
        if (canProbeSameOriginSession) {
          setSameOriginSessionActive(false);
          setSessionData({ spaces: [], whoami: null });
        }
        console.warn("[quick-capture] spaces refresh skipped offline", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    client,
    serverUrl,
    cacheCredential,
    hasConnectionCreds,
    canProbeSameOriginSession,
    spaceIdRef,
    settingsTouchedByUserRef,
    setSameOriginSessionActive,
    setConnState,
    setSessionData,
  ]);
}

function readInitialQuickCaptureConnectionState(): QuickCaptureConnectionState {
  const initial = readQuickCaptureConnection(resolveDefaultQuickCaptureServerUrl());
  return {
    ...initial,
    showSettings: !initial.token && !shouldDeferSettingsUntilSidecarProbe(),
  };
}

function readInitialQuickCaptureSessionData(): {
  readonly spaces: readonly Space[];
  readonly whoami: WhoAmIScopeResponse | null;
} {
  const initial = readQuickCaptureConnection(resolveDefaultQuickCaptureServerUrl());
  if (!initial.token) return { spaces: [], whoami: null };
  return {
    spaces: readCachedCaptureSpaces(),
    whoami: readCachedCaptureWhoami(initial.serverUrl, initial.token),
  };
}

export function useQuickCapturePageSession() {
  const [connState, setConnState] = useState<QuickCaptureConnectionState>(
    readInitialQuickCaptureConnectionState,
  );
  const spaceIdRef = useRef(connState.spaceId);
  useLayoutEffect(() => {
    spaceIdRef.current = connState.spaceId;
  });

  const [sidecarSession, setSidecarSession] = useState<SidecarSession>(NO_SIDECAR_SESSION);
  const [sameOriginSessionActive, setSameOriginSessionActive] = useState(false);
  const [signedOutByStorage, setSignedOutByStorage] = useState(false);
  // A panel the user opened or closed explicitly must never be toggled behind their back by the
  // window focus / storage-event Sidecar probe.
  const settingsTouchedByUserRef = useRef(false);

  const [sessionData, setSessionData] = useState(readInitialQuickCaptureSessionData);

  const probeLocalSidecar = useQuickCaptureSidecarProbe(
    setSidecarSession,
    setConnState,
    settingsTouchedByUserRef,
  );

  const sidecarFetch = useMemo(
    () => (sidecarSession.secret ? createSidecarAwareFetch(sidecarSession.secret) : undefined),
    [sidecarSession.secret],
  );

  const normalizedServerUrl = useMemo(
    () =>
      normalizeCaptureServerUrl(connState.serverUrl, resolveDefaultQuickCaptureServerUrl()),
    [connState.serverUrl],
  );
  const isSameOriginServer = useMemo(
    () =>
      normalizeBaseUrl(normalizedServerUrl) ===
      normalizeBaseUrl(resolveDefaultQuickCaptureServerUrl()),
    [normalizedServerUrl],
  );
  const canProbeSameOriginSession = useMemo(
    () =>
      detectTauriRuntime() === null &&
      !connState.token.trim() &&
      !sidecarSession.active &&
      !signedOutByStorage &&
      isSameOriginServer,
    [connState.token, isSameOriginServer, sidecarSession.active, signedOutByStorage],
  );

  const hasConnectionCreds = Boolean(
    connState.serverUrl.trim() &&
      (connState.token.trim() || sidecarSession.active || sameOriginSessionActive),
  );
  const [protocolMismatchBlocked, setProtocolMismatchBlocked] = useState<boolean>(() =>
    readProtocolMismatchFlag(normalizedServerUrl),
  );

  const client = useMemo(() => {
    const trimmedToken = connState.token.trim();
    const created = createInkadeClient({
      baseUrl: normalizedServerUrl,
      token: trimmedToken,
      credentials: !isSameOriginServer && trimmedToken ? "same-origin" : "include",
      ...(sidecarFetch ? { fetch: sidecarFetch } : {}),
    });
    created.setMutationGuard(() => {
      if (readProtocolMismatchFlag(normalizedServerUrl)) {
        throw new InkadeApiError(
          409,
          "PROTOCOL_MISMATCH_BLOCKED",
          "Sync protocol version mismatch blocked this write; open the main Inkade window to export an escape bundle or recover before retrying.",
        );
      }
    });
    return created;
  }, [normalizedServerUrl, connState.token, isSameOriginServer, sidecarFetch]);

  const cacheCredential = useMemo(
    () =>
      connState.token.trim() || (sidecarSession.active ? LOCAL_SIDECAR_CACHE_IDENTITY : ""),
    [connState.token, sidecarSession.active],
  );

  useQuickCaptureWhoamiSync({
    client,
    serverUrl: connState.serverUrl,
    cacheCredential,
    hasConnectionCreds,
    canProbeSameOriginSession,
    spaceIdRef,
    settingsTouchedByUserRef,
    setSameOriginSessionActive,
    setConnState,
    setSessionData,
  });

  useQuickCaptureWindowSync({
    serverUrl: connState.serverUrl,
    showSettings: connState.showSettings,
    probeLocalSidecar,
    setProtocolMismatchBlocked,
    setConnState,
    setSameOriginSessionActive,
    setSignedOutByStorage,
    setSessionData,
  });

  const persistConnection = useCallback((): void => {
    settingsTouchedByUserRef.current = true;
    setSignedOutByStorage(false);
    saveQuickCaptureConnection({
      serverUrl: normalizeBaseUrl(connState.serverUrl),
      token: connState.token.trim(),
      spaceId: connState.spaceId,
    });
    setConnState((prev) => ({ ...prev, showSettings: false }));
  }, [connState]);

  const toggleSettings = useCallback((): void => {
    settingsTouchedByUserRef.current = true;
    setConnState((prev) => ({ ...prev, showSettings: !prev.showSettings }));
  }, []);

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
      toggleSettings,
      hasConnectionCreds,
      isLocalSidecar: sidecarSession.active,
      protocolMismatchBlocked,
    }),
    [
      connState,
      setConnState,
      sessionData.spaces,
      sessionData.whoami,
      client,
      persistConnection,
      selectSpaceId,
      toggleSettings,
      hasConnectionCreds,
      sidecarSession.active,
      protocolMismatchBlocked,
    ],
  );
}
