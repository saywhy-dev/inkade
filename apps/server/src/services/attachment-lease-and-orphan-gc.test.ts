import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  type AttachmentId,
  type AttachmentRecord,
  type DocumentAssetId,
  type DocumentId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  type TestAppHarness,
} from "../test/harness.ts";
import {
  createExecutionContext,
} from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import {
  executeTransactionalOrphanCleanup,
  type AttachmentOrphanGcContext,
} from "./attachment-orphan-gc.ts";
import {
  assertNonEmptyWritePrincipal,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";
import type { Principal } from "../types.ts";

registerAutoCleanup();

interface AdvancingClock {
  readonly now: () => number;
  readonly advanceMs: (ms: number) => void;
}

/**
 * Controllable wall clock: the attachment draft lease is granted from this clock, so advancing it
 * past the lease window simulates a page that went quiet for longer than the lease.
 */
function makeAdvancingClock(): AdvancingClock {
  const base = Date.now();
  let offset = 0;
  return {
    now: () => base + offset,
    advanceMs: (ms: number) => {
      offset += ms;
    },
  };
}

const ONE_HOUR_MS = 60 * 60 * 1000;

async function seedDocument(
  harness: TestAppHarness,
  owner: ReturnType<typeof makeOwnerPrincipal>,
): Promise<{ readonly id: DocumentId }> {
  return harness.instance.services.document.createDocument(owner, {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "P0-06 lease target",
    contentMarkdown: "body",
  });
}

describe("P0-06 attachment draft lease, atomic claim, and transactional orphan GC", () => {
  test("upload -> orphan cleanup -> bind: a live draft lease keeps the in-flight bytes and the later bind succeeds", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-inflight-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);
    const payload = "in-flight draft bytes that must survive the sweep";

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "inflight.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode(payload),
    });
    expect(uploaded.attachment.draftLeaseExpiresAt).toBeTruthy();

    // Another page runs the orphan sweep while this page is still writing.
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.attachment.id);
    expect(sweep.deletedCount).toBe(0);

    // The writing page then commits its body and binds the attachment.
    const binding = await harness.instance.services.attachment.bindToEntity(
      owner,
      uploaded.attachment.id,
      { entityType: "document", entityId: doc.id, role: "inline" },
    );
    expect(binding.attachmentId).toBe(uploaded.attachment.id);

    const claimed = await harness.instance.kernel.blob.getAttachmentById(
      owner.workspaceId,
      uploaded.attachment.id,
    );
    expect(claimed?.draftLeaseExpiresAt).toBeNull();

    const download = await harness.instance.services.attachment.downloadAttachment(
      owner,
      uploaded.attachment.id,
    );
    expect(new TextDecoder().decode(download.bytes)).toBe(payload);
  });

  test("upload -> bind -> cleanup: a claimed attachment is never reclaimed and stays downloadable", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-claimed-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "claimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("claimed-payload-4711"),
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
    });

    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.attachment.id);

    const download = await harness.instance.services.attachment.downloadAttachment(
      owner,
      uploaded.attachment.id,
    );
    expect(new TextDecoder().decode(download.bytes)).toBe("claimed-payload-4711");
  });

  test("expired unclaimed lease -> cleanup reclaims metadata then blob exactly once and repeated sweeps are idempotent", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-expired-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "stale.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("stale-payload-8899"),
    });

    const freshPreview = await harness.instance.services.attachment.listAttachments(owner, {
      orphanOnly: true,
    });
    expect(freshPreview.map((item) => item.id)).not.toContain(uploaded.attachment.id);

    clock.advanceMs(ONE_HOUR_MS);
    const expiredPreview = await harness.instance.services.attachment.listAttachments(owner, {
      orphanOnly: true,
    });
    expect(expiredPreview.map((item) => item.id)).toContain(uploaded.attachment.id);

    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).toContain(uploaded.attachment.id);
    expect(sweep.deletedCount).toBe(1);
    expect(sweep.freedBytes).toBeGreaterThanOrEqual("stale-payload-8899".length);

    // Metadata is gone from every read path; the reclamation tombstone is only visible internally.
    expect(
      await harness.instance.kernel.blob.getAttachmentById(
        owner.workspaceId,
        uploaded.attachment.id,
      ),
    ).toBeNull();
    expect(
      await harness.instance.kernel.blob.getAttachmentById(
        owner.workspaceId,
        uploaded.attachment.id,
        { includeDeleted: true },
      ),
    ).not.toBeNull();
    await expectInkadeError(
      harness.instance.services.attachment.downloadAttachment(owner, uploaded.attachment.id),
      { status: 404, code: "NOT_FOUND" },
    );

    const secondSweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(secondSweep).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      deletedIds: [],
      skippedCount: 0,
      skippedIds: [],
    });
  });

  test("preview lists an orphan -> a concurrent claim lands -> the sweep re-verifies, skips it, and only deletes truly unclaimed rows", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-preview-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    const claimedCandidate = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "preview-claimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("preview-claimed-bytes"),
    });
    const untouchedCandidate = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "preview-untouched.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("preview-untouched-bytes"),
    });

    clock.advanceMs(ONE_HOUR_MS);
    // The settings preview (same repository query as the sweep) sees both as orphans.
    const preview = await harness.instance.services.attachment.listAttachments(owner, {
      orphanOnly: true,
    });
    expect(preview.map((item) => item.id).sort()).toEqual(
      [claimedCandidate.attachment.id, untouchedCandidate.attachment.id].sort(),
    );

    // Between preview and execution the writing page claims one of them.
    await harness.instance.services.attachment.bindToEntity(owner, claimedCandidate.attachment.id, {
      entityType: "document",
      entityId: doc.id,
      role: "inline",
    });

    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).toEqual([untouchedCandidate.attachment.id]);

    const surviving = await harness.instance.services.attachment.downloadAttachment(
      owner,
      claimedCandidate.attachment.id,
    );
    expect(new TextDecoder().decode(surviving.bytes)).toBe("preview-claimed-bytes");
    await expectInkadeError(
      harness.instance.services.attachment.downloadAttachment(owner, untouchedCandidate.attachment.id),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("claiming a reclaimed attachment fails closed with CONFLICT instead of creating a dangling binding", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-conflict-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "reclaimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("reclaimed-bytes"),
    });
    clock.advanceMs(ONE_HOUR_MS);
    await harness.instance.services.attachment.cleanupOrphans(owner);

    const error = await expectInkadeError(
      harness.instance.services.attachment.bindToEntity(owner, uploaded.attachment.id, {
        entityType: "document",
        entityId: doc.id,
        role: "inline",
      }),
      { status: 409, code: "CONFLICT" },
    );
    expect(error.details?.attachmentStatus).toBe("reclaimed");
    expect(
      await harness.instance.kernel.blob.listBindingsForAttachment(
        owner.workspaceId,
        uploaded.attachment.id,
      ),
    ).toHaveLength(0);

    // The client re-upload path revives the deterministic id instead of dead-ending on a PK clash.
    const reuploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      id: uploaded.attachment.id,
      filename: "reclaimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("reclaimed-bytes-v2"),
    });
    expect(reuploaded.attachment.id).toBe(uploaded.attachment.id);
    expect(reuploaded.attachment.deletedAt).toBeNull();
    const download = await harness.instance.services.attachment.downloadAttachment(
      owner,
      uploaded.attachment.id,
    );
    expect(new TextDecoder().decode(download.bytes)).toBe("reclaimed-bytes-v2");
  });

  test("document_assets creation claims the attachment in the same transaction as the companion row", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-asset-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "paper.pdf",
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("%PDF-1.4 asset-claim"),
    });
    const asset = await harness.instance.kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: uploaded.attachment.id,
      assetKind: "pdf",
      pageCount: 1,
    });
    expect(asset.attachmentId).toBe(uploaded.attachment.id);

    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.attachment.id);

    const claimed = await harness.instance.kernel.blob.getAttachmentById(
      owner.workspaceId,
      uploaded.attachment.id,
    );
    expect(claimed?.draftLeaseExpiresAt).toBeNull();
  });

  test("renewDraftLease extends a live lease but never resurrects a claimed attachment", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-renew-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "renew.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("renew-bytes"),
    });
    clock.advanceMs(10 * 60 * 1000);
    const renewed = await harness.instance.services.attachment.renewDraftLease(
      owner,
      uploaded.attachment.id,
    );
    expect(renewed.draftLeaseExpiresAt).toBeTruthy();
    expect(Date.parse(renewed.draftLeaseExpiresAt!)).toBeGreaterThan(
      Date.parse(uploaded.attachment.draftLeaseExpiresAt!),
    );

    await harness.instance.services.attachment.bindToEntity(owner, uploaded.attachment.id, {
      entityType: "document",
      entityId: doc.id,
      role: "inline",
    });
    await expectInkadeError(
      harness.instance.services.attachment.renewDraftLease(owner, uploaded.attachment.id),
      { status: 409, code: "CONFLICT" },
    );
  });

  test("concurrent claim vs sweep keeps the invariant: a successful bind always downloads its original bytes", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-race-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    for (let round = 0; round < 12; round += 1) {
      const payload = `race-payload-${round}`;
      const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
        filename: `race-${round}.txt`,
        mimeType: "text/plain",
        bytes: new TextEncoder().encode(payload),
      });
      clock.advanceMs(ONE_HOUR_MS);

      const [sweepOutcome, bindOutcome] = await Promise.allSettled([
        harness.instance.services.attachment.cleanupOrphans(owner),
        harness.instance.services.attachment.bindToEntity(owner, uploaded.attachment.id, {
          entityType: "document",
          entityId: doc.id,
          role: "inline",
        }),
      ]);
      expect(sweepOutcome.status).toBe("fulfilled");

      if (bindOutcome.status === "fulfilled") {
        // The claim won: the sweep must have re-verified and skipped the row, so bytes survive.
        const download = await harness.instance.services.attachment.downloadAttachment(
          owner,
          uploaded.attachment.id,
        );
        expect(new TextDecoder().decode(download.bytes)).toBe(payload);
        continue;
      }
      // The sweep won: the claim fails closed and never leaves a dangling binding behind.
      expect(bindOutcome.reason).toBeInstanceOf(Error);
      expect((bindOutcome.reason as { code?: string }).code).toBe("CONFLICT");
      expect(
        await harness.instance.kernel.blob.listBindingsForAttachment(
          owner.workspaceId,
          uploaded.attachment.id,
        ),
      ).toHaveLength(0);
    }
  });

  test("preview-scoped cleanup reports skipped claims, accounts only deleted bytes, and leaves a renewed in-flight lease untouched", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p115-service-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const doc = await seedDocument(harness, owner);

    const claimedCandidate = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "p115-claimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("p115-claimed-payload"),
    });
    const deletableCandidate = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "p115-deletable.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("p115-deletable-payload"),
    });

    clock.advanceMs(ONE_HOUR_MS);
    const liveCandidate = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "p115-live.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("p115-live-payload"),
    });
    const preview = await harness.instance.services.attachment.listAttachments(owner, {
      orphanOnly: true,
    });
    expect(preview.map((item) => item.id).sort()).toEqual(
      [claimedCandidate.attachment.id, deletableCandidate.attachment.id].sort(),
    );

    // Another page claims one candidate after the settings preview was captured.
    await harness.instance.services.attachment.bindToEntity(
      owner,
      claimedCandidate.attachment.id,
      { entityType: "document", entityId: doc.id, role: "inline" },
    );

    const receipt = await harness.instance.services.attachment.cleanupOrphans(
      owner,
      preview.map((item) => item.id),
    );
    expect(receipt).toEqual({
      deletedCount: 1,
      freedBytes: deletableCandidate.attachment.byteSize,
      deletedIds: [deletableCandidate.attachment.id],
      skippedCount: 1,
      skippedIds: [claimedCandidate.attachment.id],
    });

    expect(
      (await harness.instance.services.attachment.listAttachments(owner, { orphanOnly: true })).map(
        (item) => item.id,
      ),
    ).toEqual([]);
    expect(
      new TextDecoder().decode(
        (await harness.instance.services.attachment.downloadAttachment(owner, liveCandidate.attachment.id)).bytes,
      ),
    ).toBe("p115-live-payload");
    expect(
      new TextDecoder().decode(
        (await harness.instance.services.attachment.downloadAttachment(owner, claimedCandidate.attachment.id)).bytes,
      ),
    ).toBe("p115-claimed-payload");
  });
});

