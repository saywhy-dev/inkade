import type { MobileSessionMode } from "../api/local-vault-session.ts";

/**
 * Feature flag & capability guard for mobile standalone local vault mode (Stage 4 · K08).
 *
 * Enabled by default in S4.3b so fresh installs land straight into a standalone local vault
 * while keeping `setMobileLocalVaultEnabledForTesting` for deterministic unit tests.
 */

export const MOBILE_LOCAL_VAULT_ENABLED = true as const;

let testingFlagOverride: boolean | null = null;

export function isMobileLocalVaultEnabled(): boolean {
  if (testingFlagOverride !== null) {
    return testingFlagOverride;
  }
  return MOBILE_LOCAL_VAULT_ENABLED;
}

export function setMobileLocalVaultEnabledForTesting(enabled: boolean | null): void {
  testingFlagOverride = enabled;
}

export type LocalOnlyRestrictedCapability =
  | "cloud_transcription"
  | "web_clip_ingest"
  | "share_links"
  | "remote_permissions"
  | "remote_ai_briefing"
  | "realtime_sse"
  | "workspace_switch";

const LOCAL_ONLY_RESTRICTED_CAPABILITIES = {
  cloud_transcription: true,
  web_clip_ingest: true,
  share_links: true,
  remote_permissions: true,
  remote_ai_briefing: true,
  realtime_sse: true,
  workspace_switch: true,
} as const satisfies Record<LocalOnlyRestrictedCapability, true>;

export function isLocalOnlyRestrictedCapability(
  capability: string,
): capability is LocalOnlyRestrictedCapability {
  return Object.prototype.hasOwnProperty.call(LOCAL_ONLY_RESTRICTED_CAPABILITIES, capability);
}

export class LocalOnlyCapabilityError extends Error {
  readonly code = "NETWORK_REQUIRED" as const;
  readonly capability: LocalOnlyRestrictedCapability;

  constructor(capability: LocalOnlyRestrictedCapability) {
    super(`Capability "${capability}" requires a connected server session`);
    this.name = "LocalOnlyCapabilityError";
    this.capability = capability;
  }
}

export function assertLocalOnlyCapabilityAllowed(
  sessionMode: MobileSessionMode,
  capability: string,
): void {
  if (sessionMode === "local_only" && isLocalOnlyRestrictedCapability(capability)) {
    throw new LocalOnlyCapabilityError(capability);
  }
}
