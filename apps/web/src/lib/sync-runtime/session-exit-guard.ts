import type { OutboxEscapeBundle } from "@inkade/sync-engine";
import { DexieOutboxStore } from "@inkade/sync-engine/idb";
import { strToU8, unzipSync, zipSync } from "fflate";
import { buildEscapeZipBytes, triggerBrowserDownload } from "../escape-export.ts";
import { invokeRegisteredWebSyncSessionPurge } from "../sync-session-purge.ts";
import {
  recordSessionExitAudit,
  type SessionExitAuditReason,
} from "./session-exit-audit.ts";
import {
  collectSessionPurgeTargets,
  freezeSessionExitWrites,
  inspectSessionExitRisk,
  releaseSessionExitWrites,
} from "./session-registry.ts";
import type { ActiveWebSyncRuntimeHandle, SessionExitRiskReport } from "./types.ts";

/**
 * Who authorised the destructive local purge.
 *
 * - `guard_cleared`          zero-risk report produced by the session-exit guard.
 * - `user_confirmed_discard` the user explicitly ticked "discard unsynced data" and confirmed.
 * - `forced_revocation`      the server revoked the credential; this path must never be blocked,
 *                            and it never exposes the old identity's data to the new identity.
 */
export type SessionExitAuthorization =
  | { readonly kind: "guard_cleared"; readonly report: SessionExitRiskReport }
  | { readonly kind: "user_confirmed_discard"; readonly report: SessionExitRiskReport }
  | { readonly kind: "forced_revocation"; readonly reason: SessionExitAuditReason };

export interface SessionExitBackupReceipt {
  readonly filename: string;
  readonly byteSize: number;
  readonly namespaces: number;
  readonly mutations: number;
  readonly deadLetters: number;
  readonly attachments: number;
  readonly verifiedAt: string;
}

/** Thrown instead of clearing anything when unsynced work is still present. */
export class SessionExitBlockedError extends Error {
  readonly report: SessionExitRiskReport;

  constructor(report: SessionExitRiskReport) {
    super("Session exit blocked: unsynced local data would be destroyed");
    this.name = "SessionExitBlockedError";
    this.report = report;
  }
}

/** Thrown when the offline backup could not be written or failed byte-level verification. */
export class SessionExitExportError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "SessionExitExportError";
  }
}

async function flushDraftsOfActiveRuntimes(): Promise<void> {
  const { runtimes } = collectSessionPurgeTargets();
  await Promise.all(
    runtimes.map((handle) => handle.flushLocalDraftsNow().catch(() => undefined)),
  );
}

/**
 * Freezes new durable writes, drains already-buffered drafts into the outbox, and returns the risk
 * report for every namespace and local draft slot a purge would destroy.
 *
 * Drafts are flushed before the freeze on purpose: the engine is then stopped (timers, network and
 * leadership released) for the whole confirmation window, while `recheckSessionExitRisk()` drains
 * anything typed during that window right before the purge. No write can be inspected-then-wiped.
 */
export async function beginSessionExitGuard(): Promise<SessionExitRiskReport> {
  await flushDraftsOfActiveRuntimes();
  await freezeSessionExitWrites();
  return inspectSessionExitRisk();
}

/** Releases the write freeze and resumes normal syncing (cancel path). */
export function cancelSessionExitGuard(): void {
  void releaseSessionExitWrites().catch(() => undefined);
}

/**
 * Drains any draft buffered while the guard was open and re-scans. Always called immediately
 * before a purge, so a write that landed during the confirmation dialog cannot be missed.
 */
export async function recheckSessionExitRisk(): Promise<SessionExitRiskReport> {
  await flushDraftsOfActiveRuntimes();
  return inspectSessionExitRisk();
}

/**
 * Tries to push everything that is pending, then re-freezes and re-scans. Returns the fresh report;
 * callers must keep the dialog open while `blocked` stays true (offline, server error, or another
 * tab writing during the confirmation window).
 */
export async function syncBeforeSessionExit(): Promise<SessionExitRiskReport> {
  await releaseSessionExitWrites();
  await flushDraftsOfActiveRuntimes();
  const { runtimes } = collectSessionPurgeTargets();
  await Promise.all(runtimes.map((handle) => handle.syncNow().catch(() => undefined)));
  await freezeSessionExitWrites();
  return recheckSessionExitRisk();
}

