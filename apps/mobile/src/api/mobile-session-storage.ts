import { asWorkspaceId, AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl, type WorkspaceId } from "@inkade/core";
import type {
  PersistedGenerationFence,
  RemoteRevocationResult,
  SessionExitRiskReport,
  SessionIdentity,
} from "@inkade/sdk";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { clearCredentials } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString, writeKvStringStrict } from "../storage/kv.ts";
import { purgeMobileUserKvData } from "../storage/session-purge.ts";
import type { MobileUnsyncedDataReport } from "../storage/sync-sqlite-store.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";
import { clearCachedWhoami } from "../store/whoami-cache.ts";
import { mobileQueryClient, resetSharedMobileHttpTransport } from "./mobile-client-factory.ts";
import type { RemoteSignOutAttempt } from "./mobile-sign-out-outcome.ts";

export function buildMobileSessionIdentity(
  conn: Extract<ConnectionState, { readonly status: "connected" }>,
  activeWorkspaceId: WorkspaceId | null,
): SessionIdentity {
  const endpoint = normalizeBaseUrl(conn.baseUrl);
  const accountId =
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  const sessionId = `${conn.authMode}:${conn.whoami.tokenId ?? conn.whoami.userId ?? "session"}`;
  const workspaceId = activeWorkspaceId ?? conn.whoami.workspaceId;
  return {
    endpoint,
    accountId,
    sessionId,
    workspaceId: workspaceId ?? asWorkspaceId("default"),
    ownerKey: `${endpoint}::${accountId}`,
  };
}

export function buildDisconnectedFallbackIdentity(): SessionIdentity {
  return {
    endpoint: "https://disconnected.invalid",
    accountId: "disconnected",
    sessionId: "disconnected",
    ownerKey: "disconnected",
  };
}

function isPersistedGenerationFence(value: unknown): value is PersistedGenerationFence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Readonly<Record<string, unknown>>;
  return (
    typeof candidate.generation === "number" &&
    Number.isFinite(candidate.generation) &&
    typeof candidate.endpoint === "string" &&
    typeof candidate.accountId === "string" &&
    typeof candidate.sessionId === "string" &&
    typeof candidate.ownerKey === "string" &&
    typeof candidate.reason === "string" &&
    typeof candidate.retryPending === "boolean" &&
    Array.isArray(candidate.quarantinedNamespaces) &&
    typeof candidate.fencedAt === "string"
  );
}

export function readPersistedFenceSync(): PersistedGenerationFence | null {
  const raw = readKvString(MOBILE_KV_KEYS.sessionGenerationFence);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPersistedGenerationFence(parsed) ? parsed : null;
  } catch (error) {
    console.warn("[mobile-lifecycle] ignoring corrupt generation fence", error);
    return null;
  }
}

export function writePersistedFenceSync(fence: PersistedGenerationFence): void {
  writeKvStringStrict(MOBILE_KV_KEYS.sessionGenerationFence, JSON.stringify(fence));
}

export async function cleanupCredentialsKvWebViewAndQueries(options?: {
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
  readonly interruptAndDisposeSession?: (() => Promise<void>) | undefined;
}): Promise<void> {
  const errors: string[] = [];
  const steps: readonly { readonly label: string; readonly run: () => Promise<void> | void }[] = [
    {
      label: "clearCredentials",
      run: () => (options?.clearCredentialsFn ?? clearCredentials)(),
    },
    {
      label: "clearCachedWhoami",
      run: () => {
        clearCachedWhoami();
      },
    },
    {
      label: "purgeMobileUserKvData",
      run: () => {
        purgeMobileUserKvData();
      },
    },
    {
      label: "clearActiveWorkspace",
      run: () => {
        useAppStore.getState().setActiveWorkspaceId(null);
      },
    },
    {
      label: "resetTransport",
      run: () => {
        resetSharedMobileHttpTransport();
      },
    },
    {
      label: "clearQueryCache",
      run: () => {
        mobileQueryClient.clear();
        mobileQueryClient.getMutationCache().clear();
      },
    },
    {
      label: "clearWebViewStorage",
      run: async () => {
        await clearOfflineShellWebViewStorage(undefined, { throwOnFailure: true });
      },
    },
    {
      label: "disposeSyncSession",
      run: () => options?.interruptAndDisposeSession?.(),
    },
  ];

  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`${step.label}: ${msg}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(errors.join("; "));
  }
}

export function mapRemoteAttemptToAdapterResult(
  attempt: RemoteSignOutAttempt,
): RemoteRevocationResult {
  switch (attempt) {
    case "succeeded":
      return { status: "revoked" };
    case "owner_required":
      return { status: "owner_required" };
    case "offline":
    case "timeout":
      return { status: "offline_or_timeout" };
    case "failed":
      return { status: "failed" };
    case "skipped":
      return { status: "skipped" };
  }
}

export function toMobileUnsyncedReport(report: SessionExitRiskReport): MobileUnsyncedDataReport {
  return {
    blocked: report.blocked,
    pendingCount: report.totals.pending,
    conflictCount: report.totals.conflicts,
    deadLetterCount: report.totals.deadLetters,
    pendingBlobCount: report.totals.attachments,
    mergeReviewCount: report.totals.mergeReviews,
    inspectionErrors: report.totals.inspectionErrors,
    totalCount: report.totals.all,
  };
}
