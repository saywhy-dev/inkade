import { describe, expect, test } from "bun:test";
import type { AttachmentId, DocumentId, InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";

registerAutoCleanup();

type OwnerClient = ReturnType<typeof createInkadeClient>;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LEASE_WINDOW_MS = 60 * 60 * 1000;

function makeClock(): { readonly now: () => number; readonly advanceMs: (ms: number) => void } {
  const base = Date.now();
  let offset = 0;
  return {
    now: () => base + offset,
    advanceMs: (ms) => {
      offset += ms;
    },
  };
}

interface FourSamples {
  readonly docId: DocumentId;
  readonly boundIds: readonly AttachmentId[];
  readonly referencedId: AttachmentId;
  readonly inFlightId: AttachmentId;
  readonly orphanId: AttachmentId;
  readonly orphanBytes: number;
  readonly payloadByAttachmentId: ReadonlyMap<string, string>;
}

async function seedFourSamples(
  owner: OwnerClient,
  clock: ReturnType<typeof makeClock>,
): Promise<FourSamples> {
  const doc = await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "P1-15 attachment ownership target",
    contentMarkdown: "body",
  });
  const payloadByAttachmentId = new Map<string, string>();
  const boundIds: AttachmentId[] = [];

  // Samples 1: two attachments bound through object_blobs, with no body link.
  for (const [filename, payload] of [
    ["bound-a.txt", "p1-15-bound-a-payload"],
    ["bound-b.txt", "p1-15-bound-b-payload"],
  ] as const) {
    const uploaded = await owner.attachments.upload({
      filename,
      mimeType: "text/plain",
      data: encoder.encode(payload),
    });
    await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: doc.id,
      role: "inline",
    });
    payloadByAttachmentId.set(uploaded.attachment.id, payload);
    boundIds.push(uploaded.attachment.id);
  }

  const orphanPayload = "p1-15-expired-orphan-payload";
  const orphan = await owner.attachments.upload({
    filename: "orphan.txt",
    mimeType: "text/plain",
    data: encoder.encode(orphanPayload),
  });
  payloadByAttachmentId.set(orphan.attachment.id, orphanPayload);

  // Sample 2: referenced only from Markdown, never bound.
  const referencedPayload = "p1-15-markdown-only-payload";
  const referenced = await owner.attachments.upload({
    filename: "referenced.md.txt",
    mimeType: "text/plain",
    data: encoder.encode(referencedPayload),
  });
  await owner.documents.create({
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article",
    title: "P1-15 markdown reference only",
    contentMarkdown: `See /api/v1/attachments/${referenced.attachment.id}/download`,
  });
  payloadByAttachmentId.set(referenced.attachment.id, referencedPayload);

  // Only the expired orphan is older than the lease at preview time.
  clock.advanceMs(LEASE_WINDOW_MS);

  // Sample 3: uploaded after the clock advance, so its draft lease is still live.
  const inFlightPayload = "p1-15-live-lease-payload";
  const inFlight = await owner.attachments.upload({
    filename: "inflight.txt",
    mimeType: "text/plain",
    data: encoder.encode(inFlightPayload),
  });
  payloadByAttachmentId.set(inFlight.attachment.id, inFlightPayload);

  return {
    docId: doc.id,
    boundIds,
    referencedId: referenced.attachment.id,
    inFlightId: inFlight.attachment.id,
    orphanId: orphan.attachment.id,
    orphanBytes: encoder.encode(orphanPayload).byteLength,
    payloadByAttachmentId,
  };
}

function payloadFor(samples: FourSamples, id: AttachmentId): string {
  const payload = samples.payloadByAttachmentId.get(id);
  if (payload === undefined) throw new Error(`Missing fixture payload for ${id}`);
  return payload;
}

async function expectBytesPreserved(owner: OwnerClient, samples: FourSamples): Promise<void> {
  const protectedIds = [...samples.boundIds, samples.referencedId, samples.inFlightId];
  for (const id of protectedIds) {
    const bytes = await owner.attachments.download(id);
    expect(decoder.decode(bytes)).toBe(payloadFor(samples, id));
  }
}

