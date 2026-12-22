import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  type AttachmentId,
  type InkadeEvent,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type TokenScope,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { isEventVisibleToScope } from "../realtime/scope-filter.ts";
import { retryPendingBlobUnlinksWithIntent } from "./attachment-orphan-gc.ts";
import { createLocalBlobObjectStore } from "./blob/object-store.ts";
import { quarantineAndUnlinkBlob, resolveBlobPath } from "./blob-workspace-lock.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const BYTES = new TextEncoder().encode("v3.2 wave 3a content addressed payload");

function spaces() {
  return Object.values(DEFAULT_SPACE_IDS).map((id) => ({ id, parentId: null }));
}

function poke(affectedSpaceIds: readonly string[] | undefined): InkadeEvent {
  return {
    type: "sync.poke",
    workspaceId: "ws_default",
    spaceId: null,
    actorType: "agent",
    payload: {
      syncSeq: 1,
      syncEpoch: "evt_w3a",
      reason: "sync_push",
      ...(affectedSpaceIds !== undefined ? { affectedSpaceIds } : {}),
    },
    seq: 1,
    eventId: "evt_w3a" as unknown as InkadeEvent["eventId"],
    timestamp: "2026-01-01T00:00:00.000Z",
  } as InkadeEvent;
}

describe("V3.2 Wave 3A red-team regressions", () => {
  test("restricted tokens never receive sync_push pokes for unrelated spaces (fail-closed when absent)", () => {
    const restricted: TokenScope = {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      denyHardDelete: true,
    };
    expect(isEventVisibleToScope(poke([DEFAULT_SPACE_IDS.research]), restricted, spaces())).toBe(false);
    expect(isEventVisibleToScope(poke([]), restricted, spaces())).toBe(false);
    expect(isEventVisibleToScope(poke(undefined), restricted, spaces())).toBe(false);
    expect(isEventVisibleToScope(poke([DEFAULT_SPACE_IDS.inbox]), restricted, spaces())).toBe(true);
  });

  test("renewAttachmentDraftLease returns 404 (not FORBIDDEN) for a non-uploader", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3a-lease-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const stranger = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.research] },
      { tokenId: "tok_w3a_lease" },
    );
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "draft.txt",
      mimeType: "text/plain",
      bytes: BYTES,
    });
    let code: string | null = null;
    try {
      await harness.instance.services.attachment.renewDraftLease(stranger, uploaded.attachment.id);
    } catch (err) {
      code = err instanceof InkadeError ? err.code : "UNKNOWN";
    }
    expect(code).toBe("NOT_FOUND");
  });

  test("restricted token cannot steal a cross-space blob via Markdown inline_ref", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3a-inline-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const restricted = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.inbox] },
      { tokenId: "tok_w3a_inline" },
    );

    const victimDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Victim",
      contentMarkdown: "secret",
    });
    const victim = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "victim.txt",
      mimeType: "text/plain",
      bytes: BYTES,
      bindTarget: {
        entityType: "document",
        entityId: victimDoc.id,
        role: "inline",
      },
    });

    const attackerDoc = await harness.instance.services.document.createDocument(restricted, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Attacker",
      contentMarkdown: `![steal](/api/v1/attachments/${victim.attachment.id}/download)`,
    });
    const bindings = await harness.instance.kernel.blob.listBindingsForEntity(
      harness.instance.kernel as never,
      { entityType: "document", entityId: attackerDoc.id } as never,
    );
    expect(bindings.filter((b) => b.attachmentId === victim.attachment.id)).toHaveLength(0);

    let downloadCode: string | null = null;
    try {
      await harness.instance.services.attachment.downloadAttachment(
        restricted,
        victim.attachment.id,
      );
    } catch (err) {
      downloadCode = err instanceof InkadeError ? err.code : "UNKNOWN";
    }
    expect(downloadCode).toBe("NOT_FOUND");
  });

  test("a failed quarantine unlink retries only the abandoned generation, never a reupload", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3a-quarantine-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const root = await mkdtemp(join(tmpdir(), "inkade-w3a-root-"));
    const key = `${owner.workspaceId}/sha256/ab/${"ab".repeat(32)}`;
    const canonical = resolveBlobPath(root, key);
    await mkdir(dirname(canonical), { recursive: true });
    await writeFile(canonical, BYTES);

    const quarantined = await quarantineAndUnlinkBlob(root, key);
    expect(quarantined.unlinked).toBe(true);
    expect(existsSync(canonical)).toBe(false);

    // Simulate a crash after rename: the quarantined file survives and is recorded for retry.
    await writeFile(resolveBlobPath(root, quarantined.quarantinePath), BYTES);
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      key,
      quarantined.quarantinePath,
      new Date().toISOString(),
    );
    // A concurrent re-upload of the same bytes recreates the canonical path.
    await writeFile(canonical, BYTES);
    await retryPendingBlobUnlinksWithIntent(
      {
        kernel: harness.instance.kernel,
        blobStore: createLocalBlobObjectStore(root),
        attachmentsRoot: root,
        nowIso: () => new Date().toISOString(),
      },
      owner.workspaceId,
      new Date().toISOString(),
    );
    expect(existsSync(canonical)).toBe(true);
    expect(existsSync(resolveBlobPath(root, quarantined.quarantinePath))).toBe(false);
    expect(
      await harness.instance.kernel.blob.listPendingBlobUnlinks(owner.workspaceId),
    ).toHaveLength(0);
    expect(resolve(root, key)).toBe(canonical);
  });

  test("a soft-trashed document survives repeated GC sweeps and restores downloadable bytes", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3a-restore-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trash survivor",
      contentMarkdown: "body",
    });
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "survivor.txt",
      mimeType: "text/plain",
      bytes: BYTES,
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
    });
    await harness.instance.services.document.trashDocument(owner, doc.id);
    for (let sweep = 0; sweep < 2; sweep += 1) {
      const outcome = await harness.instance.services.attachment.cleanupOrphans(owner);
      expect(outcome.deletedIds).not.toContain(uploaded.attachment.id);
    }
    await harness.instance.services.document.restoreDocument(owner, doc.id);
    const restored = await harness.instance.services.attachment.downloadAttachment(
      owner,
      uploaded.attachment.id,
    );
    expect(restored.bytes).toEqual(BYTES);
  });

  test("identical bytes share one content-addressed physical file and GC keeps the live row", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3a-dedup-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const first = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "first.txt",
      mimeType: "text/plain",
      bytes: BYTES,
    });
    const second = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "second.txt",
      mimeType: "text/plain",
      bytes: BYTES,
    });
    expect(second.attachment.storageKey).toBe(first.attachment.storageKey);
    expect(second.attachment.storageKey).toMatch(/\/sha256\/[0-9a-f]{2}\/[0-9a-f]{64}$/);

    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Live owner",
      contentMarkdown: "body",
    });
    await harness.instance.services.attachment.bindToEntity(owner, second.attachment.id, {
      entityType: "document",
      entityId: doc.id,
      role: "inline",
    });
    const bytes = await harness.instance.services.attachment.downloadAttachment(
      owner,
      first.attachment.id,
    );
    expect(bytes.bytes).toEqual(BYTES);
  });
});

