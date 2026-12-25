import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { createPostCommitQueue } from "../../application/post-commit.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("document lifecycle post-commit deferral", () => {
  test("hard delete queues the blob unlink and the vector index eviction: a rollback deletes nothing", async () => {
    const harness = await createTestApp({
      prefix: "inkade-lifecycle-purge-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const document = harness.instance.services.document;

    const vectorEvictions: string[] = [];
    const vectorIndex = harness.instance.services.vectorIndex;
    const realRemoveDocument = vectorIndex.removeDocument.bind(vectorIndex);
    vectorIndex.removeDocument = async (workspaceId, documentId) => {
      vectorEvictions.push(documentId);
      await realRemoveDocument(workspaceId, documentId);
    };

    const seedPurgeTarget = async (title: string) => {
      const doc = await document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title,
        contentMarkdown: "purge body",
      });
      const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
        filename: "purge.png",
        mimeType: "image/png",
        bytes: TINY_PNG_BYTES,
        bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
      });
      const blobPath = join(
        harness.dataDir,
        "attachments",
        uploaded.attachment.storageKey,
      );
      expect(existsSync(blobPath)).toBe(true);
      return { documentId: doc.id, blobPath };
    };

    const trashForHardDelete = async (documentId: Awaited<ReturnType<typeof seedPurgeTarget>>["documentId"]) => {
      const trashed = await document.trashDocument(owner, documentId);
      if (!trashed.trashGeneration) throw new Error("Missing trashGeneration");
      return trashed.trashGeneration;
    };

    // 1) Rolled-back command: the rows are gone but the bytes and the index entry survive.
    const rolledBack = await seedPurgeTarget("rolled back purge");
    const rolledBackGen = await trashForHardDelete(rolledBack.documentId);
    const rollbackQueue = createPostCommitQueue();
    await document.hardDeleteDocument(
      owner,
      rolledBack.documentId,
      rolledBackGen,
      createExecutionContext({ transport: "rest", postCommit: rollbackQueue }),
    );
    expect(existsSync(rolledBack.blobPath)).toBe(true);
    expect(vectorEvictions).toEqual([]);
    expect(rollbackQueue.pendingCounts()).toEqual({
      syncPokes: 0,
      sseEvents: 1,
      documentIndexes: 1,
      wakeDispatches: 0,
      cleanups: 1,
    });
    rollbackQueue.discard();
    expect(existsSync(rolledBack.blobPath)).toBe(true);
    expect(vectorEvictions).toEqual([]);

    // 2) Committed command: the cleanup runs exactly once, after the transaction is durable.
    const committed = await seedPurgeTarget("committed purge");
    const committedGen = await trashForHardDelete(committed.documentId);
    const commitQueue = createPostCommitQueue();
    await document.hardDeleteDocument(
      owner,
      committed.documentId,
      committedGen,
      createExecutionContext({ transport: "rest", postCommit: commitQueue }),
    );
    expect(existsSync(committed.blobPath)).toBe(true);
    expect(vectorEvictions).toEqual([]);
    await commitQueue.flush({
      syncAudit: harness.instance.kernel.syncAudit,
      publish: (event) => harness.instance.sseHub.publish(event),
    });
    expect(existsSync(committed.blobPath)).toBe(false);
    expect(vectorEvictions).toEqual([committed.documentId]);

    // 3) Direct service calls outside the pipeline keep the synchronous purge.
    const synchronous = await seedPurgeTarget("synchronous purge");
    const synchronousGen = await trashForHardDelete(synchronous.documentId);
    await document.hardDeleteDocument(owner, synchronous.documentId, synchronousGen);
    expect(existsSync(synchronous.blobPath)).toBe(false);
    expect(vectorEvictions).toEqual([committed.documentId, synchronous.documentId]);
  });

  test("trash, restore and mark-agent-update-read defer their frame and reindex until commit", async () => {
    const harness = await createTestApp({
      prefix: "inkade-lifecycle-sse-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const document = harness.instance.services.document;
    const doc = await document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "deferred lifecycle frames",
      contentMarkdown: "body",
    });

    const published: InkadeEvent[] = [];
    harness.instance.sseHub.onPublish((event) => published.push(event));
    const frames = (action: string): number =>
      published.filter(
        (event) =>
          event.type === "entity.changed" &&
          event.payload.entity === "document" &&
          event.payload.entityId === doc.id &&
          event.payload.action === action,
      ).length;
    const flush = (queue: ReturnType<typeof createPostCommitQueue>) =>
      queue.flush({
        syncAudit: harness.instance.kernel.syncAudit,
        publish: (event) => harness.instance.sseHub.publish(event),
      });

    const trashQueue = createPostCommitQueue();
    await document.trashDocument(
      owner,
      doc.id,
      createExecutionContext({ transport: "rest", postCommit: trashQueue }),
    );
    expect(frames("trashed")).toBe(0);
    expect(trashQueue.pendingCounts().sseEvents).toBe(1);
    expect(trashQueue.pendingCounts().documentIndexes).toBe(1);
    await flush(trashQueue);
    expect(frames("trashed")).toBe(1);

    const discardedRestoreQueue = createPostCommitQueue();
    await document.restoreDocument(
      owner,
      doc.id,
      createExecutionContext({ transport: "rest", postCommit: discardedRestoreQueue }),
    );
    discardedRestoreQueue.discard();
    expect(frames("restored")).toBe(0);

    const discardedTrashQueue = createPostCommitQueue();
    await document.trashDocument(
      owner,
      doc.id,
      createExecutionContext({ transport: "rest", postCommit: discardedTrashQueue }),
    );
    discardedTrashQueue.discard();
    expect(frames("trashed")).toBe(1);

    const restoreQueue = createPostCommitQueue();
    await document.restoreDocument(
      owner,
      doc.id,
      createExecutionContext({ transport: "rest", postCommit: restoreQueue }),
    );
    await flush(restoreQueue);
    expect(frames("restored")).toBe(1);

    const readQueue = createPostCommitQueue();
    await document.markAgentUpdateRead(
      owner,
      doc.id,
      createExecutionContext({ transport: "rest", postCommit: readQueue }),
    );
    expect(frames("updated")).toBe(0);
    await flush(readQueue);
    expect(frames("updated")).toBe(1);

    // Legacy synchronous fallback outside the pipeline is unchanged.
    await document.trashDocument(owner, doc.id);
    expect(frames("trashed")).toBe(2);
  });

  test("P0-1: partial document PATCH (title-only, no contentMarkdown) preserves inline_ref binding and bytes across GC", async () => {
    let clockNow = Date.now();
    const harness = await createTestApp({
      prefix: "inkade-p01-doc-inline-",
      inMemory: true,
      now: () => clockNow,
    });
    const owner = makeOwnerPrincipal();
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "doc-inline.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Original Title",
      contentMarkdown: `![inline](/api/v1/attachments/${uploaded.attachment.id}/download)`,
    });

    const renamed = await harness.instance.services.document.updateDocument(owner, doc.id, {
      title: "Updated Title Only",
    });
    expect(renamed.title).toBe("Updated Title Only");

    clockNow += 3 * 60 * 60 * 1000;
    await harness.instance.services.attachment.cleanupOrphans(owner);

    const bindings = await harness.instance.kernel.blob.listObjectBlobs(
      DEFAULT_WORKSPACE_ID,
      "document",
      doc.id,
    );
    expect(
      bindings.some(
        (b) => b.blobId === uploaded.attachment.id && b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(true);
    const downloaded = await harness.instance.services.attachment.downloadAttachment(
      owner,
      uploaded.attachment.id,
    );
    expect(downloaded.bytes).toEqual(TINY_PNG_BYTES);
  });

  test("createDocument strips control-plane properties, normalizes controlled sourceMeta, and scaffoldDocument preserves slug/properties/singular summary", async () => {
    const harness = await createTestApp({
      prefix: "inkade-create-norm-scaffold-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const document = harness.instance.services.document;

    const created = await document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Normalized Create",
      contentMarkdown: "body",
      properties: { owner: "alice", inboxArchived: true },
      sourceMeta: { captureSource: "web_clipper", captureClient: "  clipper-ext  " },
    });
    expect(created.properties).toEqual({ owner: "alice" });
    expect(created.sourceMeta).toEqual({
      captureSource: "web_clipper",
      captureClient: "clipper-ext",
      readingMinutes: 1,
    });

    const singleSection = await document.scaffoldDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Single Pending Scaffold",
      slug: "custom-scaffold-slug",
      properties: { owner: "alice" },
      sections: [{ heading: "Only Section" }],
    });
    expect(singleSection.slug).toBe("custom-scaffold-slug");
    expect(singleSection.properties).toEqual({ owner: "alice" });
    const singleRevisions = await document.listRevisions(owner, singleSection.id);
    expect(singleRevisions[0]?.changeSummary).toBe("Initial scaffold (1 pending block)");

    const twoSections = await document.scaffoldDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Two Pending Scaffold",
      sections: [{ heading: "Part A" }, { heading: "Part B" }],
    });
    const twoRevisions = await document.listRevisions(owner, twoSections.id);
    expect(twoRevisions[0]?.changeSummary).toBe("Initial scaffold (2 pending blocks)");
  });
});
