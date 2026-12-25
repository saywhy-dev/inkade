import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { SYNC_MAX_PROTOCOL_VERSION } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

async function fixture() {
  const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
  const owner = makeOwnerPrincipal();
  const { document } = instance.services;
  const doc = await document.createDocument(owner, {
    kind: "article", title: "Trash incarnation", contentMarkdown: "retained text", spaceId: DEFAULT_SPACE_IDS.research,
  });
  return { instance, doc, owner, document, kernel: instance.kernel };
}

describe("permanent document deletion", () => {
  test("trash is idempotent within one incarnation, but restore and re-trash rotate it under a frozen clock", async () => {
    const { doc, owner, document, kernel } = await fixture();
    setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
    try {
      const first = await document.trashDocument(owner, doc.id);
      const replay = await document.trashDocument(owner, doc.id);
      const active = await document.restoreDocument(owner, doc.id);
      const second = await document.trashDocument(owner, doc.id);
      expect([first.version, replay.version, active.version, second.version]).toEqual(Array<number>(4).fill(doc.version));
      expect(first.trashedAt).toBe(second.trashedAt);
      expect(first.trashGeneration).toBeString();
      expect(replay.trashGeneration).toBe(first.trashGeneration);
      expect(active.trashGeneration).toBeNull();
      expect(second.trashGeneration).toBeString();
      expect(second.trashGeneration).not.toBe(first.trashGeneration);
      const stored = await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
      expect(stored?.trashGeneration).toBe(second.trashGeneration);
    } finally {
      setSystemTime();
    }
  });

  for (const surface of ["REST", "Sync"] as const) {
    test(`${surface} cannot use an ID alone to purge a trashed document`, async () => {
      const { instance, owner, document, doc, kernel } = await fixture();
      const first = await document.trashDocument(owner, doc.id);
      const request = surface === "REST"
        ? new Request(`http://inkade.test/api/v1/documents/${doc.id}?hard=true`, { method: "DELETE" })
        : new Request("http://inkade.test/api/v1/sync/push", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION, clientId: "cli_trash",
              mutations: [{
                mutationId: "mut_no_generation", clientId: "cli_trash", clientSeq: 1,
                partitionKey: `doc:${doc.id}`, createdAt: new Date().toISOString(),
                op: { op: "object.lifecycle", entityType: "document", entityId: doc.id,
                  transition: "hard_delete", expectedVersion: first.version },
              }],
            }),
          });
      const response = await instance.fetch(request);
      expect(response.status).toBe(400);
      expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).toMatchObject({
        trashedAt: first.trashedAt, contentMarkdown: doc.contentMarkdown,
      });
    });
  }

  test("Sync rejects the previous generation and accepts the new one at the same content version", async () => {
    const { instance, owner, document, doc, kernel } = await fixture();
    const first = await document.trashDocument(owner, doc.id);
    await document.restoreDocument(owner, doc.id);
    const current = await document.trashDocument(owner, doc.id);
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        instance.fetch(input instanceof Request ? input : new Request(input, init)),
    });
    const push = async (generation: string | undefined, seq: number) => {
      if (!generation) throw new Error("Missing confirmed trash generation");
      const clientId = "cli_trash";
      const response = await client.sync.push({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION, clientId,
        mutations: [{
          mutationId: `mut_trash_${seq}`, clientId, clientSeq: seq,
          partitionKey: `doc:${doc.id}`, createdAt: new Date().toISOString(),
          op: { op: "object.lifecycle", entityType: "document", entityId: doc.id,
            transition: "hard_delete", expectedVersion: current.version,
            transitionParams: { expectedTrashGeneration: generation } },
        }],
      });
      return response.results[0];
    };
    expect(await push(first.trashGeneration ?? undefined, 1)).toMatchObject({ status: "rejected", errorCode: "CONFLICT" });
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).toMatchObject({
      trashGeneration: current.trashGeneration, contentMarkdown: doc.contentMarkdown,
    });
    expect(await push(current.trashGeneration ?? undefined, 2)).toMatchObject({ status: "applied" });
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).toBeNull();
  });

  test("purging one document cannot tombstone the same attachment ID used by another recoverable document", async () => {
    const { instance, owner, document, kernel } = await fixture();
    const bytes = new TextEncoder().encode("one attachment, two hosts");
    const { attachment } = await instance.services.attachment.uploadAttachment(owner, {
      filename: "shared.txt", mimeType: "text/plain", bytes,
    });
    const create = (title: string) => document.createDocument(owner, {
      title, kind: "article", spaceId: DEFAULT_SPACE_IDS.research,
      contentMarkdown: `[shared](/api/v1/attachments/${attachment.id}/download)`,
    });
    const a = await create("Delete this host");
    const b = await create("Retain this host");
    for (const host of [a, b]) {
      const bindings = await kernel.blob.listObjectBlobs(owner.workspaceId, "document", host.id);
      expect(bindings.some((link) => link.blobId === attachment.id && link.deletedAt === null)).toBe(true);
    }
    await document.trashDocument(owner, b.id);
    const { trashGeneration } = await document.trashDocument(owner, a.id);
    if (!trashGeneration) throw new Error("Missing trash generation");
    await document.hardDeleteDocument(owner, a.id, trashGeneration);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, a.id)).toBeNull();
    expect(await kernel.blob.getAttachmentById(owner.workspaceId, attachment.id)).not.toBeNull();
    const pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending.some((entry) => entry.storageKey === attachment.storageKey)).toBe(false);
    await document.restoreDocument(owner, b.id);
    const download = await instance.services.attachment.downloadAttachment(owner, attachment.id);
    expect(download.bytes).toEqual(bytes);
  });

  test("restore winning the writer lock invalidates preflight before even reading purge resources", async () => {
    const { instance, owner, document, doc, kernel } = await fixture();
    const confirmed = await document.trashDocument(owner, doc.id);
    // Background semantic indexing also calls `getDocumentAssetByDocumentId`; drain it and stop
    // new scheduling so the spy below observes only the hard-delete transaction's own reads.
    await instance.services.semanticSearch.drainPendingJobs();
    instance.services.semanticSearch.beginShutdown();
    const postCommit = createPostCommitQueue();
    const untouched = postCommit.pendingCounts();
    const tx = kernel.tx;
    const run = tx.runInTx.bind(tx);
    const purge = spyOn(kernel.blob, "getDocumentAssetByDocumentId");
    let restored = false;
    // Deterministically interleave a second writer before the delete acquires its transaction.
    tx.runInTx = async <T>(fn: () => Promise<T>) => {
      tx.runInTx = run;
      await kernel.proseTree.restoreDocument(owner.workspaceId, doc.id);
      restored = true;
      return tx.runInTx(fn);
    };
    try {
      const ctx = createExecutionContext({ transport: "rest", postCommit });
      const outcome = await document.hardDeleteDocument(owner, doc.id, confirmed.trashGeneration ?? "", ctx)
        .then(() => null, (err: unknown) => err);
      expect(restored).toBe(true);
      expect(purge).not.toHaveBeenCalled();
      expect(confirmed.trashGeneration).toBeTruthy();
      expect(outcome).toMatchObject({ code: "CONFLICT" });
      expect(postCommit.pendingCounts()).toEqual(untouched);
      expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).toMatchObject({
        trashedAt: null, contentMarkdown: doc.contentMarkdown,
      });
    } finally {
      tx.runInTx = run;
      purge.mockRestore();
      postCommit.discard();
    }
  });

  test("hardDeleteDocument rolls back DB, pending_blob_unlinks, vector index, and disk blob when audit capture fails inside tx", async () => {
    const { instance, owner, document, doc, kernel } = await fixture();
    const bytes = new TextEncoder().encode("rollback-blob-bytes");
    const uploaded = await instance.services.attachment.uploadAttachment(owner, {
      filename: "rollback.txt",
      mimeType: "text/plain",
      bytes,
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
    });
    const trashed = await document.trashDocument(owner, doc.id);
    if (!trashed.trashGeneration) throw new Error("Missing trashGeneration");
    const auditService = instance.services.audit;
    const origCapture = auditService.captureOrRecord.bind(auditService);
    const vectorSpy = spyOn(instance.services.vectorIndex, "removeDocument");
    auditService.captureOrRecord = () => Promise.reject(new Error("audit write failed"));
    try {
      const outcome = await document
        .hardDeleteDocument(owner, doc.id, trashed.trashGeneration)
        .then(() => null, (err: unknown) => err);
      expect(outcome).toBeInstanceOf(Error);
      expect(await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).not.toBeNull();
      expect(vectorSpy).not.toHaveBeenCalled();
      const pending = await kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
      expect(pending.some((item) => item.storageKey === uploaded.attachment.storageKey)).toBe(false);
      const downloaded = await instance.services.attachment.downloadAttachment(owner, uploaded.attachment.id);
      expect(downloaded.bytes).toEqual(bytes);
    } finally {
      auditService.captureOrRecord = origCapture;
      vectorSpy.mockRestore();
    }
  });

  test("restoreDocument re-checks existence/authorization inside tx after lock-free blob prep", async () => {
    const { owner, document, doc, kernel } = await fixture();
    await document.trashDocument(owner, doc.id);
    const tx = kernel.tx;
    const run = tx.runInTx.bind(tx);
    let tagRevokedBeforeLock = false;
    const restricted = {
      ...owner,
      scope: {
        ...owner.scope,
        tagAllowlist: ["allowed-only"],
      },
    };
    await kernel.proseTree.addDocumentTags(owner.workspaceId, doc.id, ["allowed-only"]);
    tx.runInTx = async <T>(fn: () => Promise<T>) => {
      tx.runInTx = run;
      await kernel.proseTree.updateDocument(owner.workspaceId, doc.id, { tags: ["restricted-now"] });
      tagRevokedBeforeLock = true;
      return tx.runInTx(fn);
    };
    try {
      const outcome = await document
        .restoreDocument(restricted, doc.id)
        .then(() => null, (err: unknown) => err);
      expect(tagRevokedBeforeLock).toBe(true);
      expect(outcome).toMatchObject({ code: "NOT_FOUND" });
      expect((await kernel.proseTree.getDocumentById(owner.workspaceId, doc.id))?.trashedAt).not.toBeNull();
    } finally {
      tx.runInTx = run;
    }
  });
});
