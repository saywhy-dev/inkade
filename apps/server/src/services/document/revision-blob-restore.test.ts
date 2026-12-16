import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  type TestAppHarness,
} from "../../test/harness.ts";

registerAutoCleanup();

const ONE_HOUR_MS = 60 * 60 * 1000;

function makeAdvancingClock(): { now: () => number; advanceMs: (ms: number) => void } {
  const base = Date.now();
  let offset = 0;
  return {
    now: () => base + offset,
    advanceMs: (ms: number) => {
      offset += ms;
    },
  };
}

async function uploadAttachment(
  harness: TestAppHarness,
  owner: ReturnType<typeof makeOwnerPrincipal>,
  payload: string,
): Promise<{ id: string; bytes: Uint8Array }> {
  const bytes = new TextEncoder().encode(payload);
  const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
    filename: "revision-image.txt",
    mimeType: "text/plain",
    bytes,
  });
  return { id: uploaded.attachment.id, bytes };
}

async function downloadStatus(
  harness: TestAppHarness,
  attachmentId: string,
): Promise<number> {
  const res = await harness.instance.app.request(
    `http://localhost/api/v1/attachments/${attachmentId}/download`,
  );
  await res.arrayBuffer();
  return res.status;
}

describe("revision attachment durability and orphan GC protection", () => {
  test("article attachment removed from head survives orphan GC and restores with HTTP 200", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-rev-article-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const uploaded = await uploadAttachment(harness, owner, "article revision attachment bytes");
    const withAttachment = `Body before\n\n![img](/api/v1/attachments/${uploaded.id}/download)`;
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Revision attachment article",
      contentMarkdown: withAttachment,
      tags: [],
    });
    expect(
      (await harness.instance.kernel.blob.listObjectBlobs(owner.workspaceId, "document", doc.id))
        .some((binding) => binding.blobId === uploaded.id && binding.deletedAt === null),
    ).toBe(true);

    await harness.instance.services.document.updateDocument(owner, doc.id, {
      contentMarkdown: "Body after removal",
    });
    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.id);
    expect(await downloadStatus(harness, uploaded.id)).toBe(200);

    const restored = await harness.instance.services.document.restoreRevision(owner, doc.id, 1);
    expect(restored.contentMarkdown).toContain(uploaded.id);
    expect(
      (await harness.instance.kernel.blob.listObjectBlobs(owner.workspaceId, "document", doc.id))
        .some((binding) => binding.blobId === uploaded.id && binding.deletedAt === null),
    ).toBe(true);
    expect(await downloadStatus(harness, uploaded.id)).toBe(200);
  });

  test("outline revision restore rebuilds object_blobs bindings inside the restore transaction", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-rev-outline-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const uploaded = await uploadAttachment(harness, owner, "outline revision attachment bytes");
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Revision attachment outline",
      tags: [],
    });
    const node = await harness.instance.services.outline.createNode(owner, {
      documentId: doc.id,
      contentMarkdown: `Node with attachment ${uploaded.id}`,
      noteMarkdown: "",
    });
    const revisions = await harness.instance.services.document.listRevisions(owner, doc.id);
    let target:
      | Awaited<ReturnType<typeof harness.instance.kernel.proseTree.getRevisionById>>
      | undefined;
    for (const revision of revisions) {
      const full = await harness.instance.kernel.proseTree.getRevisionById(revision.id);
      if (full?.outlineSnapshot?.some((snap) => snap.id === node.id)) {
        target = full;
        break;
      }
    }
    expect(target).toBeDefined();

    await harness.instance.services.outline.updateNode(owner, node.id, {
      contentMarkdown: "Node without attachment",
    });
    expect(
      (await harness.instance.kernel.blob.listObjectBlobs(owner.workspaceId, "outline_node", node.id))
        .some((binding) => binding.blobId === uploaded.id && binding.deletedAt === null),
    ).toBe(false);

    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.id);

    await harness.instance.services.document.restoreRevision(
      owner,
      doc.id,
      target!.version,
    );
    expect(
      (await harness.instance.kernel.blob.listObjectBlobs(owner.workspaceId, "outline_node", node.id))
        .some((binding) => binding.blobId === uploaded.id && binding.deletedAt === null),
    ).toBe(true);
    expect(await downloadStatus(harness, uploaded.id)).toBe(200);
  });

  test("document_artifacts.sources_json attachment references are protected from orphan GC", async () => {
    const clock = makeAdvancingClock();
    const harness = await createTestApp({
      prefix: "inkade-rev-artifact-",
      inMemory: true,
      now: clock.now,
    });
    const owner = makeOwnerPrincipal();
    const uploaded = await uploadAttachment(harness, owner, "artifact source attachment bytes");
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Artifact source doc",
      contentMarkdown: "No inline attachment here",
      tags: [],
    });
    await harness.instance.kernel.blob.createDocumentArtifact(owner.workspaceId, {
      documentId: doc.id,
      title: "Artifact referencing attachment",
      htmlSource: "<html><body>artifact</body></html>",
      capabilities: { sources: true },
      sources: [{ kind: "attachment", attachmentId: uploaded.id as never }],
      fallbackMarkdown: "fallback",
      heightPx: 420,
      sha256: "artifact-sha",
    });

    clock.advanceMs(ONE_HOUR_MS);
    const sweep = await harness.instance.services.attachment.cleanupOrphans(owner);
    expect(sweep.deletedIds).not.toContain(uploaded.id);
    expect(await downloadStatus(harness, uploaded.id)).toBe(200);
    expect(
      await harness.instance.kernel.blob.getAttachmentById(
        owner.workspaceId,
        uploaded.id as never,
      ),
    ).not.toBeNull();
  });

  test("purged document records pending blob unlinks in-tx", async () => {
    const harness = await createTestApp({
      prefix: "inkade-rev-purge-drain-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const uploaded = await uploadAttachment(harness, owner, "purged document blob bytes");
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Purge pending unlink doc",
      contentMarkdown: `Contains ${uploaded.id}`,
      tags: [],
    });
    const purged = await harness.instance.services.document.purgeDocumentWithinTx(
      DEFAULT_WORKSPACE_ID,
      doc.id,
    );
    expect(purged.storageKeys).toContain(
      `${owner.workspaceId}/sha256/${new Bun.CryptoHasher("sha256")
        .update(new TextEncoder().encode("purged document blob bytes"))
        .digest("hex")
        .slice(0, 2)}/${new Bun.CryptoHasher("sha256")
        .update(new TextEncoder().encode("purged document blob bytes"))
        .digest("hex")}`,
    );
    const pending = await harness.instance.kernel.blob.listPendingBlobUnlinks(owner.workspaceId);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.some((entry) => entry.storageKey === purged.storageKeys[0])).toBe(true);
  });
});