/* ------------------------------------------------------------------------- *
 * fast-check state machine (P0-06 / P1-15)
 *
 * Randomly interleaves every path that creates or destroys an attachment
 * reference, plus time travel and orphan sweeps. Safety: a sweep never deletes
 * an attachment with a live binding / asset / markdown body ref or an unexpired
 * draft lease. Liveness: after all references are removed and time advances,
 * every surviving attachment is reclaimed — no permanent leak survives.
 * ------------------------------------------------------------------------- */

type PbtOperation =
  | { readonly kind: "upload"; readonly att: number }
  | { readonly kind: "renewLease"; readonly att: number }
  | { readonly kind: "bind"; readonly att: number; readonly doc: number }
  | { readonly kind: "unbind"; readonly att: number; readonly doc: number }
  | { readonly kind: "createAsset"; readonly att: number; readonly doc: number; readonly asset: number; readonly withCompanion: boolean }
  | { readonly kind: "deleteAsset"; readonly asset: number }
  | { readonly kind: "hardDeleteDocument"; readonly doc: number }
  | { readonly kind: "setMarkdownRef"; readonly doc: number; readonly att: number; readonly clear: boolean }
  | { readonly kind: "advanceTime"; readonly ms: number }
  | { readonly kind: "cleanupOrphans" };