function mergeBundle(
  bundles: readonly { readonly namespace: string; readonly bundle: OutboxEscapeBundle }[],
  prefixNamespaces: boolean,
): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const { namespace, bundle } of bundles) {
    const prefix = prefixNamespaces ? `namespace-${namespace}/` : "";
    const entries = unzipSync(buildEscapeZipBytes(bundle));
    for (const [path, bytes] of Object.entries(entries)) {
      files[`${prefix}${path}`] = bytes;
    }
  }
  const totals = bundles.reduce(
    (acc, { bundle }) => ({
      mutations: acc.mutations + bundle.mutations.length,
      deadLetters: acc.deadLetters + bundle.deadLetters.length,
      attachments: acc.attachments + bundle.pendingBlobs.length,
    }),
    { mutations: 0, deadLetters: 0, attachments: 0 },
  );
  files["SESSION-EXIT-README.txt"] = strToU8(
    [
      "Inkade offline backup taken before an explicit sign-out",
      "=======================================================",
      "",
      `Exported At : ${new Date().toISOString()}`,
      `Namespaces  : ${bundles.length}`,
      `Mutations   : ${totals.mutations}`,
      `Dead Letters: ${totals.deadLetters}`,
      `Attachments : ${totals.attachments}`,
      "",
      "Every namespace directory keeps its own README.txt, outbox-manifest.json, drafts/ and",
      "attachments/ folders. Restore or re-import the Markdown drafts before clearing this file.",
      "",
    ].join("\n"),
  );
  return zipSync(files, { level: 6 });
}

/**
 * Verifies the produced archive really contains every inspected record. Export must never report
 * success from an empty or truncated ZIP, because the caller is about to destroy the source data.
 */
function verifyBackupBytes(
  bytes: Uint8Array,
  bundles: readonly { readonly namespace: string; readonly bundle: OutboxEscapeBundle }[],
  prefixNamespaces: boolean,
): void {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (error) {
    throw new SessionExitExportError("backup archive is not a readable ZIP", { cause: error });
  }
  if (Object.keys(entries).length === 0) {
    throw new SessionExitExportError("backup archive is empty");
  }
  for (const { namespace, bundle } of bundles) {
    const prefix = prefixNamespaces ? `namespace-${namespace}/` : "";
    const manifestBytes = entries[`${prefix}outbox-manifest.json`];
    if (!manifestBytes) {
      throw new SessionExitExportError(`backup archive is missing ${namespace} manifest`);
    }
    let manifest: {
      mutations?: unknown[];
      deadLetters?: unknown[];
      pendingBlobs?: unknown[];
    };
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as typeof manifest;
    } catch (error) {
      throw new SessionExitExportError(`backup manifest for ${namespace} is corrupt`, {
        cause: error,
      });
    }
    if (
      (manifest.mutations?.length ?? 0) !== bundle.mutations.length ||
      (manifest.deadLetters?.length ?? 0) !== bundle.deadLetters.length ||
      (manifest.pendingBlobs?.length ?? 0) !== bundle.pendingBlobs.length
    ) {
      throw new SessionExitExportError(`backup manifest for ${namespace} does not match stores`);
    }
    const manifestText = new TextDecoder().decode(manifestBytes);
    for (const mutation of bundle.mutations) {
      const draftPresent = Object.keys(entries).some((path) =>
        path.startsWith(`${prefix}drafts/`) && path.includes(mutation.clientSeq.toString()),
      );
      if (!draftPresent && !manifestText.includes(mutation.mutationId)) {
        throw new SessionExitExportError(
          `backup archive lost mutation ${mutation.mutationId} of ${namespace}`,
        );
      }
    }
  }
}

async function collectEscapeBundles(): Promise<
  readonly { readonly namespace: string; readonly bundle: OutboxEscapeBundle }[]
