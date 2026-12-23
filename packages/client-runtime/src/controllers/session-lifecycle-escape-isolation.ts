import { formatLifecycleError, nowIsoFrom } from "./session-lifecycle-escape-core.ts";
import type {
  IsolatedOwnerDraft,
  IsolatedOwnerEscapeBundle,
  IsolatedOwnerEscapeBundleNamespace,
  PlatformSessionAdapter,
  PurgeNamespacesOutcome,
  RevocationDraftCandidate,
  SessionIdentity,
} from "./session-lifecycle-types.ts";

export interface DraftIsolationOutcome {
  readonly isolatedDraftCount: number;
  readonly isolatedDraftsVerified: boolean;
  readonly isolatedDraftIds: readonly string[];
  readonly rejectedCandidateCount: number;
  readonly isolationError?: string | undefined;
}

export async function isolateStandalonePersonalDraftsWithAdapter(
  adapter: PlatformSessionAdapter,
  revokedIdentity: SessionIdentity,
  generation: number,
): Promise<DraftIsolationOutcome> {
  if (!adapter.collectRevocationDraftCandidates) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: true,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
    };
  }

  let candidates: readonly RevocationDraftCandidate[];
  try {
    candidates = await adapter.collectRevocationDraftCandidates(revokedIdentity);
  } catch (error) {
    const message = formatLifecycleError(error);
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
      isolationError: `collectRevocationDraftCandidates failed: ${message}`,
    };
  }

  const nowIso = nowIsoFrom(adapter);
  const eligible: IsolatedOwnerDraft[] = [];
  let rejectedCandidateCount = 0;
  for (const candidate of candidates) {
    if (isEligibleOwnerStandaloneDraft(candidate, revokedIdentity.ownerKey)) {
      eligible.push({
        id: candidate.id,
        ownerKey: revokedIdentity.ownerKey,
        title: candidate.title,
        contentMarkdown: candidate.contentMarkdown,
        updatedAt: candidate.updatedAt,
        isolatedAt: nowIso,
        ...(candidate.spaceId !== undefined ? { spaceId: candidate.spaceId } : {}),
      });
    } else {
      rejectedCandidateCount += 1;
    }
  }

  if (eligible.length === 0) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: true,
      isolatedDraftIds: [],
      rejectedCandidateCount,
    };
  }
  if (!adapter.isolateOwnerPersonalDrafts) {
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount,
      isolationError: "No isolateOwnerPersonalDrafts adapter configured",
    };
  }

  try {
    await adapter.isolateOwnerPersonalDrafts({
      ownerKey: revokedIdentity.ownerKey,
      generation,
      drafts: eligible,
    });
    if (adapter.readOwnerIsolatedDrafts) {
      const persisted = await adapter.readOwnerIsolatedDrafts(revokedIdentity.ownerKey);
      const persistedIds = new Set(
        persisted.filter((d) => d.ownerKey === revokedIdentity.ownerKey).map((d) => d.id),
      );
      if (!eligible.every((d) => persistedIds.has(d.id))) {
        return {
          isolatedDraftCount: 0,
          isolatedDraftsVerified: false,
          isolatedDraftIds: [],
          rejectedCandidateCount,
          isolationError: "Owner isolated drafts failed persistence read-back verification",
        };
      }
    }
    return {
      isolatedDraftCount: eligible.length,
      isolatedDraftsVerified: true,
      isolatedDraftIds: eligible.map((d) => d.id),
      rejectedCandidateCount,
    };
  } catch (error) {
    const message = formatLifecycleError(error);
    return {
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount,
      isolationError: `isolateOwnerPersonalDrafts failed: ${message}`,
    };
  }
}

/**
 * Pure provenance gate for Task 1.3: only strictly locally authored, unsent standalone personal
 * drafts owned by the current identity qualify for isolated escape recovery on revocation.
 */
export function isEligibleOwnerStandaloneDraft(
  candidate: RevocationDraftCandidate,
  currentOwnerKey: string,
): boolean {
  if (currentOwnerKey.length === 0 || candidate.ownerKey !== currentOwnerKey) return false;
  if (candidate.origin !== "local_standalone") return false;
  if (candidate.derivedFromServerReplica) return false;
  if (candidate.containsCredentials === true || candidate.containsAttachments === true) return false;
  if (typeof candidate.serverEntityId === "string" && candidate.serverEntityId.length > 0) return false;
  if (candidate.baseVersion !== undefined && candidate.baseVersion !== null && candidate.baseVersion > 0) {
    return false;
  }
  return true;
}

