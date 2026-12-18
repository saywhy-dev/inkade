import { useInkadeTranslation } from "@inkade/i18n";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import {
  consumePendingDeepLink,
  formatPendingDeepLinkScopeKey,
} from "../shell/pending-deep-link.ts";
import { normalizeServerBaseUrl } from "../lib/url.ts";
import { formatPrincipalDisplayName } from "../lib/view-models.ts";
import {
  loadCredentials,
  saveCredentials,
  type MobileAuthMode,
} from "../storage/credentials.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createConfiguredInkadeClient,
  hasMobileUnsyncedLocalWork,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  resumeMobileSessionAfterRelogin,
} from "./client.ts";
import { resetSharedMobileHttpTransport } from "./mobile-client-factory.ts";
import { getMobileSessionLifecycleController } from "./mobile-session-lifecycle.ts";
import { resolveReconnectDisposition } from "./reconnect-disposition.ts";

export const AUTH_MODE_OPTIONS: ReadonlyArray<{
  readonly mode: MobileAuthMode;
  readonly labelKey: "mobile.connect.modeScopedToken" | "mobile.connect.modeLocalAuto";
}> = [
  { mode: "token", labelKey: "mobile.connect.modeScopedToken" },
  { mode: "local-auto", labelKey: "mobile.connect.modeLocalAuto" },
];

const CLIPBOARD_HTTP_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/i;

/**
 * Extracts a valid Inkade server base URL from clipboard text while rejecting non-http(s) or
 * invalid URLs and URLs that normalize to the same value as `currentServerUrl`.
 */
export function extractClipboardServerUrl(rawText: string, currentServerUrl: string): string | null {
  const match = rawText.match(CLIPBOARD_HTTP_URL_PATTERN);
  if (!match?.[0]) return null;
  const candidate = match[0].replace(/[),.;!?]+$/, "");
  const normalized = normalizeServerBaseUrl(candidate);
  if (!normalized) return null;
  const currentNormalized = normalizeServerBaseUrl(currentServerUrl);
  if (currentNormalized && normalized === currentNormalized) return null;
  return normalized;
}

export interface ConnectFormState {
  readonly serverUrl: string;
  readonly authMode: MobileAuthMode;
  readonly token: string;
  readonly submitting: boolean;
  readonly localError: string | null;
}