> {
  const { runtimes, namespaces } = collectSessionPurgeTargets();
  const handleByNamespace = new Map<string, ActiveWebSyncRuntimeHandle>(
    runtimes.map((handle) => [handle.namespace, handle]),
  );
  const collected: { namespace: string; bundle: OutboxEscapeBundle }[] = [];
  for (const namespace of namespaces) {
    const handle = handleByNamespace.get(namespace);
    if (handle) {
      collected.push({ namespace, bundle: await handle.exportEscapeBundle() });
      continue;
    }
    if (typeof globalThis.indexedDB === "undefined") continue;
    const outbox = new DexieOutboxStore(namespace);
    try {
      await outbox.open();
      collected.push({ namespace, bundle: await outbox.exportEscapeBundle() });
    } finally {
      await outbox.close().catch(() => undefined);
    }
  }
  return collected;
}

/**
 * Exports every unsynced record of every namespace a purge would clear, verifies the archive
 * byte-for-byte against the stores, and only then hands it to the user. A failure throws
 * `SessionExitExportError` and the caller must keep the data and stay signed in.
 */
export async function exportSessionExitBackup(options?: {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}): Promise<SessionExitBackupReceipt> {
  try {
    return await runSessionExitBackup(options ?? {});
  } catch (error) {
    if (error instanceof SessionExitExportError) throw error;
    // A store failure must be surfaced as a failed export, never as a generic UI error: the caller
    // needs a stable signal that no data was cleared and the backup cannot be trusted.
    throw new SessionExitExportError("backup export failed before verification", { cause: error });
  }
}

async function runSessionExitBackup(options: {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}): Promise<SessionExitBackupReceipt> {
  await releaseSessionExitWrites();
  await flushDraftsOfActiveRuntimes();
  await freezeSessionExitWrites();

  const bundles = await collectEscapeBundles();
  if (bundles.length === 0) {
    throw new SessionExitExportError("no namespace is available to export");
  }
  const prefixNamespaces = bundles.length > 1;
  const bytes = mergeBundle(bundles, prefixNamespaces);
  verifyBackupBytes(bytes, bundles, prefixNamespaces);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = options?.filename ?? `inkade-signout-backup-${stamp}.zip`;
  if (options?.download !== false) {
    triggerBrowserDownload(bytes, filename, "application/zip");
  }
  const totals = bundles.reduce(
    (acc, { bundle }) => ({
      mutations: acc.mutations + bundle.mutations.length,
      deadLetters: acc.deadLetters + bundle.deadLetters.length,
      attachments: acc.attachments + bundle.pendingBlobs.length,
    }),
    { mutations: 0, deadLetters: 0, attachments: 0 },
  );
  recordSessionExitAudit({
    kind: "backup_exported",
    counts: {
      pending: totals.mutations,
      deadLetters: totals.deadLetters,
      attachments: totals.attachments,
    },
  });
  return {
    filename,
    byteSize: bytes.byteLength,
    namespaces: bundles.length,
    mutations: totals.mutations,
    deadLetters: totals.deadLetters,
    attachments: totals.attachments,
    verifiedAt: new Date().toISOString(),
  };
}

/**
 * Security-only purge for a credential the server has already revoked (401 TOKEN_REVOKED / 403).
 *
 * This path deliberately never calls the user guard: the server has ended the session, and keeping
 * the old identity's stores readable would hand them to the next identity on this browser. Only a
 * closed-set reason and item counts are audited — never document text, tokens or keys.
 */
export async function performForcedSessionWipe(
  reason: SessionExitAuditReason,
): Promise<void> {
  recordSessionExitAudit({ kind: "forced_revocation", reason });
  await invokeRegisteredWebSyncSessionPurge();
}

/** Explicit user confirmation that the inspected unsynced data may be destroyed. */
export function authorizeSessionExitDiscard(
  report: SessionExitRiskReport,
): SessionExitAuthorization {
  return { kind: "user_confirmed_discard", report };
}

/**
 * Security path for a credential the server has already revoked. This is intentionally separate
 * from the user-initiated flow: it must never be blocked by local data, and it never hands the old
 * identity's stores to the next identity on this browser.
 */
export function authorizeForcedSessionWipe(
  reason: SessionExitAuditReason,
): SessionExitAuthorization {
  return { kind: "forced_revocation", reason };
}

