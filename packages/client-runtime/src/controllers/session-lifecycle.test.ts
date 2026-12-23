import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { AttachmentId, DocumentId, SpaceId, TaskId } from "@inkade/core";
import type { DeadLetterRecord, OutboxEscapeBundle, OutboxMutationRecord } from "@inkade/sync-engine";
import {
  isEligibleOwnerStandaloneDraft,
  SessionExitBlockedError,
  SessionExitExportError,
  SessionLifecycleController,
  SharedFenceWriteBlockedError,
  StaleSessionGenerationError,
  type ArchiveCodec,
  type IsolatedOwnerDraft,
  type NamespaceInspectionResult,
  type PersistedGenerationFence,
  type PlatformSessionAdapter,
  type RemoteRevocationResult,
  type RevocationDraftCandidate,
  type SessionIdentity,
  type SessionLifecycleAuditEvent,
  type SupplementalEscapeDraft,
  type SupplementalInspectionResult,
} from "./index.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

async function expectRejectsWith(
  promise: Promise<unknown>,
  matcher: string | (new (...args: never[]) => Error),
): Promise<void> {
  try {
    await promise;
    expect.unreachable("Expected promise to reject");
  } catch (error) {
    if (typeof matcher === "string") {
      expect(error instanceof Error ? error.message : String(error)).toContain(matcher);
    } else {
      expect(error).toBeInstanceOf(matcher);
    }
  }
}

function encodeBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    out += b1 === undefined ? "=" : alphabet[(triple >> 6) & 63];
    out += b2 === undefined ? "=" : alphabet[triple & 63];
  }
  return out;
}

function decodeBase64(encoded: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = encoded.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let offset = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    const c0 = alphabet.indexOf(encoded[i] ?? "A");
    const c1 = alphabet.indexOf(encoded[i + 1] ?? "A");
    const c2 = encoded[i + 2] === "=" ? 0 : alphabet.indexOf(encoded[i + 2] ?? "A");
    const c3 = encoded[i + 3] === "=" ? 0 : alphabet.indexOf(encoded[i + 3] ?? "A");
    if (offset < out.length) out[offset++] = (c0 << 2) | (c1 >> 4);
    if (offset < out.length) out[offset++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (offset < out.length) out[offset++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

function createMemoryArchiveCodec(): ArchiveCodec {
  return {
    zip(files) {
      const encoded: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) {
        encoded[k] = encodeBase64(v);
      }
      return textEncoder.encode(JSON.stringify(encoded));
    },
    unzip(bytes) {
      const parsed = JSON.parse(textDecoder.decode(bytes)) as Record<string, string>;
      const out: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = decodeBase64(v);
      }
      return out;
    },
  };
}

function makeDocUpsertMutation(mutationId: string, docId: string, title = "Note"): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "cli_1",
    clientSeq: 1,
    partitionKey: docId,
    dependsOn: [],
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    op: {
      op: "object.upsert",
      entityType: "document",
      entityId: docId as DocumentId,
      payload: {
        spaceId: "spc_1" as SpaceId,
        kind: "article",
        title,
        contentMarkdown: "Body text",
      },
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeProseDeadLetter(mutationId: string, docId: string): DeadLetterRecord {
  return {
    mutationId,
    clientId: "cli_1",
    clientSeq: 2,
    partitionKey: docId,
    dependsOn: [],
    errorCode: "CONFLICT",
    errorMessage: "Dead",
    failedAt: "2026-01-01T00:00:00.000Z",
    retryable: false,
    op: {
      op: "prose.patch",
      documentId: docId as DocumentId,
      baseVersion: 1,
      baseContentSha256: "a".repeat(64),
      referencedAttachmentIds: [],
      contentMarkdown: "Dead letter prose body",
    },
  };
}

const IDENTITY_A: SessionIdentity = {
  endpoint: "https://inkade.example",
  accountId: "acct_a",
  sessionId: "sess_a1",
  workspaceId: "ws_1",
  ownerKey: "owner_a",
};

const IDENTITY_B: SessionIdentity = {
  endpoint: "https://inkade.example",
  accountId: "acct_b",
  sessionId: "sess_b1",
  workspaceId: "ws_b",
  ownerKey: "owner_b",
};

interface MockHarnessOptions {
  readonly ephemeralIsolated?: boolean | undefined;
  readonly peerAckTimeoutMs?: number | undefined;
  readonly withoutCollectCandidates?: boolean | undefined;
  readonly withoutIsolateDrafts?: boolean | undefined;
}

function createPlatformHarness(opts: MockHarnessOptions = {}) {
  const callLog: string[] = [];
  const namespacesByIdentity = new Map<string, string[]>([
    ["acct_a", ["ns_a_1", "ns_a_2"]],
    ["acct_b", ["ns_b_1"]],
  ]);
  const inspections = new Map<string, NamespaceInspectionResult>([
    ["ns_a_1", { namespace: "ns_a_1", pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0 }],
    ["ns_a_2", { namespace: "ns_a_2", pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0 }],
    ["ns_b_1", { namespace: "ns_b_1", pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0 }],
  ]);
  const bundles = new Map<string, OutboxEscapeBundle>();
  let supplemental: SupplementalInspectionResult = { localDrafts: 0, createQueueItems: 0 };
  let supplementalDrafts: SupplementalEscapeDraft[] = [];
  let activeAccountKey = "acct_a";
  let persistedFence: PersistedGenerationFence | null = null;
  const isolatedDraftsByOwner = new Map<string, IsolatedOwnerDraft[]>();
  const deletedNamespaces: string[] = [];
  const clearedCredentials: SessionIdentity[] = [];
  const deliveredBackups: Array<{ readonly filename: string; readonly bytes: Uint8Array }> = [];
  const audits: SessionLifecycleAuditEvent[] = [];
  let pausedTransportCount = 0;
  const deniedScopes: unknown[] = [];
  const reconciledScopes: unknown[] = [];
  let revCandidates: RevocationDraftCandidate[] = [];

  const controls = {
    nowMs: 1_700_000_000_000,
    flushError: null as Error | null,
    listNamespacesError: null as Error | null,
    inspectErrorsFor: new Set<string>(),
    supplementalInspectError: null as Error | null,
    syncError: null as Error | null,
    persistFenceError: null as Error | null,
    broadcastDelayMs: 0,
    broadcastError: null as Error | null,
    deleteFailures: new Set<string>(),
    disableDeleteHandler: false,
    clearCredentialsError: null as Error | null,
    remoteResult: { status: "revoked" } as RemoteRevocationResult,
    remoteThrows: null as Error | null,
    collectCandidatesError: null as Error | null,
    isolateError: null as Error | null,
    tamperReadBackDropAll: false,
    deliverError: null as Error | null,
    archiveCodecOverride: null as ArchiveCodec | null,
    onBeforeFreeze: null as (() => void) | null,
  };

  const baseCodec = createMemoryArchiveCodec();
  const codecProxy: ArchiveCodec = {
    zip: (files) => (controls.archiveCodecOverride ?? baseCodec).zip(files),
    unzip: (bytes) => (controls.archiveCodecOverride ?? baseCodec).unzip(bytes),
  };

  const adapter: PlatformSessionAdapter = {
    ...(opts.ephemeralIsolated !== undefined ? { ephemeralIsolated: opts.ephemeralIsolated } : {}),
    ...(opts.peerAckTimeoutMs !== undefined ? { peerAckTimeoutMs: opts.peerAckTimeoutMs } : {}),
    now: () => controls.nowMs,
    archiveCodec: codecProxy,
    listNamespaces() {
      callLog.push("listNamespaces");
      if (controls.listNamespacesError) throw controls.listNamespacesError;
      return [...(namespacesByIdentity.get(activeAccountKey) ?? [])];
    },
    listNamespacesForIdentity(identity) {
      if (controls.listNamespacesError) throw controls.listNamespacesError;
      return [...(namespacesByIdentity.get(identity.accountId) ?? [])];
    },
    freezeWrites(gen) {
      controls.onBeforeFreeze?.();
      callLog.push(`freezeWrites:${gen}`);
    },
    releaseWrites(gen) {
      callLog.push(`releaseWrites:${gen}`);
    },
    flushAllDrafts() {
      callLog.push("flushAllDrafts");
      if (controls.flushError) return Promise.reject(controls.flushError);
      return Promise.resolve();
    },
    inspectNamespace(ns) {
      callLog.push(`inspectNamespace:${ns}`);
      if (controls.inspectErrorsFor.has(ns)) {
        return Promise.reject(new Error(`sqlite unreadable for ${ns}`));
      }
      return Promise.resolve(
        inspections.get(ns) ?? {
          namespace: ns,
          pending: 0,
          conflicts: 0,
          deadLetters: 0,
          attachments: 0,
          mergeReviews: 0,
        },
      );
    },
    inspectSupplementalDraftsAndCreateQueues() {
      callLog.push("inspectSupplemental");
      if (controls.supplementalInspectError) {
        return Promise.reject(controls.supplementalInspectError);
      }
      return Promise.resolve(supplemental);
    },
    syncActive() {
      callLog.push("syncActive");
      if (controls.syncError) return Promise.reject(controls.syncError);
      return Promise.resolve();
    },
    exportEscapeBundle(ns) {
      return Promise.resolve(
        bundles.get(ns) ?? {
          exportedAt: new Date(controls.nowMs).toISOString(),
          namespace: ns,
          mutations: [],
          deadLetters: [],
          pendingBlobs: [],
        },
      );
    },
    exportSupplementalEscapeDrafts() {
      return Promise.resolve(supplementalDrafts);
    },
    deliverBackup(bytes, filename) {
      if (controls.deliverError) return Promise.reject(controls.deliverError);
      deliveredBackups.push({ bytes, filename });
      return Promise.resolve();
    },
    revokeRemoteSession() {
      callLog.push("revokeRemoteSession");
      if (controls.remoteThrows) return Promise.reject(controls.remoteThrows);
      return Promise.resolve(controls.remoteResult);
    },
    clearCredentialsAndCaches(identity) {
      callLog.push(`clearCredentials:${identity.accountId}`);
      if (controls.clearCredentialsError) throw controls.clearCredentialsError;
      clearedCredentials.push(identity);
    },
    deleteNamespaceStoragePhysically(ns) {
      callLog.push(`deleteNamespace:${ns}`);
      if (controls.deleteFailures.has(ns)) {
        return Promise.reject(new Error(`disk busy deleting ${ns}`));
      }
      deletedNamespaces.push(ns);
      return Promise.resolve();
    },
    persistGenerationFence(fence) {
      callLog.push(`persistFence:${fence.generation}`);
      if (controls.persistFenceError) return Promise.reject(controls.persistFenceError);
      persistedFence = fence;
      return Promise.resolve();
    },
    readPersistedGenerationFence() {
      return Promise.resolve(persistedFence);
    },
    async broadcastGenerationFence(gen) {
      callLog.push(`broadcastFence:${gen}`);
      if (controls.broadcastDelayMs > 0) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, controls.broadcastDelayMs));
      }
      if (controls.broadcastError) throw controls.broadcastError;
    },
    ...(opts.withoutCollectCandidates
      ? {}
      : {
          collectRevocationDraftCandidates: () => {
            callLog.push("collectCandidates");
            if (controls.collectCandidatesError) return Promise.reject(controls.collectCandidatesError);
            return Promise.resolve(revCandidates);
          },
        }),
    ...(opts.withoutIsolateDrafts
      ? {}
      : {
          isolateOwnerPersonalDrafts: (input) => {
            callLog.push(`isolateDrafts:${input.ownerKey}:${input.drafts.length}`);
            if (controls.isolateError) return Promise.reject(controls.isolateError);
            isolatedDraftsByOwner.set(input.ownerKey, [...input.drafts]);
            return Promise.resolve();
          },
        }),
    readOwnerIsolatedDrafts(ownerKey) {
      if (controls.tamperReadBackDropAll) return Promise.resolve([]);
      return Promise.resolve(isolatedDraftsByOwner.get(ownerKey) ?? []);
    },
    pauseTransport() {
      pausedTransportCount += 1;
    },
    abortResourceOperation(scope) {
      deniedScopes.push(scope);
    },
    reconcileScopeAccess(scope) {
      reconciledScopes.push(scope);
    },
    recordClosedSetAudit(event) {
      audits.push(event);
    },
  };

  return {
    adapter,
    controls,
    callLog,
    namespacesByIdentity,
    inspections,
    bundles,
    isolatedDraftsByOwner,
    deletedNamespaces,
    clearedCredentials,
    deliveredBackups,
    audits,
    deniedScopes,
    reconciledScopes,
    setActiveAccountKey: (k: string) => {
      activeAccountKey = k;
    },
    setSupplemental: (s: SupplementalInspectionResult) => {
      supplemental = s;
    },
    setSupplementalDrafts: (d: SupplementalEscapeDraft[]) => {
      supplementalDrafts = d;
    },
    setRevCandidates: (c: RevocationDraftCandidate[]) => {
      revCandidates = c;
    },
    setPersistedFence: (f: PersistedGenerationFence | null) => {
      persistedFence = f;
    },
    getPausedTransportCount: () => pausedTransportCount,
    adapterWithoutDelete: (): PlatformSessionAdapter => {
      const { deleteNamespaceStoragePhysically: _omit, ...rest } = adapter;
      return rest;
    },
  };
}

