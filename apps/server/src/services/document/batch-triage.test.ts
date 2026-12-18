import { describe, expect, spyOn, test } from "bun:test";
import { asDocumentId, BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS, type TokenScope } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

async function createToken(
  instance: Awaited<ReturnType<typeof createTestApp>>["instance"],
  name: string,
  scope: Omit<TokenScope, "includeDescendants" | "denyHardDelete"> &
    Partial<Pick<TokenScope, "includeDescendants" | "denyHardDelete">>,
): Promise<string> {
  const { rawToken } = await instance.services.token.createToken(makeOwnerPrincipal(), {
    name,
    scope: {
      includeDescendants: true,
      denyHardDelete: false,
      ...scope,
    },
  });
  return rawToken;
}

describe("POST /api/v1/documents/batch-triage", () => {
  test("archives in place without changing spaceId or markedUnread, and supports explicit move + archive", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-happy-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();

    const clipInInbox = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Unread inbox clip",
      contentMarkdown: "Keep my unread flag",
      tags: ["reading"],
    });
    await instance.services.document.updateDocument(owner, clipInInbox.id, {
      triage: { markedUnread: true },
    });
    const noteInInbox = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Inbox note",
      contentMarkdown: "Stay in inbox",
      tags: ["reading"],
    });

    const archiveRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentIds: [clipInInbox.id, noteInInbox.id],
        triage: { archived: true },
      }),
    });
    expect(archiveRes.status).toBe(200);
    const archiveBody = (await archiveRes.json()) as {
      updatedCount: number;
      documents: Array<{ id: string; spaceId: string; triage?: { archived?: boolean; markedUnread?: boolean } }>;
    };
    expect(archiveBody.updatedCount).toBe(2);

    const reloadedClip = await instance.services.document.getDocument(owner, clipInInbox.id);
    const reloadedNote = await instance.services.document.getDocument(owner, noteInInbox.id);
    expect(reloadedClip.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(reloadedClip.triage?.archived).toBe(true);
    expect(reloadedClip.triage?.markedUnread).toBe(true);
    expect(reloadedNote.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(reloadedNote.triage?.archived).toBe(true);

    // Explicit move + archive
    const moveRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentIds: [clipInInbox.id],
        spaceId: DEFAULT_SPACE_IDS.research,
        triage: { archived: true },
      }),
    });
    expect(moveRes.status).toBe(200);
    const movedClip = await instance.services.document.getDocument(owner, clipInInbox.id);
    expect(movedClip.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(movedClip.triage?.archived).toBe(true);
    expect(movedClip.triage?.markedUnread).toBe(true);
  });

  test("repeated archive is an idempotent no-op: no write, no version/updatedAt bump, no SSE/audit/wake noise", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-idempotent-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();
    const wakeSpy = spyOn(instance.services.wake, "claimUnownedForDocumentWrite");
    try {
      const doc = await instance.services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Archive me twice",
        contentMarkdown: "body",
        tags: [],
      });
      const documentEvents: unknown[] = [];
      instance.sseHub.onPublish((event) => {
        if (
          event.type === "entity.changed" &&
          event.payload.entity === "document" &&
          event.payload.entityId === doc.id
        ) {
          documentEvents.push(event);
        }
      });
      const postArchive = () =>
        app.request("/api/v1/documents/batch-triage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ documentIds: [doc.id], triage: { archived: true } }),
        });

      const first = await postArchive();
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { updatedCount: number };
      expect(firstBody.updatedCount).toBe(1);
      const afterFirst = await instance.services.document.getDocument(owner, doc.id);
      expect(wakeSpy).toHaveBeenCalledTimes(1);
      const sseAfterFirst = documentEvents.length;

      const second = await postArchive();
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as {
        updatedCount: number;
        documents: Array<{ id: string }>;
      };
      expect(secondBody.updatedCount).toBe(0);
      expect(secondBody.documents).toEqual([]);
      const afterSecond = await instance.services.document.getDocument(owner, doc.id);
      expect(afterSecond.version).toBe(afterFirst.version);
      expect(afterSecond.updatedAt).toBe(afterFirst.updatedAt);
      expect(wakeSpy).toHaveBeenCalledTimes(1);
      expect(documentEvents.length).toBe(sseAfterFirst);
    } finally {
      wakeSpy.mockRestore();
    }
  });

  test("allows an allowedEntityTypes: [document] write token to move and archive documents", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-doc-only-token-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Document-only token move",
      contentMarkdown: "body",
      tags: ["reading"],
    });
    const docOnlyToken = await createToken(instance, "doc-only-writer", {
      permission: "write",
      spaceIds: "*",
      allowedEntityTypes: ["document"],
    });

    const res = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${docOnlyToken}`,
      },
      body: JSON.stringify({
        documentIds: [doc.id],
        spaceId: DEFAULT_SPACE_IDS.research,
        triage: { archived: true },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { updatedCount: number };
    expect(body.updatedCount).toBe(1);
    const moved = await instance.services.document.getDocument(owner, doc.id);
    expect(moved.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(moved.triage?.archived).toBe(true);
  });

  test("single-document PATCH to a missing target space returns Space not found", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-missing-space-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Missing space target",
      contentMarkdown: "body",
      tags: [],
    });

    const res = await app.request(`/api/v1/documents/${doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spaceId: "spc_does_not_exist", triage: { archived: true } }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe("NOT_FOUND");
    expect(body.error?.message).toBe('Space "spc_does_not_exist" not found');
  });

  test("rejects archived or missing target space for both batch-triage and single-doc PATCH without mutating document", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-target-space-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();

    const tempSpace = await instance.services.space.createSpace(owner, { name: "Archived Target" });
    await instance.services.space.archiveSpace(owner, tempSpace.id);

    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Must not move to archived space",
      contentMarkdown: "body",
      tags: [],
    });

    const batchRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentIds: [doc.id],
        spaceId: tempSpace.id,
        triage: { archived: true },
      }),
    });
    expect(batchRes.status).toBe(409);

    const singleRes = await app.request(`/api/v1/documents/${doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId: tempSpace.id,
        triage: { archived: true },
      }),
    });
    expect(singleRes.status).toBe(409);

    const reloaded = await instance.services.document.getDocument(owner, doc.id);
    expect(reloaded.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(reloaded.triage?.archived ?? false).toBe(false);
  });

  test("enforces 6-mouth scope permission matrix and rolls back atomically when any item is unauthorized", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-scope-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();

    const allowedDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Allowed clip",
      contentMarkdown: "body",
      tags: ["allowed"],
    });
    const secretDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Secret research clip",
      contentMarkdown: "secret",
      tags: ["secret"],
    });

    const readToken = await createToken(instance, "read-only", { permission: "read", spaceIds: "*" });
    const appendToken = await createToken(instance, "append-only", { permission: "append", spaceIds: "*" });
    const inboxOnlyToken = await createToken(instance, "inbox-only", { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.inbox] });
    const tagToken = await createToken(instance, "tag-only", { permission: "write", spaceIds: "*", tagAllowlist: ["allowed"] });
    const taskOnlyToken = await createToken(instance, "task-only", { permission: "write", spaceIds: "*", allowedEntityTypes: ["task"] });
    const trustToken = await createToken(instance, "trust-only", { permission: "write", spaceIds: "*", allowedTrustTiers: ["owner_authored"] });

    const postBatch = (token: string, body: Record<string, unknown>) =>
      app.request("/api/v1/documents/batch-triage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

    expect((await postBatch(readToken, { documentIds: [allowedDoc.id], triage: { archived: true } })).status).toBe(403);
    expect((await postBatch(appendToken, { documentIds: [allowedDoc.id], triage: { archived: true } })).status).toBe(403);

    // Mixed batch: 1 allowed + 1 out-of-scope -> fails closed (404) AND does not archive allowedDoc
    const mixedSpaceRes = await postBatch(inboxOnlyToken, {
      documentIds: [allowedDoc.id, secretDoc.id],
      triage: { archived: true },
    });
    expect(mixedSpaceRes.status).toBe(404);

    // Moving allowedDoc into out-of-scope target space -> fails closed (404)
    const moveOutOfScopeRes = await postBatch(inboxOnlyToken, {
      documentIds: [allowedDoc.id],
      spaceId: DEFAULT_SPACE_IDS.research,
      triage: { archived: true },
    });
    expect(moveOutOfScopeRes.status).toBe(404);

    // Tag-restricted token on mixed batch -> fails closed (404)
    expect((await postBatch(tagToken, { documentIds: [allowedDoc.id, secretDoc.id], triage: { archived: true } })).status).toBe(404);

    // Entity-type-restricted token -> fails closed (403)
    expect((await postBatch(taskOnlyToken, { documentIds: [allowedDoc.id], triage: { archived: true } })).status).toBe(403);

    // Trust-tier-restricted token: create an agent_unverified doc and verify rejection
    const writeToken = await createToken(instance, "agent-writer", {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    });
    const agentCreateRes = await app.request("/api/v1/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${writeToken}` },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Agent created clip",
        contentMarkdown: "agent",
      }),
    });
    expect(agentCreateRes.status).toBe(201);
    const { document: agentDoc } = (await agentCreateRes.json()) as { document: { id: string } };
    expect((await postBatch(trustToken, { documentIds: [allowedDoc.id, agentDoc.id], triage: { archived: true } })).status).toBe(404);

    // Verify allowedDoc is still untouched after all failed mixed attempts
    const stillUnarchived = await instance.services.document.getDocument(owner, allowedDoc.id);
    expect(stillUnarchived.triage?.archived ?? false).toBe(false);
    expect(stillUnarchived.spaceId).toBe(DEFAULT_SPACE_IDS.inbox);
  });

  test("atomically rolls back commit when a document becomes trashed between prepare and commit, and enforces max batch cap", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-rollback-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();

    const docA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Doc A",
      contentMarkdown: "A",
      tags: [],
    });
    const docB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Doc B",
      contentMarkdown: "B",
      tags: [],
    });

    // Prepare succeeds while both docs are active
    const prepared = await instance.services.document.prepareBatchTriageDocuments(owner, {
      documentIds: [docA.id, docB.id],
      triage: { archived: true },
    });

    // Trash docB before commit runs -> docA update must roll back inside single SQLite tx
    await instance.services.document.trashDocument(owner, docB.id);
    await expectInkadeError(
      instance.services.document.commitBatchTriageDocuments(owner, prepared),
      { code: "NOT_FOUND" },
    );

    const reloadedA = await instance.services.document.getDocument(owner, docA.id);
    expect(reloadedA.triage?.archived ?? false).toBe(false);

    // Over-cap (> 100 items) rejected with 400
    const tooManyIds = Array.from({ length: BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS + 1 }, (_, i) =>
      asDocumentId(`doc_overflow_${i}`),
    );
    const overflowRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentIds: tooManyIds, triage: { archived: true } }),
    });
    expect(overflowRes.status).toBe(400);
  });

  test("rejects batch-triage atomically with 409 VERSION_CONFLICT when any expectedVersions entry is stale", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-batch-triage-version-",
      inMemory: true,
    });
    const app = instance.app;
    const owner = makeOwnerPrincipal();
    const fresh = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Fresh Clip",
      contentMarkdown: "Fresh",
      tags: [],
    });
    const stale = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Stale Clip",
      contentMarkdown: "Stale",
      tags: [],
    });
    await instance.services.document.updateDocument(owner, stale.id, {
      title: "Remote Updated Clip",
      expectedVersion: stale.version,
    });

    const conflictRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentIds: [fresh.id, stale.id],
        expectedVersions: { [fresh.id]: fresh.version, [stale.id]: stale.version },
        triage: { archived: true },
      }),
    });
    expect(conflictRes.status).toBe(409);
    const body = (await conflictRes.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("VERSION_CONFLICT");

    // Atomic rollback: fresh doc must remain unarchived too
    expect((await instance.services.document.getDocument(owner, fresh.id)).triage?.archived ?? false).toBe(false);

    // Matching expectedVersions succeeds cleanly
    const currentStale = await instance.services.document.getDocument(owner, stale.id);
    const okRes = await app.request("/api/v1/documents/batch-triage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        documentIds: [fresh.id, stale.id],
        expectedVersions: { [fresh.id]: fresh.version, [stale.id]: currentStale.version },
        triage: { archived: true },
      }),
    });
    expect(okRes.status).toBe(200);
    expect((await instance.services.document.getDocument(owner, fresh.id)).triage?.archived).toBe(true);
    expect((await instance.services.document.getDocument(owner, stale.id)).triage?.archived).toBe(true);
  });
});
