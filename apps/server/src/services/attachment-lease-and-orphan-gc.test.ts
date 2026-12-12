import { describe, expect, test } from "bun:test";
import type { DocumentId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  type TestAppHarness,
} from "../test/harness.ts";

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

    const claimed = await harness.instance.repos.attachment.getAttachmentById(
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
      await harness.instance.repos.attachment.getAttachmentById(
        owner.workspaceId,
        uploaded.attachment.id,
      ),
    ).toBeNull();
    expect(
      await harness.instance.repos.attachment.getAttachmentById(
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
      await harness.instance.repos.entityAttachment.listBindingsForAttachment(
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
    const asset = await harness.instance.repos.attachment.createDocumentAsset(owner.workspaceId, {
      attachmentId: uploaded.attachment.id,
      assetKind: "pdf",
      pageCount: 1,
    });
    expect(asset.attachmentId).toBe(uploaded.attachment.id);

    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.attachment.id);

    const claimed = await harness.instance.repos.attachment.getAttachmentById(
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

    await harness.instance.repos.attachment.claimAttachment(
      owner.workspaceId,
      uploaded.attachment.id,
    );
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
        await harness.instance.repos.entityAttachment.listBindingsForAttachment(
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
