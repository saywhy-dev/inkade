import type { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalWorkspaceDataAdapter } from "../providers/workspace-data-adapter-context.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  isLocalOnlyRestrictedCapability,
  LocalOnlyCapabilityError,
  type LocalOnlyRestrictedCapability,
} from "./local-vault-flag.ts";

/**
 * Single-source UI capability predicate for standalone on-device local vault mode.
 * Prefers `WorkspaceDataAdapter.mode` when `<MobileSdkSyncProvider>` is mounted, falling back
 * to `sessionMode === "local_only"` for bare unit tests rendered without the provider.
 */
const workspaceAdapterEpochs = new WeakMap<object, number>();
let nextWorkspaceAdapterEpoch = 1;

/**
 * Returns a stable monotonic epoch for a `WorkspaceDataAdapter` instance without mutating refs
 * during render so TanStack Query keys isolate vault/account switches on the very first frame.
 */
export function getWorkspaceAdapterEpoch(adapter: object | null): number {
  if (!adapter) return 0;
  let epoch = workspaceAdapterEpochs.get(adapter);
  if (epoch === undefined) {
    epoch = nextWorkspaceAdapterEpoch;
    nextWorkspaceAdapterEpoch += 1;
    workspaceAdapterEpochs.set(adapter, epoch);
  }
  return epoch;
}

export function useIsLocalVaultMode(): boolean {
  const adapter = useOptionalWorkspaceDataAdapter();
  const sessionMode = useAppStore((s) => s.sessionMode);
  return adapter ? adapter.mode === "local_only" : sessionMode === "local_only";
}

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