interface PbtAttachmentState {
  readonly leaseExpiresAtMs: number;
  readonly reclaimed: boolean;
}

interface PbtState {
  readonly documents: Set<DocumentId>;
  readonly attachments: Map<AttachmentId, PbtAttachmentState>;
  readonly bindings: Map<AttachmentId, Set<DocumentId>>;
  readonly assets: Map<string, { readonly attachmentId: AttachmentId; readonly companionDocumentId: DocumentId | null }>;
  readonly markdownRefs: Map<DocumentId, Set<AttachmentId>>;
  uploadSeq: number;
}

const PBT_ATT = fc.integer({ min: 0, max: 7 });
const PBT_DOC = fc.integer({ min: 0, max: 2 });
const PBT_ASSET = fc.integer({ min: 0, max: 7 });

const pbtOperationArb: fc.Arbitrary<PbtOperation> = fc.oneof(
  PBT_ATT.map((att) => ({ kind: "upload" as const, att })),
  PBT_ATT.map((att) => ({ kind: "renewLease" as const, att })),
  fc.record({ att: PBT_ATT, doc: PBT_DOC }).map(({ att, doc }) => ({ kind: "bind" as const, att, doc })),
  fc.record({ att: PBT_ATT, doc: PBT_DOC }).map(({ att, doc }) => ({ kind: "unbind" as const, att, doc })),
  fc.record({ att: PBT_ATT, doc: PBT_DOC, asset: PBT_ASSET, withCompanion: fc.boolean() }).map(
    ({ att, doc, asset, withCompanion }) => ({ kind: "createAsset" as const, att, doc, asset, withCompanion }),
  ),
  PBT_ASSET.map((asset) => ({ kind: "deleteAsset" as const, asset })),
  PBT_DOC.map((doc) => ({ kind: "hardDeleteDocument" as const, doc })),
  fc.record({ doc: PBT_DOC, att: PBT_ATT, clear: fc.boolean() }).map(
    ({ doc, att, clear }) => ({ kind: "setMarkdownRef" as const, doc, att, clear }),
  ),
  fc.constantFrom(0, 1_000, 15 * 60_000, 60 * 60_000).map((ms) => ({ kind: "advanceTime" as const, ms })),
  fc.constant({ kind: "cleanupOrphans" } as const),
);