export function useConnectForm() {
  const { t } = useInkadeTranslation();
  const connectionError = useAppStore((s) =>
    s.connection.status === "error" ? s.connection.message : null,
  );
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const sessionExpiredMessage = useAppStore((s) => s.sessionExpiredMessage);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [postConnectRoute, setPostConnectRoute] = useState<string | null>(null);

  const [form, setForm] = useState<ConnectFormState>({
    serverUrl: "http://127.0.0.1:3456",
    authMode: "token",
    token: "",
    submitting: false,
    localError: null,
  });
  const [clipboardRawText, setClipboardRawText] = useState<string | null>(null);
  const [clipboardDismissed, setClipboardDismissed] = useState(false);

  useEffect(() => {
    let active = true;
    void Clipboard.getStringAsync()
      .then((raw) => {
        if (!active) return;
        setClipboardRawText(raw);
      })
      .catch(() => { /* clipboard access is optional on connect startup */ });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void loadCredentials()
      .then((creds) => {
        if (!active || !creds) return;
        setForm((prev) => ({
          ...prev,
          serverUrl: creds.baseUrl,
          authMode: creds.authMode,
          token: creds.token ?? prev.token,
        }));
      })
      .catch(() => { /* optional credential prefill failure stays recoverable */ });
    return () => {
      active = false;
    };
  }, []);

  const setField = <K extends keyof ConnectFormState>(field: K, value: ConnectFormState[K]) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const clipboardServerUrl = clipboardDismissed
    ? null
    : extractClipboardServerUrl(clipboardRawText ?? "", form.serverUrl);

  const applyClipboardServerUrl = () => {
    if (!clipboardServerUrl) return;
    setClipboardDismissed(true);
    setForm((prev) => ({ ...prev, serverUrl: clipboardServerUrl }));
  };

  const handleConnect = async () => {
    const normalized = normalizeServerBaseUrl(form.serverUrl);
    if (!normalized) {
      setField("localError", t("mobile.connect.invalidUrl"));
      return;
    }
    const cleanToken = form.token.trim();
    if (form.authMode === "token" && !cleanToken) {
      setField("localError", t("mobile.connect.missingToken"));
      return;
    }

    setForm((prev) => ({ ...prev, submitting: true, localError: null }));
    try {
      const tokenOpt = form.authMode === "token" ? cleanToken : undefined;
      const client = createConfiguredInkadeClient(normalized, form.authMode, tokenOpt, null);
      await client.bootstrap.health();
      const whoami = await client.auth.whoami();

      const appState = useAppStore.getState();
      const lifecycleSnap = getMobileSessionLifecycleController().getSnapshot();
      const previousCreds = await loadCredentials().catch(() => null);
      const isRecoverableExpired =
        appState.sessionExpired || lifecycleSnap.phase === "paused_session_expired";
      const unsyncedWork = isRecoverableExpired ? await hasMobileUnsyncedLocalWork() : false;

      const disposition = resolveReconnectDisposition({
        previousConnection: appState.connection,
        previousLifecycleIdentity: lifecycleSnap.identity,
        previousLifecyclePhase: lifecycleSnap.phase,
        previousCreds,
        sessionExpired: appState.sessionExpired,
        nextBaseUrl: normalized,
        nextAuthMode: form.authMode,
        nextToken: tokenOpt,
        nextWhoami: whoami,
        hasUnsyncedWork: unsyncedWork,
      });

      if (disposition === "block_principal_mismatch") {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setField("localError", t("mobile.connect.reauthPrincipalMismatch"));
        return;
      }

      if (disposition === "purge_and_connect") {
        // Purge local caches/replica/outbox session state before committing new credentials
        // so switching tokens, auth modes, or servers never leaks cached data across principals.
        await purgeMobileLocalSessionData();
      }

      await saveCredentials({
        baseUrl: normalized,
        authMode: form.authMode,
        ...(tokenOpt ? { token: tokenOpt } : {}),
      });
      resetSharedMobileHttpTransport();
      if (disposition === "purge_and_connect") {
        mobileQueryClient.clear();
      }
      const postConnectScopeKey = formatPendingDeepLinkScopeKey({
        baseUrl: normalized,
        authMode: form.authMode,
        whoami,
        activeWorkspaceId:
          disposition === "resume_same_principal" ? useAppStore.getState().activeWorkspaceId : null,
      });
      const nextRoute =
        consumePendingDeepLink({ scopeKey: postConnectScopeKey }) ?? "/(tabs)/daily";
      setPostConnectRoute(nextRoute);
      useAppStore.getState().setConnectionReady({
        baseUrl: normalized,
        authMode: form.authMode,
        ...(tokenOpt ? { token: tokenOpt } : {}),
        whoami,
      });
      if (disposition === "resume_same_principal") {
        await resumeMobileSessionAfterRelogin();
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      useAppStore.getState().showToast({
        message: t("mobile.connect.connectionSuccess", {
          principal: formatPrincipalDisplayName(whoami),
          spaces: whoami.visibleSpaces.length,
        }),
        tone: "success",
      });
      router.replace(nextRoute);
    } catch (error) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      const msg = formatErrorMessage(error, t);
      setForm((prev) => ({
        ...prev,
        localError: t("mobile.connect.connectionFailed", { error: msg }),
      }));
    } finally {
      setField("submitting", false);
    }
  };

  return {
    form,
    setField,
    clipboardServerUrl,
    applyClipboardServerUrl,
    displayedError: form.localError ?? connectionError,
    sessionExpired,
    sessionExpiredMessage,
    postConnectRoute,
    handleConnect,
  };
}
