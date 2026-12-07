import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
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
  mobileQueryClient,
  purgeMobileLocalSessionData,
} from "./client.ts";

export const AUTH_MODE_OPTIONS: ReadonlyArray<{
  readonly mode: MobileAuthMode;
  readonly labelKey: "mobile.connect.modeScopedToken" | "mobile.connect.modeLocalAuto";
}> = [
  { mode: "token", labelKey: "mobile.connect.modeScopedToken" },
  { mode: "local-auto", labelKey: "mobile.connect.modeLocalAuto" },
];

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
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const [form, setForm] = useState<ConnectFormState>({
    serverUrl: "http://127.0.0.1:3456",
    authMode: "token",
    token: "",
    submitting: false,
    localError: null,
  });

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
      const client = createConfiguredInkadeClient(normalized, form.authMode, tokenOpt);
      await client.bootstrap.health();
      const whoami = await client.auth.whoami();

      const prevConn = useAppStore.getState().connection;
      const prevIdentity =
        prevConn.status === "connected"
          ? `${prevConn.baseUrl}|${prevConn.whoami.workspaceId}|${prevConn.whoami.userId ?? prevConn.whoami.tokenId ?? ""}`
          : null;
      const nextIdentity = `${normalized}|${whoami.workspaceId}|${whoami.userId ?? whoami.tokenId ?? ""}`;
      if (prevIdentity !== null && prevIdentity !== nextIdentity) {
        await purgeMobileLocalSessionData();
      }

      await saveCredentials({
        baseUrl: normalized,
        authMode: form.authMode,
        ...(tokenOpt ? { token: tokenOpt } : {}),
      });
      mobileQueryClient.clear();
      useAppStore.getState().setConnectionReady({
        baseUrl: normalized,
        authMode: form.authMode,
        ...(tokenOpt ? { token: tokenOpt } : {}),
        whoami,
      });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      useAppStore.getState().showToast({
        message: t("mobile.connect.connectionSuccess", {
          principal: formatPrincipalDisplayName(whoami),
          spaces: whoami.visibleSpaces.length,
        }),
        tone: "success",
      });
      router.replace("/(tabs)/daily");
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
    displayedError: form.localError ?? connectionError,
    handleConnect,
  };
}