function pbtAttachmentId(index: number): AttachmentId {
  return asAttachmentId(`att_pbt${String(index).padStart(9, "0")}`);
}

function pbtDocumentId(index: number): DocumentId {
  return asDocumentId(`doc_pbt_${index}`);
}

function pbtAssetId(index: number): DocumentAssetId {
  return asDocumentAssetId(`ast_pbt${String(index).padStart(9, "0")}`);
}

function pbtCreateState(): PbtState {
  return {
    documents: new Set<DocumentId>(),
    attachments: new Map<AttachmentId, PbtAttachmentState>(),
    bindings: new Map<AttachmentId, Set<DocumentId>>(),
    assets: new Map<string, { readonly attachmentId: AttachmentId; readonly companionDocumentId: DocumentId | null }>(),
    markdownRefs: new Map<DocumentId, Set<AttachmentId>>(),
    uploadSeq: 0,
  };
}

/** Attachments a correct sweep must never tombstone, derived from the operations (not the repo). */
function pbtProtectedAttachmentIds(state: PbtState, nowMs: number): readonly AttachmentId[] {
  const protectedIds: AttachmentId[] = [];
  for (const [id, att] of state.attachments) {
    if (att.reclaimed) continue;
    if (att.leaseExpiresAtMs > nowMs) {
      protectedIds.push(id);
      continue;
    }
    if ((state.bindings.get(id)?.size ?? 0) > 0) {
      protectedIds.push(id);
      continue;
    }
    if ([...state.assets.values()].some((asset) => asset.attachmentId === id)) {
      protectedIds.push(id);
      continue;
    }
    if ([...state.markdownRefs.values()].some((refs) => refs.has(id))) {
      protectedIds.push(id);
    }
  }
  return protectedIds;
}