describe("SessionLifecycleController — Voluntary Exit & Backup Safety (D1 + Task 1.0 + 1.1)", () => {
  test("freezes writes before draining/inspecting across namespaces+supplemental, and cancel only releases matching valid gen", async () => {
    const h = createPlatformHarness();
    h.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 2,
      conflicts: 1,
      deadLetters: 0,
      attachments: 1,
      mergeReviews: 0,
      blockedDependencies: 1,
    });
    h.setSupplemental({ localDrafts: 1, createQueueItems: 2 });

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const gen = ctrl.getGeneration();
    expect(ctrl.canWrite(gen)).toBe(true);

    const report = await ctrl.beginVoluntaryExit();
    expect(report.blocked).toBe(true);
    expect(report.totals).toEqual({
      pending: 2,
      conflicts: 1,
      deadLetters: 0,
      attachments: 1,
      mergeReviews: 0,
      blockedDependencies: 1,
      localDrafts: 1,
      createQueueItems: 2,
      inspectionErrors: 0,
      all: 8,
    });
    expect(ctrl.getSnapshot().phase).toBe("voluntary_exit_blocked");
    expect(ctrl.canWrite(gen)).toBe(false);
    expect(() => ctrl.assertWriteAllowed(gen)).toThrow(SharedFenceWriteBlockedError);

    // Freeze MUST precede flushAllDrafts & inspectNamespace
    const freezeIdx = h.callLog.indexOf(`freezeWrites:${gen}`);
    const flushIdx = h.callLog.indexOf("flushAllDrafts");
    const inspectIdx = h.callLog.indexOf("inspectNamespace:ns_a_1");
    expect(freezeIdx).toBeGreaterThanOrEqual(0);
    expect(flushIdx).toBeGreaterThan(freezeIdx);
    expect(inspectIdx).toBeGreaterThan(flushIdx);
    expect(h.audits.some((a) => a.kind === "exit_blocked")).toBe(true);

    // Stale generation cancel is rejected; matching generation releases cleanly
    expect(await ctrl.cancelVoluntaryExit(gen - 1)).toBe(false);
    expect(ctrl.canWrite(gen)).toBe(false);
    expect(await ctrl.cancelVoluntaryExit(gen)).toBe(true);
    expect(ctrl.canWrite(gen)).toBe(true);
    expect(ctrl.getSnapshot().phase).toBe("active");
    // Cancel when already unfrozen returns false
    expect(await ctrl.cancelVoluntaryExit(gen)).toBe(false);
  });

  test("inspection throw fail-closes even with user_confirmed_discard, and confirmation-window new write re-blocks", async () => {
    const h = createPlatformHarness();
    h.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 1,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const initialReport = await ctrl.beginVoluntaryExit();
    expect(initialReport.blocked).toBe(true);

    // Confirmation-window new write invalidates fingerprint -> re-blocks!
    h.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 2,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    await expectRejectsWith(
      ctrl.completeVoluntaryExit({ kind: "user_confirmed_discard", report: initialReport }),
      SessionExitBlockedError,
    );
    expect(h.deletedNamespaces).toEqual([]);

    // Inspection throw fail-closes EVEN if authorization says user_confirmed_discard
    h.controls.inspectErrorsFor.add("ns_a_2");
    const errReport = await ctrl.beginVoluntaryExit();
    expect(errReport.blocked).toBe(true);
    expect(errReport.failedNamespaces).toEqual(["ns_a_2"]);
    expect(errReport.totals.inspectionErrors).toBe(1);

    await expectRejectsWith(
      ctrl.completeVoluntaryExit({ kind: "user_confirmed_discard", report: errReport }),
      "store inspection failed",
    );
    expect(h.deletedNamespaces).toEqual([]);
  });

  test("syncBeforeExit unfreezes cleanly and re-freezes on failure; exportVerifiedBackup verifies bytes and backup !== consent", async () => {
    const h = createPlatformHarness();
    const mut1 = makeDocUpsertMutation("mut_1", "doc_1", "Doc One");
    const dl1 = makeProseDeadLetter("dl_1", "doc_2");
    h.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 1,
      conflicts: 0,
      deadLetters: 1,
      attachments: 1,
      mergeReviews: 0,
    });
    h.bundles.set("ns_a_1", {
      exportedAt: "2026-01-01T00:00:00.000Z",
      namespace: "ns_a_1",
      mutations: [mut1],
      deadLetters: [dl1],
      pendingBlobs: [
        {
          attachmentId: "att_1" as AttachmentId,
          documentId: "doc_1" as DocumentId,
          filename: "photo.png",
          mimeType: "image/png",
          byteSize: 3,
          sha256: "b".repeat(64),
          status: "pending_upload",
          createdAt: "2026-01-01T00:00:00.000Z",
          orphanedAt: null,
          base64: encodeBase64(new Uint8Array([1, 2, 3])),
        },
      ],
    });
    h.setSupplementalDrafts([
      { id: "draft_s1", title: "Scratch", contentMarkdown: "Hello world", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    await ctrl.beginVoluntaryExit();

    // Sync failure still re-freezes in finally and marks report blocked
    h.controls.syncError = new Error("network timeout");
    const syncFailedReport = await ctrl.syncBeforeExit();
    expect(syncFailedReport.blocked).toBe(true);
    expect(syncFailedReport.syncError).toContain("network timeout");
    expect(ctrl.getSnapshot().writesFrozen).toBe(true);

    // Verified backup succeeds across multi-namespace + supplemental drafts
    const receipt = await ctrl.exportVerifiedBackup();
    expect(receipt.namespaces).toBe(2);
    expect(receipt.mutations).toBe(1);
    expect(receipt.deadLetters).toBe(1);
    expect(receipt.attachments).toBe(1);
    expect(receipt.supplementalDrafts).toBe(1);
    expect(h.deliveredBackups).toHaveLength(1);
    expect(h.audits.some((a) => a.kind === "backup_exported")).toBe(true);

    // INVARIANT: backup !== consent! guard_cleared STILL blocks after backup export!
    const reportAfterBackup = ctrl.getSnapshot().lastRiskReport;
    expect(reportAfterBackup?.blocked).toBe(true);
    if (reportAfterBackup) {
      await expectRejectsWith(
        ctrl.completeVoluntaryExit({ kind: "guard_cleared", report: reportAfterBackup }),
        SessionExitBlockedError,
      );
    }

    // Corrupt unzip rejects backup export & never delivers
    const beforeCount = h.deliveredBackups.length;
    h.controls.archiveCodecOverride = {
      zip: (files) => createMemoryArchiveCodec().zip(files),
      unzip: () => ({
        "namespace-ns_a_1/outbox-manifest.json": textEncoder.encode(
          JSON.stringify({ mutations: [], deadLetters: [], pendingBlobs: [] }),
        ),
      }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup(), SessionExitExportError);
    expect(h.deliveredBackups).toHaveLength(beforeCount);
    h.controls.archiveCodecOverride = null;
  });

  test("completeVoluntaryExit signs out cleanly when cleared, or enters cleanup_failed when physical delete fails", async () => {
    const h = createPlatformHarness();
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const cleanReport = await ctrl.beginVoluntaryExit();
    expect(cleanReport.blocked).toBe(false);

    h.controls.remoteResult = { status: "offline_or_timeout", error: "offline" };
    const exitRes = await ctrl.completeVoluntaryExit({ kind: "guard_cleared", report: cleanReport });
    expect(exitRes.localCleared).toBe(true);
    expect(exitRes.retryRequired).toBe(false);
    expect(exitRes.remoteStatus).toBe("offline_or_timeout");
    expect(h.deletedNamespaces).toEqual(["ns_a_1", "ns_a_2"]);
    expect(h.clearedCredentials).toHaveLength(1);
    expect(ctrl.getSnapshot().phase).toBe("signed_out");
    const cleanFence = await h.adapter.readPersistedGenerationFence();
    expect(cleanFence?.generation).toBe(exitRes.generation);
    expect(cleanFence?.retryPending).toBe(false);
    expect(cleanFence?.quarantinedNamespaces).toEqual([]);
    expect(h.callLog).toContain(`broadcastFence:${exitRes.generation}`);

    // Another tab holding IDENTITY_A reconciles the persisted voluntary-exit fence and revokes immediately
    const peerCtrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const peerRec = await peerCtrl.reconcilePersistedFence();
    expect(peerRec.fenced).toBe(true);
    expect(peerRec.generation).toBe(exitRes.generation);
    expect(peerCtrl.getSnapshot().phase).toBe("revoked");
    expect(peerCtrl.canWrite(1)).toBe(false);

    // Bounded peerAckTimeoutMs protects completeVoluntaryExit from hanging when peer tabs stall
    const hBounded = createPlatformHarness({ peerAckTimeoutMs: 15 });
    hBounded.controls.broadcastDelayMs = 80;
    const ctrlBounded = new SessionLifecycleController({ adapter: hBounded.adapter, initialIdentity: IDENTITY_A });
    const boundedReport = await ctrlBounded.beginVoluntaryExit();
    const t0 = Date.now();
    const boundedExit = await ctrlBounded.completeVoluntaryExit({ kind: "guard_cleared", report: boundedReport });
    expect(boundedExit.localCleared).toBe(true);
    expect(Date.now() - t0).toBeLessThan(70);

    // Purge failure fail-closes with retryRequired: true, quarantined namespace, and persisted fence across restart
    const hFail = createPlatformHarness();
    hFail.controls.deleteFailures.add("ns_a_2");
    const ctrlFail = new SessionLifecycleController({ adapter: hFail.adapter, initialIdentity: IDENTITY_A });
    const r2 = await ctrlFail.beginVoluntaryExit();
    const failExit = await ctrlFail.completeVoluntaryExit({ kind: "guard_cleared", report: r2 });
    expect(failExit.localCleared).toBe(false);
    expect(failExit.retryRequired).toBe(true);
    expect(failExit.failedNamespaces).toEqual(["ns_a_2"]);
    expect(ctrlFail.getSnapshot().phase).toBe("cleanup_failed");
    expect(ctrlFail.getSnapshot().quarantinedNamespaces).toEqual(["ns_a_2"]);
    const failedFence = await hFail.adapter.readPersistedGenerationFence();
    expect(failedFence?.generation).toBe(failExit.generation);
    expect(failedFence?.retryPending).toBe(true);
    expect(failedFence?.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(failedFence?.localError).toContain("ns_a_2");

    // Cross-restart reconcilePersistedFence restores cleanup_failed + quarantinedNamespaces and completes retry
    const restartedAfterExit = new SessionLifecycleController({ adapter: hFail.adapter, initialIdentity: null });
    const recExit = await restartedAfterExit.reconcilePersistedFence();
    expect(recExit.fenced).toBe(true);
    expect(recExit.retryPending).toBe(true);
    expect(recExit.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(restartedAfterExit.getSnapshot().phase).toBe("cleanup_failed");
    expect(restartedAfterExit.canWrite(restartedAfterExit.getGeneration(), "ns_a_2")).toBe(false);
    hFail.controls.deleteFailures.clear();
    const retryExitRes = await restartedAfterExit.retryPendingRevocationWipe();
    expect(retryExitRes.localCleared).toBe(true);
    expect(retryExitRes.retryRequired).toBe(false);
    expect(restartedAfterExit.getSnapshot().quarantinedNamespaces).toEqual([]);

    // Non-ephemeral persistGenerationFence failure + broadcast error during completeVoluntaryExit fail closed
    const hFenceErr = createPlatformHarness({ ephemeralIsolated: false });
    hFenceErr.controls.persistFenceError = new Error("quota full");
    hFenceErr.controls.broadcastError = new Error("channel dead");
    const ctrlFenceErr = new SessionLifecycleController({ adapter: hFenceErr.adapter, initialIdentity: IDENTITY_A });
    const rFenceErr = await ctrlFenceErr.beginVoluntaryExit();
    const fenceErrExit = await ctrlFenceErr.completeVoluntaryExit({ kind: "guard_cleared", report: rFenceErr });
    expect(fenceErrExit.localCleared).toBe(false);
    expect(fenceErrExit.retryRequired).toBe(true);
    expect(fenceErrExit.localError).toContain("persistGenerationFence failed");
    expect(fenceErrExit.localError).toContain("broadcastGenerationFence failed");
    expect(ctrlFenceErr.getSnapshot().sharedWritesBlocked).toBe(true);
    expect(ctrlFenceErr.getSnapshot().phase).toBe("cleanup_failed");
  });
});

describe("SessionLifecycleController — Workspace/Account Switch & D1 Auth Event Matrix", () => {
  test("switchWorkspace advances generation atomically, rolls back on verification/stale failure, and blocks old generation", async () => {
    const h = createPlatformHarness();
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const g1 = ctrl.getGeneration();

    const invalidTarget = await ctrl.switchWorkspace({
      targetWorkspaceId: "   ",
      verifyWorkspace: () => Promise.resolve(IDENTITY_A),
    });
    expect(invalidTarget.switched).toBe(false);
    expect(invalidTarget.reason).toBe("invalid_target");
    expect(ctrl.getGeneration()).toBe(g1);

    const staleSwitch = await ctrl.switchWorkspace({
      targetWorkspaceId: "ws_2",
      expectedGeneration: g1 + 99,
      verifyWorkspace: () => Promise.resolve(IDENTITY_A),
    });
    expect(staleSwitch.reason).toBe("stale_generation");

    const failedVerify = await ctrl.switchWorkspace({
      targetWorkspaceId: "ws_2",
      verifyWorkspace: () => Promise.reject(new Error("forbidden workspace")),
    });
    expect(failedVerify.reason).toBe("verification_failed");
    expect(ctrl.getGeneration()).toBe(g1);

    const ok = await ctrl.switchWorkspace({
      targetWorkspaceId: "ws_2",
      expectedGeneration: g1,
      verifyWorkspace: (ws) => Promise.resolve({ ...IDENTITY_A, workspaceId: ws }),
    });
    expect(ok.switched).toBe(true);
    expect(ok.generation).toBe(g1 + 1);
    expect(ok.identity?.workspaceId).toBe("ws_2");
    expect(ctrl.canWrite(g1)).toBe(false);
    expect(() => ctrl.assertWriteAllowed(g1)).toThrow(StaleSessionGenerationError);
    expect(ctrl.canWrite(ok.generation)).toBe(true);
  });

  test("switchAccount preserves other account storage, defers blocked purge, and blocks delayed old-identity events", async () => {
    const h = createPlatformHarness();
    h.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 3,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const gA = ctrl.getGeneration();

    const switched = await ctrl.switchAccount({
      nextIdentity: IDENTITY_B,
      purgePreviousNamespaces: true,
      verifyAccount: (id) => Promise.resolve(id),
    });
    expect(switched.switched).toBe(true);
    expect(switched.previousPurgeStatus).toBe("deferred_blocked");
    expect(h.deletedNamespaces).toEqual([]);
    expect(h.clearedCredentials.map((c) => c.accountId)).toEqual(["acct_a"]);
    expect(ctrl.getSnapshot().identity?.accountId).toBe("acct_b");

    // Delayed revocation referencing old account A + old generation is ignored!
    const delayedOld = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      generation: gA,
      identity: IDENTITY_A,
    });
    expect(delayedOld.handled).toBe(false);
    expect(delayedOld.action).toBe("ignored");
    expect(delayedOld.ignoredReason).toBe("stale_generation");
    expect(h.deletedNamespaces).toEqual([]);
  });

  test("plain 401 session_expired and single-resource 403 NEVER wipe local storage or credentials", async () => {
    const h = createPlatformHarness();
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const g1 = ctrl.getGeneration();

    // 1. Single-resource 403 aborts operation + reconciles scope ONLY
    const r403 = await ctrl.handleAuthEvent({
      kind: "resource_forbidden",
      status: 403,
      code: "SPACE_FORBIDDEN",
      resourceType: "space",
      resourceId: "spc_restricted",
      spaceId: "spc_restricted",
      generation: g1,
      identity: IDENTITY_A,
    });
    expect(r403.handled).toBe(true);
    expect(r403.action).toBe("resource_denied");
    expect(r403.localCleared).toBe(false);
    expect(r403.preservedLocalWork).toBe(true);
    expect(h.deniedScopes).toHaveLength(1);
    expect(h.reconciledScopes).toHaveLength(1);
    expect(h.deletedNamespaces).toEqual([]);
    expect(h.clearedCredentials).toEqual([]);
    expect(ctrl.getSnapshot().phase).toBe("active");

    // 2. Plain 401 (and generic token_revoked shape with non-revocation code UNAUTHORIZED)
    const r401 = await ctrl.handleAuthEvent({
      kind: "session_expired",
      status: 401,
      code: "SESSION_EXPIRED",
      generation: g1,
      identity: IDENTITY_A,
    });
    expect(r401.action).toBe("paused_session_expired");
    expect(r401.preservedLocalWork).toBe(true);
    expect(r401.localCleared).toBe(false);
    expect(h.getPausedTransportCount()).toBe(1);
    expect(h.deletedNamespaces).toEqual([]);
    expect(h.clearedCredentials).toEqual([]);
    expect(ctrl.getSnapshot().phase).toBe("paused_session_expired");

    const r401Generic = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      status: 401,
      code: "UNAUTHORIZED",
      generation: g1,
      identity: IDENTITY_A,
    });
    expect(r401Generic.action).toBe("paused_session_expired");
    expect(h.deletedNamespaces).toEqual([]);
  });

  test("explicit revocation fences, isolates ONLY current owner's standalone drafts (Task 1.3), and enforces restart retry on purge failure", async () => {
    const h = createPlatformHarness({ peerAckTimeoutMs: 25 });
    h.controls.broadcastDelayMs = 80; // forces bounded peer timeout
    h.setRevCandidates([
      // Eligible: strict local standalone owned by acct_a's ownerKey
      {
        id: "draft_standalone_ok",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "Personal Offline Note",
        contentMarkdown: "Keep this safely isolated",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      // Rejected: edited copy of restricted server document
      {
        id: "draft_server_edit",
        ownerKey: "owner_a",
        origin: "server_replica_edit",
        derivedFromServerReplica: true,
        serverEntityId: "doc_srv_1",
        baseVersion: 4,
        title: "Restricted Server Doc Edit",
        contentMarkdown: "Confidential workspace data",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      // Rejected: cached attachment / credentials / different owner
      {
        id: "draft_att",
        ownerKey: "owner_a",
        origin: "cached_attachment",
        derivedFromServerReplica: false,
        containsAttachments: true,
        title: "Cached Blob",
        contentMarkdown: "Binary",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "draft_cred",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        containsCredentials: true,
        title: "Leaked Token",
        contentMarkdown: "ink_secret",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "draft_other_owner",
        ownerKey: "owner_b",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "Owner B Note",
        contentMarkdown: "Other owner",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const g1 = ctrl.getGeneration();

    // Mismatched identity revocation is ignored
    const mismatch = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      generation: g1,
      identity: { endpoint: IDENTITY_A.endpoint, accountId: IDENTITY_A.accountId, sessionId: "wrong_sess" },
    });
    expect(mismatch.action).toBe("ignored");
    expect(mismatch.ignoredReason).toBe("identity_mismatch");

    // Partial failure: ns_a_2 delete fails -> cleanup_failed + retryPending persisted fence!
    h.controls.deleteFailures.add("ns_a_2");
    const outcome = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      reason: "token_revoked",
      generation: g1,
      identity: {
        endpoint: IDENTITY_A.endpoint,
        accountId: IDENTITY_A.accountId,
        sessionId: IDENTITY_A.sessionId,
      },
      coldStart: true,
    });

    expect(outcome.handled).toBe(true);
    expect(outcome.action).toBe("token_revoked_cleanup_failed");
    expect(outcome.peerAckTimedOut).toBe(true);
    expect(outcome.localCleared).toBe(false);
    expect(outcome.retryRequired).toBe(true);
    expect(outcome.failedNamespaces).toEqual(["ns_a_2"]);
    expect(h.deletedNamespaces).toEqual(["ns_a_1"]); // ns_a_1 was deleted
    expect(h.clearedCredentials).toHaveLength(1); // credentials STILL cleared in finally

    // Task 1.3 isolation proof: ONLY owner_a's pure standalone draft survived!
    expect(outcome.isolatedDraftCount).toBe(1);
    expect(outcome.isolatedDraftsVerified).toBe(true);
    expect(outcome.isolatedDraftIds).toEqual(["draft_standalone_ok"]);
    expect(outcome.rejectedCandidateCount).toBe(4);
    expect(await ctrl.listIsolatedPersonalDrafts("owner_b")).toEqual([]);
    const ownerADrafts = await ctrl.listIsolatedPersonalDrafts("owner_a");
    expect(ownerADrafts.map((d) => d.id)).toEqual(["draft_standalone_ok"]);

    // Export isolated personal drafts ZIP & verify roundtrip
    const isoReceipt = await ctrl.exportIsolatedPersonalDraftsZip("owner_a", { deliver: true });
    expect(isoReceipt.draftCount).toBe(1);
    await expectRejectsWith(ctrl.exportIsolatedPersonalDraftsZip("owner_b"), SessionExitExportError);

    // Cold-start controller reconciles persisted fence & retries pending ns_a_2 wipe cleanly
    const restarted = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const rec = await restarted.reconcilePersistedFence();
    expect(rec.fenced).toBe(true);
    expect(rec.retryPending).toBe(true);
    expect(rec.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(restarted.canWrite(restarted.getGeneration(), "ns_a_2")).toBe(false);

    h.controls.deleteFailures.clear();
    const retryRes = await restarted.retryPendingRevocationWipe();
    expect(retryRes.localCleared).toBe(true);
    expect(retryRes.retryRequired).toBe(false);
    expect(restarted.getSnapshot().phase).toBe("revoked");
    expect(restarted.getSnapshot().quarantinedNamespaces).toEqual([]);
  });

  test("fail-closes when shared storage fence unavailable (unless ephemeralIsolated), or delete handler missing, or isolation read-back fails", async () => {
    const h = createPlatformHarness({ ephemeralIsolated: false });
    h.controls.persistFenceError = new Error("indexeddb unavailable");
    const ctrl = new SessionLifecycleController({
      adapter: h.adapterWithoutDelete(),
      initialIdentity: IDENTITY_A,
    });
    const out = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "SESSION_REVOKED",
      generation: ctrl.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(out.localCleared).toBe(false);
    expect(out.retryRequired).toBe(true);
    expect(out.localError).toContain("persistGenerationFence failed");
    expect(out.localError).toContain("No physical storage purge handler registered");
    expect(ctrl.getSnapshot().sharedWritesBlocked).toBe(true);
    expect(ctrl.canWrite(ctrl.getGeneration())).toBe(false);
    expect(h.clearedCredentials).toHaveLength(1);

    // ephemeralIsolated: true permits memory-only fence and succeeds wipe
    const hEph = createPlatformHarness({ ephemeralIsolated: true });
    hEph.controls.persistFenceError = new Error("no disk");
    hEph.setRevCandidates([
      {
        id: "draft_standalone_1",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "T",
        contentMarkdown: "C",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    hEph.controls.tamperReadBackDropAll = true;
    const ctrlEph = new SessionLifecycleController({ adapter: hEph.adapter, initialIdentity: IDENTITY_A });
    const ephOut = await ctrlEph.handleAuthEvent({
      kind: "token_revoked",
      code: "AUTH_REVOKED",
      generation: ctrlEph.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(ephOut.localCleared).toBe(true);
    expect(ephOut.isolatedDraftsVerified).toBe(false);
    expect(ephOut.isolationError).toContain("read-back verification");
  });

  test("pure provenance gate and i18n authRevokedDesc contract alignment", async () => {
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "ok",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: null,
          baseVersion: 0,
          title: "Standalone",
          contentMarkdown: "Safe",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "owner_a",
      ),
    ).toBe(true);
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "srv",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: "doc_1",
          title: "S",
          contentMarkdown: "C",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "owner_a",
      ),
    ).toBe(false);

    const zhSyncText = await Bun.file(
      resolve(import.meta.dir, "../../../i18n/src/locales/zh-CN/sync.ts"),
    ).text();
    const enSyncText = await Bun.file(
      resolve(import.meta.dir, "../../../i18n/src/locales/en-US/sync.ts"),
    ).text();
    expect(zhSyncText).toContain("authRevokedDesc");
    expect(zhSyncText).toContain("本地只读副本与附件缓存已清空；未推送草稿已隔离保存，可立即导出逃生包");
    expect(enSyncText).toContain("authRevokedDesc");
    expect(enSyncText).toContain("local read-only replicas and cached attachments were cleared");
    expect(enSyncText).toContain("isolated for escape export");
  });

  test("covers base64 padding, filename collisions, single-ns & corrupt manifest edge cases, and zip verification invariants", async () => {
    const h = createPlatformHarness();
    h.namespacesByIdentity.set("acct_a", ["ns_single"]);
    h.inspections.set("ns_single", {
      namespace: "ns_single",
      pending: 2,
      conflicts: 0,
      deadLetters: 2,
      attachments: 2,
      mergeReviews: 0,
    });
    const mutA = makeDocUpsertMutation("mut_a", "doc_dup", "   ");
    const mutB: OutboxMutationRecord = {
      ...makeDocUpsertMutation("mut_b", "doc_dup"),
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: "doc_dup" as DocumentId,
        payload: { spaceId: "spc_1" as SpaceId, kind: "article", title: "", contentMarkdown: "Second" },
      },
    };
    const dlA: DeadLetterRecord = {
      ...makeProseDeadLetter("dl_a", "doc_dl"),
      clientSeq: 5,
      op: {
        op: "prose.patch",
        documentId: "doc_dl" as DocumentId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentBlobSha256: "b".repeat(64),
      },
    };
    const dlB: DeadLetterRecord = {
      ...makeProseDeadLetter("dl_b", "doc_dl"),
      clientSeq: 5,
      op: {
        op: "prose.patch",
        documentId: "doc_dl" as DocumentId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentMarkdown: "dl body",
      },
    };
    h.bundles.set("ns_single", {
      exportedAt: "2026-01-01T00:00:00.000Z",
      namespace: "ns_single",
      mutations: [mutA, mutB],
      deadLetters: [dlA, dlB],
      pendingBlobs: [
        {
          attachmentId: "att_same" as AttachmentId,
          documentId: null,
          filename: "   ",
          mimeType: "application/octet-stream",
          byteSize: 4,
          sha256: "c".repeat(64),
          status: "pending_upload",
          createdAt: "2026-01-01T00:00:00.000Z",
          orphanedAt: null,
          base64: encodeBase64(new Uint8Array([10, 20, 30, 40])), // length 4 -> "==" padding
        },
        {
          attachmentId: "att_same" as AttachmentId,
          documentId: null,
          filename: "   ",
          mimeType: "application/octet-stream",
          byteSize: 0,
          sha256: "d".repeat(64),
          status: "pending_upload",
          createdAt: "2026-01-01T00:00:00.000Z",
          orphanedAt: null,
          base64: "",
        },
      ],
    });

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const receipt = await ctrl.exportVerifiedBackup({ deliver: false, filename: "custom.zip" });
    expect(receipt.filename).toBe("custom.zip");
    expect(receipt.namespaces).toBe(1);
    expect(h.deliveredBackups).toHaveLength(0);

    // Decoded attachments preserve 4-byte padded & empty payloads + deduplicated -2 filenames
    const rawZip = createMemoryArchiveCodec();
    h.controls.archiveCodecOverride = {
      zip(files) {
        const bytes = rawZip.zip(files);
        const filesBack = rawZip.unzip(bytes);
        expect(filesBack["drafts/1-doc_dup.md"]).toBeDefined();
        expect(filesBack["drafts/1-doc_dup-2.md"]).toBeDefined();
        expect(filesBack["attachments/att_same-attachment.bin"]).toEqual(new Uint8Array([10, 20, 30, 40]));
        expect(filesBack["attachments/att_same-attachment.bin-2"]).toEqual(new Uint8Array(0));
        return bytes;
      },
      unzip: (bytes) => rawZip.unzip(bytes),
    };
    await ctrl.exportVerifiedBackup({ deliver: false });

    // Reject empty archive
    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: () => ({}),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "empty");

    // Reject corrupt JSON & array JSON in manifest
    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: () => ({ "outbox-manifest.json": textEncoder.encode("{bad") }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "corrupt");

    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: () => ({ "outbox-manifest.json": textEncoder.encode("[]") }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "invalid");

    // Reject missing/swapped mutation ID & lost draft/attachment files even when manifest counts match
    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const entries = { ...rawZip.unzip(bytes) };
        entries["outbox-manifest.json"] = textEncoder.encode(
          JSON.stringify({
            mutations: [{ mutationId: "wrong_id" }, { mutationId: "mut_b" }],
            deadLetters: [{ mutationId: "dl_a" }, { mutationId: "dl_b" }],
            pendingBlobs: [{ attachmentId: "att_same" }, { attachmentId: "att_same" }],
          }),
        );
        return entries;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost mutation mut_a");

    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const entries = { ...rawZip.unzip(bytes) };
        delete entries["drafts/1-doc_dup.md"];
        return entries;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost draft markdown");

    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const entries = { ...rawZip.unzip(bytes) };
        delete entries["attachments/att_same-attachment.bin"];
        return entries;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost attachment payloads");

    // Non-SessionExitExportError failure (deliver throws) wraps cleanly
    h.controls.archiveCodecOverride = null;
    h.controls.deliverError = new Error("disk full");
    await expectRejectsWith(ctrl.exportVerifiedBackup(), SessionExitExportError);
    h.controls.deliverError = null;

    // Empty namespaces + supplemental throws SessionExitExportError
    h.namespacesByIdentity.set("acct_a", []);
    h.setSupplementalDrafts([]);
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "No namespace or local draft");

    // Supplemental-only backup + lost supplemental file detection
    h.setSupplementalDrafts([
      { id: "sup_1", title: "LocalOnly", contentMarkdown: "Data", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    await ctrl.exportVerifiedBackup({ deliver: false });
    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const entries = { ...rawZip.unzip(bytes) };
        delete entries["drafts/local-sup_1.md"];
        return entries;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost supplemental draft markdown");
  });

  test("covers auth/fence/switch/isolation edge branches, concurrent races, and error paths", async () => {
    const h = createPlatformHarness();
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: null });

    // No active session rejects auth events + assertWriteAllowed throws on stale/quarantined/revoked/signed_out
    const noSess = await ctrl.handleAuthEvent({
      kind: "session_expired",
      status: 401,
      identity: IDENTITY_A,
    });
    expect(noSess.ignoredReason).toBe("no_active_session");

    // Partial identity mismatch on session_expired/resource_forbidden (endpoint & accountId)
    ctrl.setActiveIdentity(IDENTITY_A);
    const epMismatch = await ctrl.handleAuthEvent({
      kind: "resource_forbidden",
      status: 403,
      identity: { endpoint: "https://other.example" },
    });
    expect(epMismatch.ignoredReason).toBe("identity_mismatch");
    const acctMismatch = await ctrl.handleAuthEvent({
      kind: "session_expired",
      status: 401,
      identity: { accountId: "acct_other" },
    });
    expect(acctMismatch.ignoredReason).toBe("identity_mismatch");
    const incompleteToken = await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      generation: ctrl.getGeneration(),
      identity: { endpoint: IDENTITY_A.endpoint, accountId: "", sessionId: IDENTITY_A.sessionId },
    });
    expect(incompleteToken.ignoredReason).toBe("identity_mismatch");

    // reconcilePersistedFence returns empty when null, and handles matched-current non-retry fence
    expect((await ctrl.reconcilePersistedFence()).fenced).toBe(false);
    h.setPersistedFence({
      generation: 5,
      endpoint: IDENTITY_A.endpoint,
      accountId: IDENTITY_A.accountId,
      sessionId: IDENTITY_A.sessionId,
      ownerKey: IDENTITY_A.ownerKey,
      reason: "permission_revoked",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-01-01T00:00:00.000Z",
    });
    const recMatched = await ctrl.reconcilePersistedFence();
    expect(recMatched.fenced).toBe(true);
    expect(ctrl.getGeneration()).toBe(5);
    expect(ctrl.getSnapshot().phase).toBe("revoked");
    expect(() => ctrl.assertWriteAllowed(5)).toThrow(SharedFenceWriteBlockedError);
    expect(await ctrl.cancelVoluntaryExit(5)).toBe(false);
    await expectRejectsWith(ctrl.beginVoluntaryExit(), SharedFenceWriteBlockedError);
    await expectRejectsWith(ctrl.syncBeforeExit(), SharedFenceWriteBlockedError);
    expect((await ctrl.switchWorkspace({ targetWorkspaceId: "ws_2", verifyWorkspace: () => Promise.resolve(IDENTITY_A) })).reason).toBe("revoked");
    expect((await ctrl.switchAccount({ nextIdentity: IDENTITY_B })).reason).toBe("revoked");

    // Reset controller for concurrent switch & voluntary edge tests
    const h2 = createPlatformHarness();
    const ctrl2 = new SessionLifecycleController({ adapter: h2.adapter, initialIdentity: IDENTITY_A });

    // Stale authorization generation + remote revoke throws + credential clear throws
    const clearReport = await ctrl2.beginVoluntaryExit();
    await expectRejectsWith(
      ctrl2.completeVoluntaryExit({ kind: "guard_cleared", report: clearReport, generation: 999 }),
      StaleSessionGenerationError,
    );
    h2.controls.flushError = new Error("flush fail");
    const inspErr = await ctrl2.beginVoluntaryExit();
    expect(inspErr.inspectionErrorMessages?.[0]).toContain("flushAllDrafts failed");
    h2.controls.flushError = null;
    h2.controls.listNamespacesError = new Error("list fail");
    const listErr = await ctrl2.beginVoluntaryExit();
    expect(listErr.inspectionErrorMessages?.[0]).toContain("listNamespaces failed");
    h2.controls.listNamespacesError = null;
    h2.controls.supplementalInspectError = new Error("sup fail");
    const supErr = await ctrl2.beginVoluntaryExit();
    expect(supErr.inspectionErrorMessages?.[0]).toContain("inspectSupplemental failed");
    h2.controls.supplementalInspectError = null;

    // syncBeforeExit generation race during sync
    await expectRejectsWith(
      (async () => {
        Object.assign(h2.adapter, {
          syncActive: async () => {
            await ctrl2.switchWorkspace({
              targetWorkspaceId: "ws_race",
              verifyWorkspace: (w) => Promise.resolve({ ...IDENTITY_A, workspaceId: w }),
            });
          },
        });
        await ctrl2.syncBeforeExit();
      })(),
      StaleSessionGenerationError,
    );

    // switchWorkspace concurrent identity change (workspaceId change triggers isExactSameIdentityState false) & null verify
    const ctrl3 = new SessionLifecycleController({ adapter: createPlatformHarness().adapter, initialIdentity: IDENTITY_A });
    const swNull = await ctrl3.switchWorkspace({
      targetWorkspaceId: "ws_x",
      verifyWorkspace: () => Promise.resolve(null),
    });
    expect(swNull.reason).toBe("verification_failed");
    const swConcurrentWs = await ctrl3.switchWorkspace({
      targetWorkspaceId: "ws_x",
      verifyWorkspace: (ws) => {
        ctrl3.setActiveIdentity({ ...IDENTITY_A, workspaceId: "ws_concurrent" });
        return Promise.resolve({ ...IDENTITY_A, workspaceId: ws });
      },
    });
    expect(swConcurrentWs.reason).toBe("stale_generation");

    // switchAccount: verifyAccount reject, verifyAccount null, purge cleared A, purge failed A
    const accReject = await ctrl3.switchAccount({
      nextIdentity: IDENTITY_B,
      verifyAccount: () => Promise.reject(new Error("403 banned")),
    });
    expect(accReject.reason).toBe("verification_failed");
    const accNull = await ctrl3.switchAccount({
      nextIdentity: IDENTITY_B,
      verifyAccount: () => Promise.resolve(null),
    });
    expect(accNull.reason).toBe("verification_failed");

    const hPurge = createPlatformHarness({ peerAckTimeoutMs: 20 });
    hPurge.controls.broadcastDelayMs = 80;
    const ctrlPurge = new SessionLifecycleController({ adapter: hPurge.adapter, initialIdentity: IDENTITY_A });
    const purgedSwitch = await ctrlPurge.switchAccount({
      nextIdentity: IDENTITY_B,
      purgePreviousNamespaces: true,
    });
    expect(purgedSwitch.previousPurgeStatus).toBe("purged");
    expect(hPurge.deletedNamespaces).toEqual(["ns_a_1", "ns_a_2"]);
    expect(hPurge.callLog).toContain(`persistFence:${purgedSwitch.generation}`);
    expect(hPurge.callLog).toContain(`broadcastFence:${purgedSwitch.generation}`);
    const switchFence = await hPurge.adapter.readPersistedGenerationFence();
    expect(switchFence?.generation).toBe(purgedSwitch.generation);
    expect(switchFence?.reason).toBe("identity_switch");
    expect(switchFence?.retryPending).toBe(false);
    expect(switchFence?.quarantinedNamespaces).toEqual([]);
    expect(switchFence?.accountId).toBe(IDENTITY_A.accountId);

    // switchAccount purge_failed quarantines failed namespaces, persists retryPending fence, and recovers on restart
    const hSwitchFail = createPlatformHarness();
    hSwitchFail.controls.deleteFailures.add("ns_a_2");
    const ctrlSwitchFail = new SessionLifecycleController({ adapter: hSwitchFail.adapter, initialIdentity: IDENTITY_A });
    const failedSwitch = await ctrlSwitchFail.switchAccount({
      nextIdentity: IDENTITY_B,
      purgePreviousNamespaces: true,
    });
    expect(failedSwitch.switched).toBe(true);
    expect(failedSwitch.previousPurgeStatus).toBe("purge_failed");
    expect(failedSwitch.error).toContain("ns_a_2");
    expect(ctrlSwitchFail.getSnapshot().quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(ctrlSwitchFail.getSnapshot().retryRequired).toBe(true);
    expect(ctrlSwitchFail.canWrite(failedSwitch.generation, "ns_a_2")).toBe(false);
    expect(ctrlSwitchFail.canWrite(failedSwitch.generation, "ns_b_1")).toBe(true);
    await expectRejectsWith(
      Promise.resolve().then(() => ctrlSwitchFail.assertWriteAllowed(failedSwitch.generation, "ns_a_2")),
      SharedFenceWriteBlockedError,
    );
    const failedSwitchFence = await hSwitchFail.adapter.readPersistedGenerationFence();
    expect(failedSwitchFence?.generation).toBe(failedSwitch.generation);
    expect(failedSwitchFence?.reason).toBe("identity_switch");
    expect(failedSwitchFence?.retryPending).toBe(true);
    expect(failedSwitchFence?.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(failedSwitchFence?.localError).toContain("ns_a_2");

    const switchBoot = new SessionLifecycleController({ adapter: hSwitchFail.adapter, initialIdentity: IDENTITY_B });
    const switchBootRec = await switchBoot.reconcilePersistedFence();
    expect(switchBootRec.retryPending).toBe(true);
    expect(switchBootRec.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(switchBoot.getSnapshot().phase).toBe("active");
    expect(switchBoot.canWrite(switchBoot.getGeneration(), "ns_a_2")).toBe(false);
    expect(switchBoot.canWrite(switchBoot.getGeneration(), "ns_b_1")).toBe(true);
    hSwitchFail.controls.deleteFailures.clear();
    const switchRetryRes = await switchBoot.retryPendingRevocationWipe();
    expect(switchRetryRes.localCleared).toBe(true);
    expect(switchBoot.getSnapshot().phase).toBe("active");
    expect(switchBoot.getSnapshot().quarantinedNamespaces).toEqual([]);
    expect(switchBoot.canWrite(switchBoot.getGeneration(), "ns_b_1")).toBe(true);

    // switchAccount persistGenerationFence failure blocks shared writes on non-ephemeral storage
    const hSwFenceErr = createPlatformHarness({ ephemeralIsolated: false });
    hSwFenceErr.controls.persistFenceError = new Error("storage locked");
    hSwFenceErr.controls.broadcastError = new Error("bc fail");
    const ctrlSwErr = new SessionLifecycleController({ adapter: hSwFenceErr.adapter, initialIdentity: IDENTITY_A });
    const swErrRes = await ctrlSwErr.switchAccount({ nextIdentity: IDENTITY_B });
    expect(swErrRes.switched).toBe(true);
    expect(swErrRes.error).toContain("persistGenerationFence failed");
    expect(swErrRes.error).toContain("broadcastGenerationFence failed");
    expect(ctrlSwErr.getSnapshot().sharedWritesBlocked).toBe(true);
    expect(ctrlSwErr.canWrite(swErrRes.generation, "ns_b_1")).toBe(false);

    // Execute revocation with no collectRevocationDraftCandidates / isolateOwnerPersonalDrafts missing / errors
    const hMinimal = createPlatformHarness({
      withoutCollectCandidates: true,
      withoutIsolateDrafts: true,
    });
    const ctrlMin = new SessionLifecycleController({ adapter: hMinimal.adapter, initialIdentity: IDENTITY_A });
    const minOut = await ctrlMin.handleAuthEvent({
      kind: "token_revoked",
      code: "REVOKED",
      generation: ctrlMin.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(minOut.localCleared).toBe(true);
    expect(minOut.isolatedDraftsVerified).toBe(true);

    // isolateOwnerPersonalDrafts missing when eligible draft exists + broadcast throws + creds throw + audit throws
    const hErrs = createPlatformHarness({ withoutIsolateDrafts: true });
    hErrs.setRevCandidates([
      {
        id: "ok_local",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "A",
        contentMarkdown: "B",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    hErrs.controls.broadcastError = new Error("channel closed");
    hErrs.controls.clearCredentialsError = new Error("keychain locked");
    const noIsoCtrl = new SessionLifecycleController({ adapter: hErrs.adapter, initialIdentity: IDENTITY_A });
    const errOut = await noIsoCtrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      generation: noIsoCtrl.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(errOut.isolatedDraftsVerified).toBe(false);
    expect(errOut.isolationError).toContain("No isolateOwnerPersonalDrafts");
    expect(errOut.localError).toContain("broadcastGenerationFence failed");
    expect(errOut.localError).toContain("clearCredentialsAndCaches failed");

    // retryPendingRevocationWipe fails closed if persistGenerationFence fails and !ephemeralIsolated
    hErrs.controls.persistFenceError = new Error("disk ro");
    const retryErr = await noIsoCtrl.retryPendingRevocationWipe();
    expect(retryErr.retryRequired).toBe(true);
    expect(retryErr.localCleared).toBe(false);
    expect(retryErr.localError).toContain("persistGenerationFence failed");

    // Provenance extra checks: empty ownerKey, containsAttachments, baseVersion > 0
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "x",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: false,
          containsAttachments: true,
          baseVersion: 2,
          title: "X",
          contentMarkdown: "Y",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "",
      ),
    ).toBe(false);
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "x2",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: false,
          baseVersion: 1,
          title: "X",
          contentMarkdown: "Y",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "owner_a",
      ),
    ).toBe(false);
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "x3",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: true,
          title: "X",
          contentMarkdown: "Y",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "owner_a",
      ),
    ).toBe(false);
    expect(
      isEligibleOwnerStandaloneDraft(
        {
          id: "x4",
          ownerKey: "owner_a",
          origin: "local_standalone",
          derivedFromServerReplica: false,
          serverEntityId: "",
          baseVersion: null,
          title: "EmptySrv",
          contentMarkdown: "OK",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        "owner_a",
      ),
    ).toBe(true);
  });

  test("covers remaining boundary, auth mismatch, fence isolation, discard consent, and zip error paths", async () => {
    const rawZip = createMemoryArchiveCodec();
    const h = createPlatformHarness({ ephemeralIsolated: true });
    h.namespacesByIdentity.set("acct_a", ["ns_1"]);
    h.bundles.set("ns_1", {
      exportedAt: "2026-01-01T00:00:00.000Z",
      namespace: "ns_1",
      mutations: [makeDocUpsertMutation("m1", "doc_1")],
      deadLetters: [makeProseDeadLetter("dl_1", "doc_1")],
      pendingBlobs: [
        {
          attachmentId: "att_5b" as AttachmentId,
          documentId: null,
          filename: "five.bin",
          mimeType: "application/octet-stream",
          byteSize: 5,
          sha256: "a".repeat(64),
          status: "pending_upload",
          createdAt: "2026-01-01T00:00:00.000Z",
          orphanedAt: null,
          base64: encodeBase64(new Uint8Array([1, 2, 3, 4, 5])), // 5 bytes -> "=" 1-char pad
        },
      ],
    });
    h.setSupplementalDrafts([
      { id: "sup_a", title: "", contentMarkdown: "Sup body", updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    // Session expired with undefined identity & wrong sessionId + resource forbidden wrong endpoint
    expect((await ctrl.handleAuthEvent({ kind: "session_expired", status: 401 })).action).toBe("paused_session_expired");
    expect(
      (await ctrl.handleAuthEvent({ kind: "session_expired", status: 401, identity: { sessionId: "wrong_sess" } }))
        .ignoredReason,
    ).toBe("identity_mismatch");

    // 5-byte 1-char padded base64 decodes cleanly
    h.controls.archiveCodecOverride = {
      zip(files) {
        const bytes = rawZip.zip(files);
        const back = rawZip.unzip(bytes);
        expect(back["attachments/att_5b-five.bin"]).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
        expect(new TextDecoder().decode(back["drafts/local-sup_a.md"])).toContain("# sup_a");
        return bytes;
      },
      unzip: (bytes) => rawZip.unzip(bytes),
    };
    await ctrl.exportVerifiedBackup({ deliver: false });

    // Manifest deadLetter ID mismatch, pendingBlob ID mismatch, & swapped supplemental ID
    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const e = { ...rawZip.unzip(bytes) };
        e["outbox-manifest.json"] = textEncoder.encode(
          JSON.stringify({
            mutations: [{ mutationId: "m1" }],
            deadLetters: [{ mutationId: "wrong_dl" }],
            pendingBlobs: [{ attachmentId: "att_5b" }],
          }),
        );
        return e;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost dead letter dl_1");

    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const e = { ...rawZip.unzip(bytes) };
        e["outbox-manifest.json"] = textEncoder.encode(
          JSON.stringify({
            mutations: [{ mutationId: "m1" }],
            deadLetters: [{ mutationId: "dl_1" }],
            pendingBlobs: [{ attachmentId: "wrong_blob" }],
          }),
        );
        return e;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost attachment att_5b");

    h.controls.archiveCodecOverride = {
      zip: (files) => rawZip.zip(files),
      unzip: (bytes) => {
        const e = { ...rawZip.unzip(bytes) };
        e["supplemental-drafts.json"] = textEncoder.encode(JSON.stringify({ drafts: [{ id: "wrong_sup" }] }));
        return e;
      },
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost supplemental draft sup_a");
    h.controls.archiveCodecOverride = null;

    // user_confirmed_discard with matching fingerprint succeeds and clears pending + records user_confirmed_discard
    h.inspections.set("ns_1", {
      namespace: "ns_1",
      pending: 1,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const blockedReport = await ctrl.beginVoluntaryExit();
    expect(blockedReport.blocked).toBe(true);
    const discarded = await ctrl.completeVoluntaryExit({ kind: "user_confirmed_discard", report: blockedReport });
    expect(discarded.localCleared).toBe(true);
    expect(h.audits.some((a) => a.kind === "user_confirmed_discard")).toBe(true);
    expect(() => ctrl.assertWriteAllowed(ctrl.getGeneration())).toThrow(SharedFenceWriteBlockedError);

    // reconcilePersistedFence with non-matching identity & retryPending=false keeps phase active
    const hRec = createPlatformHarness();
    hRec.setPersistedFence({
      generation: 3,
      endpoint: "https://other.example",
      accountId: "acct_other",
      sessionId: "sess_other",
      ownerKey: "owner_other",
      reason: "token_revoked",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-01-01T00:00:00.000Z",
    });
    const ctrlRec = new SessionLifecycleController({ adapter: hRec.adapter, initialIdentity: IDENTITY_A });
    const recRes = await ctrlRec.reconcilePersistedFence();
    expect(recRes.fenced).toBe(true);
    expect(ctrlRec.getSnapshot().phase).toBe("active");

    // assertWriteAllowed quarantined namespace & sharedWritesBlocked!
    const hQuar = createPlatformHarness({ ephemeralIsolated: false });
    hQuar.setPersistedFence({
      generation: 2,
      endpoint: IDENTITY_A.endpoint,
      accountId: IDENTITY_A.accountId,
      sessionId: IDENTITY_A.sessionId,
      ownerKey: IDENTITY_A.ownerKey,
      reason: "token_revoked",
      retryPending: true,
      quarantinedNamespaces: ["ns_q"],
      fencedAt: "2026-01-01T00:00:00.000Z",
    });
    const ctrlQ = new SessionLifecycleController({ adapter: hQuar.adapter, initialIdentity: IDENTITY_A });
    await ctrlQ.reconcilePersistedFence();
    expect(ctrlQ.canWrite(ctrlQ.getGeneration(), "ns_q")).toBe(false);
    expect(() => ctrlQ.assertWriteAllowed(ctrlQ.getGeneration(), "ns_q")).toThrow("quarantined");

    // Ephemeral instance permits write even if persistFence fails on prior wipe, whereas non-ephemeral blocks
    const hSwitch = createPlatformHarness();
    hSwitch.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 1,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const ctrlSw = new SessionLifecycleController({ adapter: hSwitch.adapter, initialIdentity: IDENTITY_A });
    // Same-identity account switch skips previous purge
    const sameRes = await ctrlSw.switchAccount({ nextIdentity: IDENTITY_A, purgePreviousNamespaces: true });
    expect(sameRes.previousPurgeStatus).toBe("none");

    // Account switch with user_confirmed_discard purges blocked previous account namespaces
    const swAuthReport = await ctrlSw.beginVoluntaryExit();
    await ctrlSw.cancelVoluntaryExit();
    const accDiscard = await ctrlSw.switchAccount({
      nextIdentity: IDENTITY_B,
      purgePreviousNamespaces: true,
      authorization: { kind: "user_confirmed_discard", report: swAuthReport },
    });
    expect(accDiscard.switched).toBe(true);
    expect(accDiscard.previousPurgeStatus).toBe("purged");

    // Concurrent revocation during verifyWorkspace & switchAccount verifyAccount & releaseWrites
    const hRace = createPlatformHarness();
    const ctrlRace = new SessionLifecycleController({ adapter: hRace.adapter, initialIdentity: IDENTITY_A });
    const gRace = ctrlRace.getGeneration();
    const raceWs = await ctrlRace.switchWorkspace({
      targetWorkspaceId: "ws_next",
      verifyWorkspace: async (ws) => {
        await ctrlRace.handleAuthEvent({
          kind: "token_revoked",
          code: "TOKEN_REVOKED",
          generation: gRace,
          identity: IDENTITY_A,
        });
        return { ...IDENTITY_A, workspaceId: ws };
      },
    });
    expect(raceWs.reason).toBe("revoked");

    const hRace2 = createPlatformHarness();
    const ctrlRace2 = new SessionLifecycleController({ adapter: hRace2.adapter, initialIdentity: IDENTITY_A });
    const gRace2 = ctrlRace2.getGeneration();
    const raceAcc = await ctrlRace2.switchAccount({
      nextIdentity: IDENTITY_B,
      verifyAccount: async (id) => {
        await ctrlRace2.handleAuthEvent({
          kind: "token_revoked",
          code: "TOKEN_REVOKED",
          generation: gRace2,
          identity: IDENTITY_A,
        });
        return id;
      },
    });
    expect(raceAcc.reason).toBe("revoked");

    // Isolated zip error checks + empty ownerKey + deliver: false + audit throws swallowed cleanly
    const hIsoErr = createPlatformHarness();
    hIsoErr.setRevCandidates([
      {
        id: "iso_1",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "Solo",
        contentMarkdown: "Text",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    hIsoErr.controls.listNamespacesError = new Error("ns list broken");
    const ctrlIsoErr = new SessionLifecycleController({ adapter: hIsoErr.adapter, initialIdentity: IDENTITY_A });
    expect(await ctrlIsoErr.listIsolatedPersonalDrafts("")).toEqual([]);
    await expectRejectsWith(ctrlIsoErr.exportIsolatedPersonalDraftsZip(""), "Owner key is required");
    const revOut = await ctrlIsoErr.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      generation: ctrlIsoErr.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(revOut.localError).toContain("listNamespaces failed");

    const noDeliverReceipt = await ctrlIsoErr.exportIsolatedPersonalDraftsZip("owner_a", {
      filename: "iso-custom.zip",
      deliver: false,
    });
    expect(noDeliverReceipt.filename).toBe("iso-custom.zip");
    expect(hIsoErr.deliveredBackups).toHaveLength(0);

    // Corrupt isolated draft unzip & wrong ownerKey & missing manifest
    hIsoErr.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => {
        throw new Error("bad zip");
      },
    };
    await expectRejectsWith(ctrlIsoErr.exportIsolatedPersonalDraftsZip("owner_a"), "not a readable ZIP");
    hIsoErr.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({
        "ISOLATED-DRAFTS-MANIFEST.json": textEncoder.encode(
          JSON.stringify({ ownerKey: "owner_other", drafts: [{ id: "iso_1", ownerKey: "owner_a" }] }),
        ),
      }),
    };
    await expectRejectsWith(ctrlIsoErr.exportIsolatedPersonalDraftsZip("owner_a"), "failed verification");
    hIsoErr.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({
        "ISOLATED-DRAFTS-MANIFEST.json": textEncoder.encode(
          JSON.stringify({ ownerKey: "owner_a", drafts: [{ id: "iso_1", ownerKey: "owner_other" }] }),
        ),
      }),
    };
    await expectRejectsWith(ctrlIsoErr.exportIsolatedPersonalDraftsZip("owner_a"), "lost draft iso_1");
  });

  test("verifies draft markdown payloads, task op filtering, identity fence mismatches, and concurrent revocation races", async () => {
    const rawZip = createMemoryArchiveCodec();
    const h = createPlatformHarness();
    h.namespacesByIdentity.set("acct_a", ["ns_only"]);
    const taskMut: OutboxMutationRecord = {
      mutationId: "mut_task",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: "tsk_1",
      dependsOn: [],
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_1" as TaskId,
        payload: { spaceId: "spc_1" as SpaceId, title: "Task not doc" },
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const taskDl: DeadLetterRecord = {
      mutationId: "dl_task",
      clientId: "cli_1",
      clientSeq: 4,
      partitionKey: "tsk_2",
      dependsOn: [],
      errorCode: "ERR",
      errorMessage: "err",
      failedAt: "2026-01-01T00:00:00.000Z",
      retryable: false,
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_2" as TaskId,
        payload: { spaceId: "spc_1" as SpaceId, title: "Task DL" },
      },
    };
    const proseSent: OutboxMutationRecord = {
      mutationId: "mut_sent",
      clientId: "cli_1",
      clientSeq: 7,
      partitionKey: "doc_sent",
      dependsOn: [],
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sentContentSnapshot: "Sent snapshot text",
      op: {
        op: "prose.patch",
        documentId: "doc_sent" as DocumentId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentBlobSha256: "b".repeat(64),
      },
      groupId: null,
      derivedFromMutationId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    const proseConflict: OutboxMutationRecord = {
      mutationId: "mut_conf",
      clientId: "cli_1",
      clientSeq: 8,
      partitionKey: "doc_conf",
      dependsOn: [],
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      conflictDetail: {
        entityId: "doc_conf" as DocumentId,
        serverVersion: 2,
        serverContentMarkdown: "srv",
        localContentMarkdown: "Local conflict body",
        baseVersion: 1,
        reason: "conflict",
        detectedAt: "2026-01-01T00:00:00.000Z",
      },
      op: {
        op: "prose.patch",
        documentId: "doc_conf" as DocumentId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
        contentBlobSha256: "b".repeat(64),
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    h.bundles.set("ns_only", {
      exportedAt: "2026-01-01T00:00:00.000Z",
      namespace: "ns_only",
      mutations: [makeDocUpsertMutation("m_doc", "doc_1", "  "), proseSent, proseConflict, taskMut],
      deadLetters: [makeProseDeadLetter("dl_prose", "doc_dl"), taskDl],
      pendingBlobs: [],
    });

    const decodedZipFiles: Record<string, string> = {};
    h.controls.archiveCodecOverride = {
      zip(files) {
        const bytes = rawZip.zip(files);
        for (const [k, v] of Object.entries(rawZip.unzip(bytes))) {
          decodedZipFiles[k] = new TextDecoder().decode(v);
        }
        return bytes;
      },
      unzip: (bytes) => rawZip.unzip(bytes),
    };

    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const cleanReport = await ctrl.beginVoluntaryExit();
    expect(cleanReport.inspectionErrorMessages).toBeUndefined();
    await ctrl.cancelVoluntaryExit();

    // Verify canWrite/assertWriteAllowed with clean non-quarantined namespace + exact zip draft outputs
    expect(ctrl.canWrite(ctrl.getGeneration(), "ns_clean")).toBe(true);
    ctrl.assertWriteAllowed(ctrl.getGeneration(), "ns_clean");

    await ctrl.exportVerifiedBackup({ deliver: false });
    expect(decodedZipFiles["outbox-manifest.json"]).toBeDefined();
    expect(decodedZipFiles["namespace-ns_only/outbox-manifest.json"]).toBeUndefined();
    expect(decodedZipFiles["drafts/1-doc_1.md"]).toContain("# doc_1");
    expect(decodedZipFiles["drafts/7-doc_sent.md"]).toContain("Sent snapshot text");
    expect(decodedZipFiles["drafts/8-doc_conf.md"]).toContain("Local conflict body");
    expect(decodedZipFiles["drafts/2-doc_dl.md"]).toContain("source=dead_letter");
    expect(decodedZipFiles["drafts/3-tsk_1.md"]).toBeUndefined();
    expect(decodedZipFiles["drafts/4-tsk_2.md"]).toBeUndefined();

    // Count mismatch on deadLetters/pendingBlobs, non-object JSON "42", and object-array element [null]
    h.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({ "outbox-manifest.json": textEncoder.encode("42") }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "invalid");

    h.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({
        "outbox-manifest.json": textEncoder.encode(
          JSON.stringify({ mutations: [null, null, null, null], deadLetters: [null, null], pendingBlobs: [] }),
        ),
      }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "lost mutation m_doc");

    h.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({
        "outbox-manifest.json": textEncoder.encode(
          JSON.stringify({
            mutations: [{ mutationId: "m_doc" }, { mutationId: "mut_sent" }, { mutationId: "mut_conf" }, { mutationId: "mut_task" }],
            deadLetters: [],
            pendingBlobs: [],
          }),
        ),
      }),
    };
    await expectRejectsWith(ctrl.exportVerifiedBackup({ deliver: false }), "counts");
    h.controls.archiveCodecOverride = null;

    // Isolated draft backup mismatch when ownerKey matches but draft count is wrong
    h.setRevCandidates([
      {
        id: "iso_sp",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        spaceId: "spc_personal",
        title: "With space",
        contentMarkdown: "Body",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "iso_nospace",
        ownerKey: "owner_a",
        origin: "local_standalone",
        derivedFromServerReplica: false,
        title: "No space",
        contentMarkdown: "Body2",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await ctrl.handleAuthEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      reason: "permission_revoked",
      generation: ctrl.getGeneration(),
      identity: IDENTITY_A,
    });
    expect(ctrl.getSnapshot().lastError).toBeNull();
    const isoSaved = h.isolatedDraftsByOwner.get("owner_a") ?? [];
    expect(isoSaved.find((d) => d.id === "iso_sp")?.spaceId).toBe("spc_personal");
    expect("spaceId" in (isoSaved.find((d) => d.id === "iso_nospace") ?? {})).toBe(false);

    h.controls.archiveCodecOverride = {
      zip: (f) => rawZip.zip(f),
      unzip: () => ({
        "ISOLATED-DRAFTS-MANIFEST.json": textEncoder.encode(JSON.stringify({ ownerKey: "owner_a", drafts: [] })),
      }),
    };
    await expectRejectsWith(ctrl.exportIsolatedPersonalDraftsZip("owner_a"), "failed verification");

    // Non-matching accountId / sessionId on reconcilePersistedFence with empty quarantinedNamespaces stays active
    const hRec2 = createPlatformHarness();
    hRec2.setPersistedFence({
      generation: 2,
      endpoint: IDENTITY_A.endpoint,
      accountId: "acct_different",
      sessionId: IDENTITY_A.sessionId,
      ownerKey: IDENTITY_A.ownerKey,
      reason: "token_revoked",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-01-01T00:00:00.000Z",
    });
    const cRec2 = new SessionLifecycleController({ adapter: hRec2.adapter, initialIdentity: IDENTITY_A });
    await cRec2.reconcilePersistedFence();
    expect(cRec2.getSnapshot().phase).toBe("active");

    // cancelVoluntaryExit aborts cleanly if revoked during releaseWrites, and fails when generation switched mid-exit
    const hCancel = createPlatformHarness();
    const cCancel = new SessionLifecycleController({ adapter: hCancel.adapter, initialIdentity: IDENTITY_A });
    const gCan = cCancel.getGeneration();
    await cCancel.beginVoluntaryExit();
    Object.assign(hCancel.adapter, {
      releaseWrites: async () => {
        await cCancel.handleAuthEvent({
          kind: "token_revoked",
          code: "TOKEN_REVOKED",
          generation: gCan,
          identity: IDENTITY_A,
        });
      },
    });
    expect(await cCancel.cancelVoluntaryExit(gCan)).toBe(false);

    // Same total items (1 -> 1) but different category (pending -> conflict) re-blocks user_confirmed_discard
    const hSameCount = createPlatformHarness();
    hSameCount.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 1,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const cSame = new SessionLifecycleController({ adapter: hSameCount.adapter, initialIdentity: IDENTITY_A });
    const rSame = await cSame.beginVoluntaryExit();
    hSameCount.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 0,
      conflicts: 1,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    await expectRejectsWith(
      cSame.completeVoluntaryExit({ kind: "user_confirmed_discard", report: rSame }),
      SessionExitBlockedError,
    );

    // Clear audit record check on clean completeVoluntaryExit + remote throwing + cred failing cleanly
    hSameCount.inspections.set("ns_a_1", {
      namespace: "ns_a_1",
      pending: 0,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
    });
    const cleanDoneReport = await cSame.beginVoluntaryExit();
    hSameCount.controls.remoteThrows = new Error("502 gateway");
    hSameCount.controls.clearCredentialsError = new Error("keystore err");
    const credFailExit = await cSame.completeVoluntaryExit({ kind: "guard_cleared", report: cleanDoneReport });
    expect(credFailExit.remoteStatus).toBe("failed");
    expect(credFailExit.localCleared).toBe(false);
    expect(credFailExit.localError).toBe("keystore err");
    expect(hSameCount.audits.find((a) => a.kind === "user_sign_out")?.reason).toBeNull();

    // token_revoked missing individual identity fields rejected; session_expired/resource_forbidden missing ownerKey during switchWorkspace
    const hTok = createPlatformHarness();
    const cTok = new SessionLifecycleController({ adapter: hTok.adapter, initialIdentity: IDENTITY_A });
    expect(
      (
        await cTok.handleAuthEvent({
          kind: "token_revoked",
          code: "TOKEN_REVOKED",
          generation: cTok.getGeneration(),
          identity: { endpoint: "", accountId: IDENTITY_A.accountId, sessionId: IDENTITY_A.sessionId },
        })
      ).ignoredReason,
    ).toBe("identity_mismatch");
    expect(
      (
        await cTok.handleAuthEvent({
          kind: "token_revoked",
          code: "TOKEN_REVOKED",
          generation: cTok.getGeneration(),
          identity: { endpoint: IDENTITY_A.endpoint, accountId: IDENTITY_A.accountId, sessionId: "" },
        })
      ).ignoredReason,
    ).toBe("identity_mismatch");

    const ownerRace = await cTok.switchWorkspace({
      targetWorkspaceId: "ws_o",
      verifyWorkspace: (ws) => {
        cTok.setActiveIdentity({ ...IDENTITY_A, ownerKey: "owner_changed" });
        return Promise.resolve({ ...IDENTITY_A, workspaceId: ws });
      },
    });
    expect(ownerRace.reason).toBe("stale_generation");

    // SessionId-only switchAccount clears credentials and same-identity switch keeps reconcile active
    const sessOnlySwitch = await cTok.switchAccount({
      nextIdentity: { ...IDENTITY_A, sessionId: "sess_a2" },
      purgePreviousNamespaces: false,
    });
    expect(sessOnlySwitch.switched).toBe(true);
    expect(hTok.clearedCredentials.map((c) => c.sessionId)).toContain("sess_a1");

    const hSameId = createPlatformHarness();
    const cSameId = new SessionLifecycleController({ adapter: hSameId.adapter, initialIdentity: IDENTITY_A });
    await cSameId.switchAccount({ nextIdentity: IDENTITY_A });
    const sameRec = await cSameId.reconcilePersistedFence();
    expect(sameRec.fenced).toBe(true);
    expect(cSameId.getSnapshot().phase).toBe("active");
  });

  test("[P1-1] keeps non-matching/cold-start phase active across failed and succeeded identity_switch reconciliation & retry", async () => {
    const h = createPlatformHarness();
    h.controls.deleteFailures.add("ns_a_2");

    // Account A switches to Account B while ns_a_2 fails physical deletion
    const tab1Ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    const sw1 = await tab1Ctrl.switchAccount({
      nextIdentity: IDENTITY_B,
      purgePreviousNamespaces: true,
    });
    expect(sw1.switched).toBe(true);
    expect(sw1.previousPurgeStatus).toBe("purge_failed");

    // (a) Boot/peer controller holding IDENTITY_B reconciles identity_switch + retryPending while ns_a_2 STILL fails
    const ctrlB = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_B });
    const recB = await ctrlB.reconcilePersistedFence();
    expect(recB.fenced).toBe(true);
    expect(recB.retryPending).toBe(true);
    expect(recB.quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(ctrlB.getSnapshot().phase).toBe("active");
    expect(ctrlB.getSnapshot().retryRequired).toBe(true);

    // Retry while old DB delete STILL fails -> phase stays active, old quarantined ns rejected, new account ns writable
    const failedRetry = await ctrlB.retryPendingRevocationWipe();
    expect(failedRetry.localCleared).toBe(false);
    expect(failedRetry.retryRequired).toBe(true);
    expect(failedRetry.failedNamespaces).toEqual(["ns_a_2"]);
    expect(ctrlB.getSnapshot().phase).toBe("active");
    expect(ctrlB.getSnapshot().quarantinedNamespaces).toEqual(["ns_a_2"]);
    expect(ctrlB.canWrite(ctrlB.getGeneration(), "ns_a_2")).toBe(false);
    expect(() => ctrlB.assertWriteAllowed(ctrlB.getGeneration(), "ns_a_2")).toThrow(SharedFenceWriteBlockedError);
    expect(ctrlB.canWrite(ctrlB.getGeneration(), "ns_b_1")).toBe(true);
    ctrlB.assertWriteAllowed(ctrlB.getGeneration(), "ns_b_1");

    // Peer controller still holding old IDENTITY_A (matchesCurrent === true) IS fenced into cleanup_failed/revoked
    const stalePeerA = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    await stalePeerA.reconcilePersistedFence();
    expect(stalePeerA.getSnapshot().phase).toBe("cleanup_failed");
    expect(stalePeerA.canWrite(stalePeerA.getGeneration(), "ns_a_1")).toBe(false);

    // Subsequent switchAccount on ctrlB while ns_a_2 is still quarantined must remain allowed
    const identityC: SessionIdentity = {
      ...IDENTITY_B,
      accountId: "acct_c",
      sessionId: "sess_c1",
      ownerKey: "owner_c",
    };
    const ctrlBToC = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_B });
    await ctrlBToC.reconcilePersistedFence();
    const sw2 = await ctrlBToC.switchAccount({ nextIdentity: identityC });
    expect(sw2.switched).toBe(true);
    expect(ctrlBToC.getSnapshot().phase).toBe("active");
    expect(ctrlBToC.getSnapshot().quarantinedNamespaces).toEqual(["ns_a_2"]);

    // (b) With IDENTITY_B active on A->B fence, clearing delete failure lets retryPendingRevocationWipe succeed and stay active
    const hRetry = createPlatformHarness();
    hRetry.controls.deleteFailures.add("ns_a_2");
    const tab1Retry = new SessionLifecycleController({ adapter: hRetry.adapter, initialIdentity: IDENTITY_A });
    await tab1Retry.switchAccount({ nextIdentity: IDENTITY_B, purgePreviousNamespaces: true });

    const ctrlB2 = new SessionLifecycleController({ adapter: hRetry.adapter, initialIdentity: IDENTITY_B });
    await ctrlB2.reconcilePersistedFence();
    const peerB2 = new SessionLifecycleController({ adapter: hRetry.adapter, initialIdentity: IDENTITY_B });
    await peerB2.reconcilePersistedFence();
    expect(peerB2.getSnapshot().quarantinedNamespaces).toEqual(["ns_a_2"]);

    hRetry.controls.deleteFailures.clear();
    const okRetry = await ctrlB2.retryPendingRevocationWipe();
    expect(okRetry.localCleared).toBe(true);
    expect(okRetry.retryRequired).toBe(false);
    expect(ctrlB2.getSnapshot().phase).toBe("active");
    expect(ctrlB2.getSnapshot().quarantinedNamespaces).toEqual([]);
    expect(ctrlB2.getSnapshot().retryRequired).toBe(false);
    expect(ctrlB2.getSnapshot().lastError).toBeNull();
    expect(ctrlB2.canWrite(ctrlB2.getGeneration(), "ns_b_1")).toBe(true);
    ctrlB2.assertWriteAllowed(ctrlB2.getGeneration(), "ns_b_1");

    // Peer tab on IDENTITY_B reconciling after cleanup completes clears its quarantine and stays active
    await peerB2.reconcilePersistedFence();
    expect(peerB2.getSnapshot().phase).toBe("active");
    expect(peerB2.getSnapshot().quarantinedNamespaces).toEqual([]);
    expect(peerB2.getSnapshot().retryRequired).toBe(false);
    expect(peerB2.getSnapshot().lastError).toBeNull();
  });

  test("blockSharedWrites is idempotent per reason, blocks writes/relogin, and fence read failures fail closed", async () => {
    const h = createPlatformHarness();
    const ctrl = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    let emits = 0;
    ctrl.subscribe(() => {
      emits += 1;
    });

    ctrl.blockSharedWrites("corrupt fence A");
    expect(emits).toBe(1);
    expect(ctrl.getSnapshot().phase).toBe("cleanup_failed");
    expect(ctrl.getSnapshot().sharedWritesBlocked).toBe(true);
    expect(ctrl.getSnapshot().retryRequired).toBe(true);
    expect(ctrl.getSnapshot().lastError).toBe("corrupt fence A");
    expect(ctrl.canWrite()).toBe(false);
    expect(() => ctrl.assertWriteAllowed()).toThrow(SharedFenceWriteBlockedError);
    expect(await ctrl.resumeAfterRelogin()).toBe(false);

    // Repeating with the same reason must not re-emit.
    ctrl.blockSharedWrites("corrupt fence A");
    expect(emits).toBe(1);

    // Repeating with a different reason must update lastError and emit.
    ctrl.blockSharedWrites("corrupt fence B");
    expect(emits).toBe(2);
    expect(ctrl.getSnapshot().lastError).toBe("corrupt fence B");

    // Reconcile and retry when readPersistedGenerationFence rejects must fail closed without clearing.
    const corruptAdapter: PlatformSessionAdapter = {
      ...h.adapter,
      readPersistedGenerationFence: () =>
        Promise.reject(new SharedFenceWriteBlockedError("corrupt persisted fence")),
    };
    const ctrl2 = new SessionLifecycleController({
      adapter: corruptAdapter,
      initialIdentity: IDENTITY_A,
    });
    const rec = await ctrl2.reconcilePersistedFence();
    expect(rec.fenced).toBe(true);
    expect(rec.retryPending).toBe(true);
    expect(rec.fence).toBeNull();
    expect(ctrl2.getSnapshot().phase).toBe("cleanup_failed");
    expect(ctrl2.getSnapshot().sharedWritesBlocked).toBe(true);
    expect(ctrl2.getSnapshot().lastError).toContain("corrupt persisted fence");
    expect(ctrl2.canWrite()).toBe(false);

    const retry = await ctrl2.retryPendingRevocationWipe();
    expect(retry.localCleared).toBe(false);
    expect(retry.retryRequired).toBe(true);
    expect(retry.localError).toContain("corrupt persisted fence");
    expect(ctrl2.getSnapshot().phase).toBe("cleanup_failed");
    expect(ctrl2.getSnapshot().sharedWritesBlocked).toBe(true);

    // Healthy paused_session_expired resumes cleanly; blocking mid-release aborts resume.
    const ctrlPause = new SessionLifecycleController({ adapter: h.adapter, initialIdentity: IDENTITY_A });
    await ctrlPause.handleAuthEvent({ kind: "session_expired", status: 401, identity: IDENTITY_A });
    expect(await ctrlPause.resumeAfterRelogin()).toBe(true);
    expect(ctrlPause.getSnapshot().phase).toBe("active");

    let ctrlRace: SessionLifecycleController | null = null;
    ctrlRace = new SessionLifecycleController({
      adapter: {
        ...h.adapter,
        releaseWrites: () => {
          ctrlRace?.blockSharedWrites("corrupt during release");
        },
      },
      initialIdentity: IDENTITY_A,
    });
    await ctrlRace.handleAuthEvent({ kind: "session_expired", status: 401, identity: IDENTITY_A });
    expect(await ctrlRace.resumeAfterRelogin()).toBe(false);
    expect(ctrlRace.getSnapshot().phase).toBe("cleanup_failed");
    expect(ctrlRace.canWrite()).toBe(false);
  });
});