interface PreserveOwnerEscapeBundleOutcome {
  readonly capturedNamespaceCount: number;
  readonly serverReplicaDraftCount: number;
  readonly persisted: boolean;
  readonly error?: string | undefined;
}

/**
 * Captures every namespace's outbox/dead-letter/attachment escape bundle plus any unsynced
 * server-replica drafts (emergency article/outline edits, conflict markers) under the revoked
 * owner's isolated key BEFORE the physical namespace wipe runs. Never blocks the wipe itself.
 */
export async function preserveIsolatedOwnerEscapeBundleWithAdapter(
  adapter: PlatformSessionAdapter,
  revokedIdentity: SessionIdentity,
  namespaces: readonly string[],
  generation: number,
): Promise<PreserveOwnerEscapeBundleOutcome> {
  const capturedAt = nowIsoFrom(adapter);
  const ownerKey = revokedIdentity.ownerKey;
  const errors: string[] = [];
  const exportedNamespaces: IsolatedOwnerEscapeBundleNamespace[] = [];
  for (const namespace of namespaces) {
    try {
      const bundle = await adapter.exportEscapeBundle(namespace);
      exportedNamespaces.push({ namespace, bundle });
    } catch (error) {
      errors.push(`exportEscapeBundle(${namespace}) failed: ${formatLifecycleError(error)}`);
    }
  }

  const serverReplicaDrafts: IsolatedOwnerDraft[] = [];
  if (adapter.collectRevocationDraftCandidates) {
    try {
      const candidates = await adapter.collectRevocationDraftCandidates(revokedIdentity);
      for (const candidate of candidates) {
        if (
          candidate.origin !== "server_replica_edit" &&
          candidate.origin !== "server_readonly_replica"
        ) {
          continue;
        }
        if (candidate.containsCredentials === true || candidate.containsAttachments === true) {
          continue;
        }
        if (candidate.ownerKey !== ownerKey) continue;
        if (!candidate.contentMarkdown.trim() && !candidate.title.trim()) continue;
        serverReplicaDrafts.push({
          id: `escape:${candidate.id}`,
          ownerKey,
          title: candidate.title || candidate.id,
          contentMarkdown: candidate.contentMarkdown,
          updatedAt: candidate.updatedAt,
          isolatedAt: capturedAt,
          ...(candidate.spaceId !== undefined ? { spaceId: candidate.spaceId } : {}),
        });
      }
    } catch (error) {
      errors.push(`collectRevocationDraftCandidates failed: ${formatLifecycleError(error)}`);
    }
  }

  const capture: IsolatedOwnerEscapeBundle = {
    ownerKey,
    generation,
    capturedAt,
    namespaces: exportedNamespaces,
    serverReplicaDrafts,
  };
  let persisted = false;
  const hasWork =
    exportedNamespaces.some(
      (entry) =>
        entry.bundle.mutations.length > 0 ||
        entry.bundle.deadLetters.length > 0 ||
        entry.bundle.pendingBlobs.length > 0,
    ) || serverReplicaDrafts.length > 0;
  if (hasWork && adapter.persistIsolatedOwnerEscapeBundle) {
    try {
      await adapter.persistIsolatedOwnerEscapeBundle(capture);
      persisted = true;
    } catch (error) {
      errors.push(`persistIsolatedOwnerEscapeBundle failed: ${formatLifecycleError(error)}`);
    }
  }
  return {
    capturedNamespaceCount: exportedNamespaces.length,
    serverReplicaDraftCount: serverReplicaDrafts.length,
    persisted,
    ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
  };
}

/** Deletes all enumerated namespaces with the physical storage handler and aggregates failures. */
export async function executePhysicalNamespacePurge(
  deleteFn: ((namespace: string) => Promise<void>) | undefined,
  namespaces: readonly string[],
): Promise<PurgeNamespacesOutcome> {
  if (namespaces.length === 0) {
    return { localCleared: true, retryRequired: false, failedNamespaces: [] };
  }
  if (!deleteFn) {
    return {
      localCleared: false,
      retryRequired: true,
      failedNamespaces: [...namespaces],
      localError: "No physical storage purge handler registered",
    };
  }
  const failedNamespaces: string[] = [];
  const errorParts: string[] = [];
  for (const ns of namespaces) {
    try {
      await deleteFn(ns);
    } catch (error) {
      failedNamespaces.push(ns);
      errorParts.push(`${ns}: ${formatLifecycleError(error)}`);
    }
  }
  const localCleared = failedNamespaces.length === 0;
  return {
    localCleared,
    retryRequired: !localCleared,
    failedNamespaces,
    ...(errorParts.length > 0 ? { localError: errorParts.join("; ") } : {}),
  };
}