async function pbtApplyOperation(
  harness: TestAppHarness,
  owner: ReturnType<typeof makeOwnerPrincipal>,
  clock: AdvancingClock,
  state: PbtState,
  op: PbtOperation,
): Promise<void> {
  const kernel = harness.instance.kernel;
  const services = harness.instance.services;
  switch (op.kind) {
    case "upload": {
      const id = pbtAttachmentId(op.att);
      const bytes = new TextEncoder().encode(`pbt-${state.uploadSeq++}`);
      try {
        const uploaded = await services.attachment.uploadAttachment(owner, {
          id,
          filename: `pbt-${op.att}.txt`,
          mimeType: "text/plain",
          bytes,
        });
        state.attachments.set(id, {
          leaseExpiresAtMs: Date.parse(uploaded.attachment.draftLeaseExpiresAt ?? ""),
          reclaimed: false,
        });
      } catch {
        // A deterministic id that is still live cannot be uploaded twice; the model stays put.
      }
      return;
    }
    case "renewLease": {
      const id = pbtAttachmentId(op.att);
      const current = state.attachments.get(id);
      if (!current || current.reclaimed) return;
      try {
        const renewed = await services.attachment.renewDraftLease(owner, id);
        state.attachments.set(id, {
          leaseExpiresAtMs: Date.parse(renewed.draftLeaseExpiresAt ?? ""),
          reclaimed: false,
        });
      } catch {
        // Claimed and reclaimed rows refuse renewal; no model change.
      }
      return;
    }
    case "bind": {
      const id = pbtAttachmentId(op.att);
      const docId = pbtDocumentId(op.doc);
      if (!state.documents.has(docId) || !state.attachments.get(id) || state.attachments.get(id)?.reclaimed) return;
      try {
        await services.attachment.bindToEntity(owner, id, {
          entityType: "document",
          entityId: docId,
          role: "inline",
        });
        const docs = state.bindings.get(id) ?? new Set<DocumentId>();
        docs.add(docId);
        state.bindings.set(id, docs);
      } catch {
        // A reclaimed row fails closed instead of gaining a dangling binding.
      }
      return;
    }
    case "unbind": {
      const id = pbtAttachmentId(op.att);
      const docId = pbtDocumentId(op.doc);
      if (!state.documents.has(docId)) return;
      try {
        await services.attachment.unbindFromEntity(owner, id, {
          entityType: "document",
          entityId: docId,
        });
      } catch {
        // Unbinding a never-bound row is a no-op in the repo; keep the model unchanged either way.
        return;
      }
      const docs = state.bindings.get(id);
      docs?.delete(docId);
      return;
    }
    case "createAsset": {
      const id = pbtAttachmentId(op.att);
      const docId = pbtDocumentId(op.doc);
      if (!state.documents.has(docId) || state.attachments.get(id)?.reclaimed) return;
      try {
        const asset = await kernel.blob.createDocumentAsset(owner.workspaceId, {
          id: pbtAssetId(op.asset),
          attachmentId: id,
          companionDocumentId: op.withCompanion ? docId : null,
          assetKind: "pdf",
        });
        state.assets.set(asset.id, {
          attachmentId: id,
          companionDocumentId: op.withCompanion ? docId : null,
        });
      } catch {
        // Claim conflicts and duplicate asset ids are both legitimate no-ops here.
      }
      return;
    }
    case "deleteAsset": {
      const assetId = pbtAssetId(op.asset);
      if (!state.assets.has(assetId)) return;
      try {
        await kernel.blob.deleteDocumentAsset(owner.workspaceId, assetId);
        state.assets.delete(assetId);
      } catch {
        // Already removed by a companion-document cascade.
        state.assets.delete(assetId);
      }
      return;
    }
    case "hardDeleteDocument": {
      const docId = pbtDocumentId(op.doc);
      if (!state.documents.has(docId)) return;
      try {
        await kernel.proseTree.hardDeleteDocument(owner.workspaceId, docId);
      } catch {
        return;
      }
      state.documents.delete(docId);
      state.markdownRefs.delete(docId);
      for (const docs of state.bindings.values()) docs.delete(docId);
      for (const [assetId, asset] of state.assets) {
        if (asset.companionDocumentId === docId) state.assets.delete(assetId);
      }
      return;
    }
    case "setMarkdownRef": {
      const docId = pbtDocumentId(op.doc);
      if (!state.documents.has(docId)) return;
      const refs = state.markdownRefs.get(docId) ?? new Set<AttachmentId>();
      if (op.clear) {
        refs.delete(pbtAttachmentId(op.att));
      } else {
        refs.add(pbtAttachmentId(op.att));
      }
      state.markdownRefs.set(docId, refs);
      await kernel.proseTree.updateDocument(owner.workspaceId, docId, {
        contentMarkdown: [...refs].map((id) => `![ref](attachment:${id})`).join("\n"),
      });
      return;
    }
    case "advanceTime": {
      clock.advanceMs(op.ms);
      return;
    }
    case "cleanupOrphans": {
      const receipt = await services.attachment.cleanupOrphans(owner);
      const protectedIds = pbtProtectedAttachmentIds(state, clock.now());
      for (const deletedId of receipt.deletedIds) {
        expect(protectedIds).not.toContain(deletedId);
        const att = state.attachments.get(deletedId);
        if (att) {
          state.attachments.set(deletedId, { leaseExpiresAtMs: att.leaseExpiresAtMs, reclaimed: true });
        }
      }
      return;
    }
  }
}

