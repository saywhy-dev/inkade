import { asWorkspaceId, AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl, type WorkspaceId } from "@inkade/core";
import {
  parsePersistedGenerationFence,
  toPersistedGenerationFence,
  type LocalCodecParseFailureReason,
} from "@inkade/core/worker-safe";
import {
  SharedFenceWriteBlockedError,
  type PersistedGenerationFence,
  type RemoteRevocationResult,
  type SessionExitRiskReport,
  type SessionIdentity,
} from "@inkade/client-runtime/controllers";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { purgeStagedShareIntentsOnSessionChange } from "../lib/staged-share-intent.ts";
import { clearAllWidgetSnapshots } from "../shell/widget-snapshot.ts";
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

export interface CorruptMobileFenceDiagnostic {
  readonly key: string;
  readonly reason: LocalCodecParseFailureReason;
  readonly detail: string;
  readonly raw: string;
}

export type MobilePersistedFenceInspection =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly fence: PersistedGenerationFence }
  | ({ readonly status: "corrupt" } & CorruptMobileFenceDiagnostic);

let lastCorruptMobileFenceDiagnostic: CorruptMobileFenceDiagnostic | null = null;

export function getLastCorruptMobileFenceDiagnostic(): CorruptMobileFenceDiagnostic | null {
  return lastCorruptMobileFenceDiagnostic;
}

export function inspectPersistedFenceSync(): MobilePersistedFenceInspection {
  const key = MOBILE_KV_KEYS.sessionGenerationFence;
  const raw = readKvString(key);
  const parsed = parsePersistedGenerationFence(raw);
  if (parsed === null || raw === null) {
    lastCorruptMobileFenceDiagnostic = null;
    return { status: "missing" };
  }
  if (!parsed.ok) {
    const diagnostic: CorruptMobileFenceDiagnostic = {
      key,
      reason: parsed.reason,
      detail: parsed.detail,
      raw,
    };
    lastCorruptMobileFenceDiagnostic = diagnostic;
    console.warn("[mobile-lifecycle] corrupt generation fence retained", {
      key,
      reason: diagnostic.reason,
      detail: diagnostic.detail,
    });
    return { status: "corrupt", ...diagnostic };
  }
  lastCorruptMobileFenceDiagnostic = null;
  return { status: "ok", fence: toPersistedGenerationFence(parsed.value) };
}

export function readPersistedFenceSync(): PersistedGenerationFence | null {
  const inspection = inspectPersistedFenceSync();
  return inspection.status === "ok" ? inspection.fence : null;
}

export function writePersistedFenceSync(fence: PersistedGenerationFence): void {
  const existing = inspectPersistedFenceSync();
  if (existing.status === "corrupt") {
    throw new SharedFenceWriteBlockedError(
      `Refusing to overwrite corrupt generation fence (${existing.reason}): ${existing.detail}`,
    );
  }
  writeKvStringStrict(MOBILE_KV_KEYS.sessionGenerationFence, JSON.stringify(fence));
  const confirmed = inspectPersistedFenceSync();
  if (confirmed.status !== "ok" || confirmed.fence.generation < fence.generation) {
    throw new SharedFenceWriteBlockedError("Failed to verify persisted mobile generation fence");
  }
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
        const result = purgeMobileUserKvData();
        if (!result.purged) {
          console.warn("[mobile-session-purge] completed with partial cleanup failures", {
            failedReason: result.failedReason,
            errors: result.errors,
          });
        }
      },
    },
    {
      label: "clearActiveWorkspace",
      run: () => {
        useAppStore.getState().setActiveWorkspaceId(null);
      },
    },
    {
      label: "clearWidgetSnapshot",
      run: async () => {
        await clearAllWidgetSnapshots();
      },
    },
    {
      label: "purgeStagedShareIntents",
      run: async () => {
        await purgeStagedShareIntentsOnSessionChange();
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
