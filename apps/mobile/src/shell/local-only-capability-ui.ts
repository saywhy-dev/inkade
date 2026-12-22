import type { useInkadeTranslation } from "@inkade/i18n";
import { useAppStore } from "../store/app-store.ts";
import {
  isLocalOnlyRestrictedCapability,
  LocalOnlyCapabilityError,
  type LocalOnlyRestrictedCapability,
} from "./local-vault-flag.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export type LocalOnlyCapabilityLabelKey =
  | "mobile.localVault.capCloudTranscription"
  | "mobile.localVault.capWebClipIngest"
  | "mobile.localVault.capShareLinks"
  | "mobile.localVault.capRemotePermissions"
  | "mobile.localVault.capRemoteAi"
  | "mobile.localVault.capRealtimeSse"
  | "mobile.localVault.capWorkspaceSwitch";

function resolveLocalOnlyCapabilityLabelKey(
  capability: LocalOnlyRestrictedCapability,
): LocalOnlyCapabilityLabelKey {
  switch (capability) {
    case "cloud_transcription":
      return "mobile.localVault.capCloudTranscription";
    case "web_clip_ingest":
      return "mobile.localVault.capWebClipIngest";
    case "share_links":
      return "mobile.localVault.capShareLinks";
    case "remote_permissions":
      return "mobile.localVault.capRemotePermissions";
    case "remote_ai_briefing":
      return "mobile.localVault.capRemoteAi";
    case "realtime_sse":
      return "mobile.localVault.capRealtimeSse";
    case "workspace_switch":
      return "mobile.localVault.capWorkspaceSwitch";
  }
}

function formatLocalOnlyCapabilityMessage(
  error: LocalOnlyCapabilityError | LocalOnlyRestrictedCapability,
  t: TranslateFn,
): string {
  const capability = error instanceof LocalOnlyCapabilityError ? error.capability : error;
  return t("mobile.localVault.networkRequiredMessage", {
    feature: t(resolveLocalOnlyCapabilityLabelKey(capability)),
  });
}

/**
 * Checks whether a restricted remote capability can run in the current session.
 * When `sessionMode === "local_only"`, surfaces a friendly human-readable "requires server"
 * toast with a CTA to `/connect` instead of firing 401/token-expired errors.
 */
export function guardLocalOnlyCapability(
  capability: string,
  options: {
    readonly t: TranslateFn;
    readonly onOpenConnect?: (() => void) | undefined;
  },
): boolean {
  const { sessionMode, showToast } = useAppStore.getState();
  if (sessionMode !== "local_only" || !isLocalOnlyRestrictedCapability(capability)) {
    return true;
  }
  showToast({
    message: formatLocalOnlyCapabilityMessage(capability, options.t),
    tone: "warning",
    ...(options.onOpenConnect
      ? {
          actionLabel: options.t("mobile.localVault.connectAction"),
          onAction: options.onOpenConnect,
        }
      : {}),
  });
  return false;
}