async function pbtReleaseAllReferences(
  harness: TestAppHarness,
  owner: ReturnType<typeof makeOwnerPrincipal>,
  state: PbtState,
): Promise<void> {
  for (const [id, docs] of state.bindings) {
    for (const docId of docs) {
      if (!state.documents.has(docId)) continue;
      try {
        await harness.instance.services.attachment.unbindFromEntity(owner, id, {
          entityType: "document",
          entityId: docId,
        });
      } catch {
        // Already gone via a document cascade.
      }
    }
  }
  state.bindings.clear();

  for (const assetId of state.assets.keys()) {
    try {
      await harness.instance.kernel.blob.deleteDocumentAsset(owner.workspaceId, assetId);
    } catch {
      // Already gone via a companion-document cascade.
    }
  }
  state.assets.clear();

  for (const docId of state.documents) {
    await harness.instance.kernel.proseTree.updateDocument(owner.workspaceId, docId, {
      contentMarkdown: "",
    });
  }
  state.markdownRefs.clear();
}

describe("attachment GC random-operation state machine (fast-check)", () => {
  test("Safety: no sweep deletes a live-ref or unexpired-lease attachment; Liveness: zero leaks after refs are cleared", async () => {
    let statesChecked = 0;
    const seenKinds = new Set<PbtOperation["kind"]>();
    await fc.assert(
      fc.asyncProperty(fc.array(pbtOperationArb, { minLength: 8, maxLength: 24 }), async (operations) => {
        statesChecked += 1;
        const clock = makeAdvancingClock();
        const harness = await createTestApp({
          prefix: "inkade-att-pbt-",
          inMemory: true,
          now: clock.now,
        });
        const owner = makeOwnerPrincipal();
        const state = pbtCreateState();

        for (let index = 0; index < 3; index += 1) {
          const doc = await seedDocument(harness, owner);
          state.documents.add(doc.id);
        }

        for (const op of operations) {
          seenKinds.add(op.kind);
          await pbtApplyOperation(harness, owner, clock, state, op);
        }

        await pbtReleaseAllReferences(harness, owner, state);
        clock.advanceMs(2 * ONE_HOUR_MS);
        const finalSweep = await harness.instance.services.attachment.cleanupOrphans(owner);
        const expectedRemaining = [...state.attachments]
          .filter(([, att]) => !att.reclaimed)
          .map(([id]) => id)
          .sort();
        expect([...finalSweep.deletedIds].sort()).toEqual(expectedRemaining);
      }),
      { seed: 20261210, numRuns: 20, timeout: 60_000 },
    );
    expect(statesChecked).toBe(20);
    // All ten mutators must actually appear in the sampled sequences, or the property is vacuous.
    expect([...seenKinds].sort()).toEqual([
      "advanceTime", "bind", "cleanupOrphans", "createAsset", "deleteAsset",
      "hardDeleteDocument", "renewLease", "setMarkdownRef", "unbind", "upload",
    ]);
  }, 120_000);
});

