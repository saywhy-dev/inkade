import {
  AUDIT_PRINCIPAL_KINDS,
  ignoreExpectedError,
  normalizeBaseUrl,
  type DocumentRecord,
} from "@inkade/core";
import type { DraftSafetyController } from "@inkade/sdk";
import {
  getMobileDraftSafetyController,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import { useAppStore } from "../store/app-store.ts";

/** Reason emitted by the bounded foreground dirty-state liveness probe. */
export const DIRTY_LIVENESS_PROBE_REASON = "dirty_probe" as const;

/** Delay before arming the single foreground liveness probe while edits remain dirty. */
export const DIRTY_LIVENESS_PROBE_DELAY_MS = 2000;

/** Strict upper bound on automatic WebView session rebuilds per mounted editor instance. */
const MAX_RECOVERY_REBUILDS_PER_MOUNT = 1;

/**
 * Flush reasons where a mounted foreground WebView is expected to stay alive and ack;
 * exit/background/teardown reasons (`navigate_back`, `appstate_background`,
 * `crash_draft_background`, `unmount`) are strictly excluded so they only persist drafts.
 */
const FOREGROUND_RECOVERY_ELIGIBLE_REASONS: ReadonlySet<string> = new Set([
  "done_edit",
  "doc_switch",
  "session_fence_doc_switch",
  "appstate_resume_retry",
  DIRTY_LIVENESS_PROBE_REASON,
]);

export type FlushTimeoutRecoveryAction = "persist_only" | "persist_and_recover";

export function isForegroundMountedRecoveryEligible(reason: string | undefined): boolean {
  if (!reason) return false;
  return FOREGROUND_RECOVERY_ELIGIBLE_REASONS.has(reason.trim());
}

export function resolveRecoveryTimeoutAction(input: {
  readonly reason: string | undefined;
  readonly appState: string | null | undefined;
  readonly unmounted: boolean;
  readonly canvasReady: boolean;
}): FlushTimeoutRecoveryAction {
  if (!isForegroundMountedRecoveryEligible(input.reason)) return "persist_only";
  if (input.unmounted || input.appState !== "active" || !input.canvasReady) {
    return "persist_only";
  }
  return "persist_and_recover";
}

export function consumeRecoveryRebuildSlot(attempts: number): {
  readonly allowed: boolean;
  readonly nextAttempts: number;
} {
  if (attempts < MAX_RECOVERY_REBUILDS_PER_MOUNT) {
    return { allowed: true, nextAttempts: attempts + 1 };
  }
  return { allowed: false, nextAttempts: attempts };
}

function resolveMobileDraftOwnerKey(): string | undefined {
  const conn = useAppStore.getState().connection;
  if (conn.status !== "connected") return undefined;
  const endpoint = normalizeBaseUrl(conn.baseUrl);
  const accountId =
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  return `${endpoint}::${accountId}`;
}

export interface RecoveryDraftSnapshot {
  readonly document: DocumentRecord;
  readonly latestMarkdown: string;
  readonly baseVersion?: number | undefined;
  readonly isDirty: boolean;
  readonly now?: number | undefined;
  readonly controller?: DraftSafetyController<MobileSafetyDraftPayload> | undefined;
}

/**
 * Persists the latest known canvas draft snapshot into the mobile draft safety store before a
 * recovery rebuild or non-rebuilding timeout. Returns `true` when a snapshot was staged.
 */
export function persistRecoveryDraftSnapshot(input: RecoveryDraftSnapshot): boolean {
  const { document, latestMarkdown, isDirty } = input;
  if (!isDirty && latestMarkdown === document.contentMarkdown) return false;
  const ownerKey = resolveMobileDraftOwnerKey();
  if (!ownerKey) return false;
  const controller = input.controller ?? getMobileDraftSafetyController();
  const updatedAt = Math.max(1, Math.floor(input.now ?? Date.now()));
  const isStandaloneLocal = document.id.startsWith("tmp_") && !document.spaceId;
  try {
    controller.markDirty({
      entityType: "document",
      entityId: document.id,
      ownerKey,
      immediate: true,
      payload: {
        docId: document.id,
        baseVersion: input.baseVersion ?? document.version,
        markdown: latestMarkdown,
        updatedAt,
        ...(document.title ? { title: document.title } : {}),
        ...(document.spaceId ? { spaceId: document.spaceId } : {}),
        ownerKey,
        origin: isStandaloneLocal ? "local_standalone" : "server_replica_edit",
        derivedFromServerReplica: !isStandaloneLocal,
        serverEntityId: isStandaloneLocal ? null : document.id,
      },
    });
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return false;
  }
  void controller.flushNow("manual").catch((err) => {
    ignoreExpectedError(err, "storage_unavailable");
  });
  return true;
}

export interface OutgoingRecoverySnapshot {
  document: DocumentRecord;
  markdown: string;
  version: number;
  isDirty: boolean;
}

export function upsertOutgoingRecoverySnapshot(
  map: Map<string, OutgoingRecoverySnapshot>,
  snapshot: OutgoingRecoverySnapshot,
): OutgoingRecoverySnapshot {
  map.set(snapshot.document.id, snapshot);
  return snapshot;
}

export function updateOutgoingRecoveryDraft(
  map: Map<string, OutgoingRecoverySnapshot>,
  payload: {
    readonly documentId: string;
    readonly markdown: string;
    readonly expectedVersion: number;
  },
): void {
  const existing = map.get(payload.documentId);
  if (!existing) return;
  existing.markdown = payload.markdown;
  existing.version = payload.expectedVersion;
}

export function clearOutgoingRecoverySnapshotIfMatches(
  map: Map<string, OutgoingRecoverySnapshot>,
  docId: string,
  expected: OutgoingRecoverySnapshot,
): void {
  if (map.get(docId) === expected) {
    map.delete(docId);
  }
}

/**
 * Persists every pending outgoing dirty snapshot plus the active document snapshot if dirty.
 * Removes a pending entry from `map` only after `persistRecoveryDraftSnapshot` stages it.
 */
export function persistAllRecoveryDraftSnapshots(
  map: Map<string, OutgoingRecoverySnapshot>,
  active: RecoveryDraftSnapshot,
): void {
  let handledActive = false;
  for (const [docId, entry] of [...map.entries()]) {
    if (docId === active.document.id) {
      handledActive = true;
      const useActive =
        active.isDirty ||
        active.latestMarkdown !== active.document.contentMarkdown ||
        !entry.isDirty;
      const candidate: RecoveryDraftSnapshot = useActive
        ? { ...active, isDirty: active.isDirty || entry.isDirty }
        : {
            document: entry.document,
            latestMarkdown: entry.markdown,
            baseVersion: entry.version,
            isDirty: entry.isDirty,
          };
      if (persistRecoveryDraftSnapshot(candidate)) {
        map.delete(docId);
      }
      continue;
    }
    if (
      persistRecoveryDraftSnapshot({
        document: entry.document,
        latestMarkdown: entry.markdown,
        baseVersion: entry.version,
        isDirty: entry.isDirty,
      })
    ) {
      map.delete(docId);
    }
  }
  if (!handledActive) {
    persistRecoveryDraftSnapshot(active);
  }
}