describe("P1-15 orphan listing and cleanup through the real HTTP route and SDK", () => {
  test("GET /api/v1/attachments?orphanOnly=true returns only the expired orphan; its bytes match the cleanup receipt and every protected sample survives", async () => {
    const clock = makeClock();
    const harness = await startTestServer({
      prefix: "inkade-p115-route-list-",
      inMemory: true,
      now: clock.now,
    });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const samples = await seedFourSamples(owner, clock);

    const preview = await owner.attachments.list({ orphanOnly: true });
    expect(preview.map((item) => item.id)).toEqual([samples.orphanId]);
    expect(preview[0]?.byteSize).toBe(samples.orphanBytes);

    const all = await owner.attachments.list();
    expect(all.map((item) => item.id).sort()).toEqual(
      [...samples.boundIds, samples.referencedId, samples.inFlightId, samples.orphanId].sort(),
    );

    const receipt = await owner.attachments.cleanupOrphans([samples.orphanId]);
    expect(receipt).toEqual({
      deletedCount: 1,
      freedBytes: samples.orphanBytes,
      deletedIds: [samples.orphanId],
      skippedCount: 0,
      skippedIds: [],
    });

    expect(await owner.attachments.list({ orphanOnly: true })).toEqual([]);
    await expectBytesPreserved(owner, samples);
    await expectInkadeError(owner.attachments.download(samples.orphanId), {
      status: 404,
      code: "NOT_FOUND",
    });
  });

  test("a claimed preview candidate is skipped at commit: the receipt reports zero deletions and the refreshed orphan list is empty", async () => {
    const clock = makeClock();
    const harness = await startTestServer({
      prefix: "inkade-p115-route-skip-",
      inMemory: true,
      now: clock.now,
    });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const samples = await seedFourSamples(owner, clock);

    const preview = await owner.attachments.list({ orphanOnly: true });
    expect(preview.map((item) => item.id)).toEqual([samples.orphanId]);

    // Between preview and confirmation another page claims the attachment.
    await owner.attachments.bindEntity(samples.orphanId, {
      entityType: "document",
      entityId: samples.docId,
      role: "inline",
    });

    const receipt = await owner.attachments.cleanupOrphans([samples.orphanId]);
    expect(receipt).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      deletedIds: [],
      skippedCount: 1,
      skippedIds: [samples.orphanId],
    });

    expect(await owner.attachments.list({ orphanOnly: true })).toEqual([]);
    await expectBytesPreserved(owner, samples);
    const claimedBytes = await owner.attachments.download(samples.orphanId);
    expect(decoder.decode(claimedBytes)).toBe(payloadFor(samples, samples.orphanId));
  });

  test("a space-restricted admin cannot preview or clean up orphan attachments", async () => {
    const clock = makeClock();
    const harness = await startTestServer({
      prefix: "inkade-p115-route-scope-",
      inMemory: true,
      now: clock.now,
    });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const samples = await seedFourSamples(owner, clock);
    const created = await owner.tokens.create({
      name: "research-admin",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scoped = createInkadeClient({ baseUrl: harness.baseUrl, token: created.rawToken });

    await expectInkadeError(scoped.attachments.list({ orphanOnly: true }), {
      status: 403,
      code: "FORBIDDEN",
    });
    await expectInkadeError(scoped.attachments.cleanupOrphans([samples.orphanId]), {
      status: 403,
      code: "FORBIDDEN",
    });
    expect((await owner.attachments.list({ orphanOnly: true })).map((item) => item.id)).toEqual([
      samples.orphanId,
    ]);
  });

  test("enforces upload-spec byteSize bounds, blank extraction clear, unbind SSE broadcast, and draft actorKey cleanup isolation", async () => {
    const harness = await startTestServer({ prefix: "inkade-p1-15-att-svc-" });
    const owner = makeOwnerPrincipal();
    const { attachment: attSvc } = harness.instance.services;

    const specOk = await attSvc.createUploadSpec(owner, { filename: "tiny.txt" });
    expect(specOk.method).toBe("POST");
    await expectInkadeError(
      attSvc.createUploadSpec(owner, { filename: "huge.bin", byteSize: Number.MAX_SAFE_INTEGER }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const doc = await harness.instance.kernel.proseTree.createDocument(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment service edge doc",
      contentMarkdown: "body",
    });
    const uploaded = await attSvc.uploadAttachment(owner, {
      filename: "svc-edge.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("svc-edge-bytes"),
    });
    const hydratedFilled = await attSvc.setAttachmentExtractedText(owner, uploaded.attachment.id, "hello text");
    expect(hydratedFilled.extractedText).toBe("hello text");
    const hydratedBlank = await attSvc.setAttachmentExtractedText(owner, uploaded.attachment.id, "   ");
    expect(hydratedBlank.extractedText).toBeNull();
    expect(hydratedBlank.extractionStatus).toBe("pending");

    const published: InkadeEvent[] = [];
    const unsubscribe = harness.instance.sseHub.onPublish((event) => {
      published.push(event);
    });
    try {
      await attSvc.bindToEntity(owner, uploaded.attachment.id, {
        entityType: "document",
        entityId: doc.id,
        role: "inline",
      });
      await attSvc.unbindFromEntity(owner, uploaded.attachment.id, {
        entityType: "document",
        entityId: doc.id,
      });
      expect(
        published.filter(
          (event) =>
            event.type === "entity.changed" &&
            event.entityId === doc.id &&
            event.payload.action === "updated",
        ),
      ).toHaveLength(2);
    } finally {
      unsubscribe();
    }

    const draft = await attSvc.uploadAttachment(owner, {
      filename: "draft-rollback.txt",
      mimeType: "text/plain",
      bytes: encoder.encode("draft-rollback-bytes"),
    });
    await attSvc.deleteBlobsByStorageKeys([draft.attachment.storageKey], { actorKey: "other_actor" });
    const stillAlive = await attSvc.getAttachment(owner, draft.attachment.id);
    expect(stillAlive.id).toBe(draft.attachment.id);
    await attSvc.deleteBlobsByStorageKeys([draft.attachment.storageKey], {
      actorKey: draft.attachment.uploadedByActorKey ?? null,
    });
    await expectInkadeError(attSvc.getAttachment(owner, draft.attachment.id), {
      status: 404,
      code: "NOT_FOUND",
    });
  });

  test("GET /api/v1/attachments rejects unpaired entity filters and orphanOnly combined with entity filters", async () => {
    const harness = await startTestServer({ prefix: "inkade-att-filter-contract-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await expectInkadeError(owner.attachments.list({ entityType: "document" }), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expectInkadeError(owner.attachments.list({ entityId: "doc_1" }), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expectInkadeError(
      owner.attachments.list({
        entityType: "document",
        entityId: "doc_1",
        orphanOnly: true,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const attSvc = harness.instance.services.attachment;
    await expectInkadeError(
      attSvc.listAttachments(makeOwnerPrincipal(), { entityType: "document" }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      attSvc.listAttachments(makeOwnerPrincipal(), {
        entityType: "document",
        entityId: "doc_1",
        orphanOnly: true,
      }),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });
});