describe("P0-06 orphan sweep post-commit deferral", () => {
  test("a sweep inside a rolled-back command unlinks zero blobs; the committed sweep unlinks them exactly once", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-p006-deferred-rm-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();

    const candidates = new Map<AttachmentId, AttachmentRecord>();
    const unlinkedKeys: string[] = [];
    const gcContext: AttachmentOrphanGcContext = {
      kernel: {
        tx: harness.instance.kernel.tx,
        blob: harness.instance.kernel.blob,
        searchRag: harness.instance.kernel.searchRag,
      },
      nowIso: () => new Date(clock.now()).toISOString(),
      draftLeaseExpiryIso: () => new Date(clock.now() + ONE_HOUR_MS).toISOString(),
      isUnrestrictedAdmin,
      resolvePrincipalActorKey,
      assertNonEmptyWritePrincipal,
      findAuthorizedOrphanCandidates: (
        _principal: Principal,
        _nowIso: string,
        attachmentIds?: readonly AttachmentId[],
      ) =>
        Promise.resolve(
          (attachmentIds ?? []).flatMap((id) => {
            const candidate = candidates.get(id);
            return candidate ? [candidate] : [];
          }),
        ),
      deleteBlobsByStorageKeys: (keys) => {
        unlinkedKeys.push(...keys);
        return Promise.resolve();
      },
    };

    const uploadOrphan = async (filename: string, payload: string) => {
      const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "text/plain",
        bytes: new TextEncoder().encode(payload),
      });
      candidates.set(uploaded.attachment.id, uploaded.attachment);
      clock.advanceMs(ONE_HOUR_MS);
      return uploaded.attachment;
    };

    // 1) Rolled back: the row is tombstoned inside the tx, the bytes stay untouched.
    const rolledBack = await uploadOrphan("deferred-rollback.txt", "deferred rollback payload");
    const rollbackQueue = createPostCommitQueue();
    const rolledBackOutcome = await executeTransactionalOrphanCleanup(
      gcContext,
      owner,
      [rolledBack.id],
      createExecutionContext({ transport: "rest", postCommit: rollbackQueue }),
    );
    expect(rolledBackOutcome.deletedIds).toEqual([rolledBack.id]);
    expect(unlinkedKeys).toEqual([]);
    expect(rollbackQueue.pendingCounts().cleanups).toBe(1);
    rollbackQueue.discard();
    expect(unlinkedKeys).toEqual([]);

    // 2) Committed: one queued unlink, executed once when the queue flushes.
    const committed = await uploadOrphan("deferred-commit.txt", "deferred commit payload");
    const commitQueue = createPostCommitQueue();
    await executeTransactionalOrphanCleanup(
      gcContext,
      owner,
      [committed.id],
      createExecutionContext({ transport: "rest", postCommit: commitQueue }),
    );
    expect(unlinkedKeys).toEqual([]);
    await commitQueue.flush({
      syncAudit: harness.instance.kernel.syncAudit,
      publish: () => undefined,
    });
    expect(unlinkedKeys).toEqual([committed.storageKey]);

    // 3) Direct calls outside the pipeline keep the synchronous unlink.
    const synchronous = await uploadOrphan("deferred-sync.txt", "deferred sync payload");
    await executeTransactionalOrphanCleanup(gcContext, owner, [synchronous.id]);
    expect(unlinkedKeys).toEqual([committed.storageKey, synchronous.storageKey]);
  });
});