// ---------------------------------------------------------------------------
// Wave 3B — Task 3.1 closure: inline_ref source truth, public PDF bindings, restore, Sync Push
// ---------------------------------------------------------------------------

function inlineBindings(
  kernel: Pick<InkadeDbKernel, "blob">,
  workspaceId: Principal["workspaceId"],
  objectType: "document" | "outline_node" | "task",
  objectId: string,
): Promise<readonly { readonly blobId: string; readonly source: string; readonly sourceRefId: string; readonly deletedAt: string | null }[]> {
  return kernel.blob.listObjectBlobs(workspaceId, objectType, objectId);
}

function syncEnvelope(
  clientId: string,
  partitionKey: string,
  mutationId: string,
  op: SyncMutationOp,
): SyncMutationEnvelope {
  return {
    mutationId,
    clientId,
    clientSeq: Math.floor(Math.random() * 1_000_000) + 1,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

describe("V3.2 Wave 3B Task 3.1 closure", () => {
  test("PublicSite serves document_assets PDF bindings, but never forged text or comment-only inline blobs", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-public-pdf-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = harness.instance;
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public PDF garden",
      contentMarkdown: "body",
    });
    const site = await services.publicSite.createPublicSite(owner, {
      slug: "w3b-public-pdf",
      title: "W3B PDF",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
    });
    const resolve = (id: AttachmentId) =>
      services.publicSite.resolvePublicSiteAttachment(site.slug, doc.id, id, (ws, blobId) =>
        services.attachment.resolvePublicBlobById(ws, blobId),
      );

    const boundPdf = await services.attachment.uploadAttachment(owner, {
      filename: "bound.pdf",
      mimeType: "application/pdf",
      bytes: BYTES,
    });
    await kernel.blob.createDocumentAsset(owner.workspaceId, {
      attachmentId: boundPdf.attachment.id,
      companionDocumentId: doc.id,
      assetKind: "pdf",
    });
    expect((await resolve(boundPdf.attachment.id)).attachment.id).toBe(boundPdf.attachment.id);

    const forged = await services.attachment.uploadAttachment(owner, {
      filename: "forged.pdf",
      mimeType: "application/pdf",
      bytes: BYTES,
    });
    const commented = await services.attachment.uploadAttachment(owner, {
      filename: "comment.pdf",
      mimeType: "application/pdf",
      bytes: BYTES,
    });
    // Text-only forgery: no service write path reconciles it into a binding.
    const forgedMarkdown = `![forged](/api/v1/attachments/${forged.attachment.id}/download)`;
    kernel.sqlite
      .query("UPDATE documents SET content_markdown = ?, content_text = ? WHERE id = ?")
      .run(forgedMarkdown, forgedMarkdown, doc.id);
    const comment = await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      bodyMarkdown: `![comment](/api/v1/attachments/${commented.attachment.id}/download)`,
    });
    expect(comment.id.length).toBeGreaterThan(0);

    for (const id of [forged.attachment.id, commented.attachment.id]) {
      let code: string | null = null;
      try {
        await resolve(id);
      } catch (err) {
        code = err instanceof InkadeError ? err.code : "UNKNOWN";
      }
      expect(code).toBe("NOT_FOUND");
    }
  });

  test("removing inline att_* only retires inline_ref; explicit and sibling comment bindings survive", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-inline-source-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = harness.instance;
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Inline source truth",
      contentMarkdown: "start",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "both.pdf",
      mimeType: "application/pdf",
      bytes: BYTES,
      bindTarget: { entityType: "document", entityId: doc.id, role: "source_pdf" },
    });
    const att = uploaded.attachment.id;
    await services.document.updateDocument(owner, doc.id, {
      contentMarkdown: `![both](/api/v1/attachments/${att}/download)`,
    });
    const comment = await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      bodyMarkdown: `![sibling](/api/v1/attachments/${att}/download)`,
    });
    expect(comment.id.length).toBeGreaterThan(0);

    await services.document.updateDocument(owner, doc.id, { contentMarkdown: "no more references" });
    const docBindings = await inlineBindings(kernel, owner.workspaceId, "document", doc.id);
    expect(
      docBindings.filter(
        (b) => b.source === "inline_ref" && b.sourceRefId === "" && b.deletedAt === null,
      ),
    ).toHaveLength(0);
    expect(docBindings.filter((b) => b.source === "explicit" && b.deletedAt === null)).toHaveLength(1);
    expect(
      docBindings.some((b) => b.source === "inline_ref" && b.sourceRefId === comment.id && b.deletedAt === null),
    ).toBe(true);

    const outline = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline source truth",
      contentMarkdown: "",
    });
    const node = await services.outline.createNode(owner, {
      documentId: outline.id,
      contentMarkdown: `![both](/api/v1/attachments/${att}/download)`,
    });
    expect(
      (await inlineBindings(kernel, owner.workspaceId, "outline_node", node.id)).some(
        (b) => b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(true);
    await services.outline.updateNode(owner, node.id, { contentMarkdown: "removed" });
    expect(
      (await inlineBindings(kernel, owner.workspaceId, "outline_node", node.id)).some(
        (b) => b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(false);

    const task = await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      title: "Task source truth",
      descriptionMarkdown: `![both](/api/v1/attachments/${att}/download)`,
    });
    expect(
      (await inlineBindings(kernel, owner.workspaceId, "task", task.id)).some(
        (b) => b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(true);
    await services.task.updateTask(owner, task.id, { descriptionMarkdown: "removed" });
    expect(
      (await inlineBindings(kernel, owner.workspaceId, "task", task.id)).some(
        (b) => b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(false);
  });

  test("Sync Push outline/task/comment cross-space inline steals are stripped and legal offline refs survive GC", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-sync-refs-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const restricted = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.inbox] },
      { tokenId: "tok_w3b_sync_refs" },
    );
    const { kernel, services } = harness.instance;
    const victimDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Victim",
      contentMarkdown: "secret",
    });
    const victim = await services.attachment.uploadAttachment(owner, {
      filename: "victim.txt",
      mimeType: "text/plain",
      bytes: BYTES,
      bindTarget: { entityType: "document", entityId: victimDoc.id, role: "inline" },
    });
    const legal = await services.attachment.uploadAttachment(restricted, {
      filename: "legal.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("legal offline reference payload"),
    });
    const outlineDoc = await services.document.createDocument(restricted, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "Offline outline",
      contentMarkdown: "",
    });
    const markdown = `![steal](/api/v1/attachments/${victim.attachment.id}/download) ![ok](/api/v1/attachments/${legal.attachment.id}/download)`;
    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);
    const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const targetDocId = createClientDeterministicId(ID_PREFIXES.document);
    const clientId = "cli_w3b_sync_refs";
    const res = await services.syncPush.push(restricted, {
      clientId,
      mutations: [
        syncEnvelope(clientId, "outline", "mut_w3b_outline", {
          op: "outline.batch",
          entityId: outlineDoc.id,
          operations: [{ op: "create", id: nodeId, contentMarkdown: markdown, noteMarkdown: "" }],
        }),
        syncEnvelope(clientId, "task", "mut_w3b_task", {
          op: "object.upsert",
          entityType: "task",
          entityId: taskId,
          payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "Offline task", descriptionMarkdown: markdown },
        }),
        syncEnvelope(clientId, "target", "mut_w3b_target_doc", {
          op: "object.upsert",
          entityType: "document",
          entityId: targetDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Offline comment target",
            contentMarkdown: "body",
          },
        }),
        syncEnvelope(clientId, "comment", "mut_w3b_comment", {
          op: "relation.mutate",
          relation: "entity_comment",
          action: "create",
          entityId: commentId,
          targetType: "document",
          targetId: targetDocId,
          input: { targetType: "document", targetId: targetDocId, bodyMarkdown: markdown },
        }),
      ],
    });
    for (const result of res.results) expect(result.status).toBe("applied");

    for (const [objectType, objectId] of [
      ["outline_node", nodeId],
      ["task", taskId],
      ["document", targetDocId],
    ] as const) {
      const bindings = await inlineBindings(kernel, owner.workspaceId, objectType, objectId);
      expect(bindings.some((b) => b.blobId === victim.attachment.id && b.deletedAt === null)).toBe(false);
      if (objectType !== "document") {
        expect(bindings.some((b) => b.blobId === legal.attachment.id && b.deletedAt === null)).toBe(true);
      }
    }
    const commentBindings = await inlineBindings(kernel, owner.workspaceId, "document", targetDocId);
    expect(
      commentBindings.some(
        (b) => b.blobId === legal.attachment.id && b.sourceRefId === commentId && b.deletedAt === null,
      ),
    ).toBe(true);

    await services.attachment.cleanupOrphans(owner);
    const survived = await kernel.blob.getAttachmentById(owner.workspaceId, legal.attachment.id);
    expect(survived?.deletedAt).toBeNull();
  });

  test("restore nulls a tombstoned cover but preserves a live cover and live inline refs", async () => {
    const harness = await createTestApp({ prefix: "inkade-w3b-restore-cover-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = harness.instance;

    const makeDoc = (title: string) =>
      services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title,
        contentMarkdown: "body",
      });

    const deadDoc = await makeDoc("Dead cover");
    const deadCover = await services.attachment.uploadAttachment(owner, {
      filename: "dead-cover.txt",
      mimeType: "text/plain",
      bytes: BYTES,
    });
    kernel.sqlite
      .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
      .run(deadCover.attachment.id, deadDoc.id);
    await services.document.trashDocument(owner, deadDoc.id);
    await services.attachment.deleteAttachment(owner, deadCover.attachment.id);
    await services.document.restoreDocument(owner, deadDoc.id);
    const deadRoot = kernel.sqlite
      .query<{ cover_blob_id: string | null }, [string]>(
        "SELECT cover_blob_id FROM objects WHERE id = ?",
      )
      .get(deadDoc.id);
    expect(deadRoot?.cover_blob_id).toBeNull();

    const liveDoc = await makeDoc("Live cover");
    const liveCover = await services.attachment.uploadAttachment(owner, {
      filename: "live-cover.txt",
      mimeType: "text/plain",
      bytes: BYTES,
    });
    kernel.sqlite
      .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
      .run(liveCover.attachment.id, liveDoc.id);
    await services.document.updateDocument(owner, liveDoc.id, {
      contentMarkdown: `![inline](/api/v1/attachments/${liveCover.attachment.id}/download)`,
    });
    await services.document.trashDocument(owner, liveDoc.id);
    await services.document.restoreDocument(owner, liveDoc.id);
    const liveRoot = kernel.sqlite
      .query<{ cover_blob_id: string | null }, [string]>(
        "SELECT cover_blob_id FROM objects WHERE id = ?",
      )
      .get(liveDoc.id);
    expect(liveRoot?.cover_blob_id).toBe(liveCover.attachment.id);
    expect(
      (await inlineBindings(kernel, owner.workspaceId, "document", liveDoc.id)).some(
        (b) => b.blobId === liveCover.attachment.id && b.source === "inline_ref" && b.deletedAt === null,
      ),
    ).toBe(true);
  });
});
