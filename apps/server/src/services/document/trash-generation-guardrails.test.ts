import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  SYNC_MAX_PROTOCOL_VERSION,
  syncMutationOpSchema,
  type InkadeEvent,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../../app.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup, TINY_PNG_BYTES } from "../../test/harness.ts";
import { handleDocumentHardDelete } from "../sync/sync-push-document-helpers.ts";

registerAutoCleanup();

function makeSyncPushReq(mutations: readonly Record<string, unknown>[], clientId = "cli_guard") {
  return new Request("http://inkade.test/api/v1/sync/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      clientId,
      mutations,
    }),
  });
}

describe("trash generation guardrails", () => {
  test("persists trash generation across SQLite reopen without rotating on repeated trash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-trash-reopen-"));
    const dbPath = join(dir, "test.db");
    try {
      const app1 = createInkadeApp({
        dataDir: dir,
        dbPath,
        localAutoAuth: true,
        allowSignup: false,
        seedMode: "structure_only",
        useInlineMigrations: true,
        authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
      });
      await app1.ready;
      const owner = makeOwnerPrincipal();
      const created = await app1.services.document.createDocument(owner, {
        kind: "article",
        title: "Reopen persistence",
        contentMarkdown: "persist me",
        spaceId: DEFAULT_SPACE_IDS.research,
      });
      const first = await app1.services.document.trashDocument(owner, created.id);
      const replay = await app1.services.document.trashDocument(owner, created.id);
      expect(first.trashGeneration).toBeString();
      expect(replay.trashGeneration).toBe(first.trashGeneration);
      await app1.shutdown();

      const app2 = createInkadeApp({
        dataDir: dir,
        dbPath,
        localAutoAuth: true,
        allowSignup: false,
        seedMode: "structure_only",
        useInlineMigrations: true,
        authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
      });
      await app2.ready;
      try {
        const stored = await app2.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, created.id);
        expect(stored?.trashGeneration).toBe(first.trashGeneration);
        const list = await app2.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
          trashedOnly: true,
        });
        expect(list.find((d) => d.id === created.id)?.trashGeneration).toBe(first.trashGeneration);
        const repeated = await app2.kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, created.id);
        expect(repeated.trashGeneration).toBe(first.trashGeneration);
        expect(repeated.version).toBe(created.version);
      } finally {
        await app2.shutdown();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces strict REST query and Sync schema rules for document hard_delete only", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      kind: "article",
      title: "Strict delete params",
      contentMarkdown: "keep",
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const trashed = await instance.services.document.trashDocument(owner, doc.id);
    const uuid = trashed.trashGeneration!;

    for (const query of [
      "?hard=true",
      "?hard=true&expectedTrashGeneration=not-a-uuid",
      `?hard=false&expectedTrashGeneration=${uuid}`,
      `?expectedTrashGeneration=${uuid}`,
      "?hard=1",
      "?hard=yes",
      "?hard=",
      `?hard=true&expectedTrashGeneration=${uuid}&extra=1`,
    ]) {
      const res = await instance.fetch(
        new Request(`http://inkade.test/api/v1/documents/${doc.id}${query}`, { method: "DELETE" }),
      );
      expect(res.status).toBe(400);
    }

    // Soft delete still works via ?hard=false and omitted hard.
    const softFalse = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${doc.id}?hard=false`, { method: "DELETE" }),
    );
    expect(softFalse.status).toBe(200);
    const softDefault = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${doc.id}`, { method: "DELETE" }),
    );
    expect(softDefault.status).toBe(200);

    // Sync schema rejects orphan expectedTrashGeneration on non-hard_delete or non-document ops.
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "document",
        entityId: doc.id,
        transition: "trash",
        transitionParams: { expectedTrashGeneration: uuid },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "task",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transition: "hard_delete",
        transitionParams: { expectedTrashGeneration: uuid },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        op: "object.lifecycle",
        entityType: "task",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        transition: "hard_delete",
      }).success,
    ).toBe(true);

    // Direct unparsed call to handleDocumentHardDelete fails closed before reading the document.
    const getSpy = spyOn(instance.kernel.proseTree, "getDocumentById");
    try {
      const outcome = await handleDocumentHardDelete(
        {
          kernel: instance.kernel,
          sseHub: instance.sseHub,
          documentService: instance.services.document,
          outlineService: instance.services.outline,
        },
        owner,
        {
          op: "object.lifecycle",
          entityType: "document",
          entityId: doc.id,
          transition: "hard_delete",
        },
      ).then(() => null, (err: unknown) => err);
      expect(outcome).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(getSpy).not.toHaveBeenCalled();
    } finally {
      getSpy.mockRestore();
    }
  });

  test("preserves hidden-space 404, non-admin 403, denyHardDelete, absent no-op, and expectedVersion checks", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "Secret",
      slug: "secret-trash-test",
    });
    const doc = await instance.services.document.createDocument(owner, {
      kind: "article",
      title: "Secret trashed",
      contentMarkdown: "secret",
      spaceId: secretSpace.id,
    });
    const trashed = await instance.services.document.trashDocument(owner, doc.id);

    const outOfScope = await instance.services.token.createToken(owner, {
      name: "out-of-scope-admin",
      scope: {
        permission: "admin",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    const denyAdmin = await instance.services.token.createToken(owner, {
      name: "deny-hard-admin",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const writer = await instance.services.token.createToken(owner, {
      name: "writer",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });

    const wrongUuid = randomUUID();
    const restHidden = await instance.fetch(
      new Request(
        `http://inkade.test/api/v1/documents/${doc.id}?hard=true&expectedTrashGeneration=${wrongUuid}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${outOfScope.rawToken}` } },
      ),
    );
    expect(restHidden.status).toBe(404);
    expect(await restHidden.text()).not.toContain(trashed.trashGeneration!);

    const restDeny = await instance.fetch(
      new Request(
        `http://inkade.test/api/v1/documents/${doc.id}?hard=true&expectedTrashGeneration=${wrongUuid}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${denyAdmin.rawToken}` } },
      ),
    );
    expect(restDeny.status).toBe(403);
    expect(((await restDeny.json()) as { error?: { code?: string } }).error?.code).toBe("HARD_DELETE_BLOCKED");

    const restWriter = await instance.fetch(
      new Request(
        `http://inkade.test/api/v1/documents/${doc.id}?hard=true&expectedTrashGeneration=${wrongUuid}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${writer.rawToken}` } },
      ),
    );
    expect(restWriter.status).toBe(403);

    // Sync checks
    const syncPush = async (token: string, entityId: string, expectedTrashGeneration: string, expectedVersion?: number) => {
      const res = await instance.fetch(
        new Request("http://inkade.test/api/v1/sync/push", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            clientId: `cli_${randomUUID().slice(0, 8)}`,
            mutations: [
              {
                mutationId: `mut_${randomUUID().slice(0, 8)}`,
                clientId: "cli_check",
                clientSeq: 1,
                partitionKey: `doc:${entityId}`,
                createdAt: new Date().toISOString(),
                op: {
                  op: "object.lifecycle",
                  entityType: "document",
                  entityId,
                  transition: "hard_delete",
                  ...(expectedVersion !== undefined ? { expectedVersion } : {}),
                  transitionParams: { expectedTrashGeneration },
                },
              },
            ],
          }),
        }),
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { results: Array<{ status: string; errorCode?: string }> }).results[0];
    };

    expect(await syncPush(outOfScope.rawToken, doc.id, wrongUuid)).toMatchObject({
      status: "rejected",
      errorCode: "NOT_FOUND",
    });
    expect(await syncPush(denyAdmin.rawToken, doc.id, wrongUuid)).toMatchObject({
      status: "rejected",
      errorCode: "HARD_DELETE_BLOCKED",
    });
    expect(await syncPush(writer.rawToken, doc.id, wrongUuid)).toMatchObject({
      status: "rejected",
      errorCode: "FORBIDDEN",
    });

    const ownerAdmin = await instance.services.token.createToken(owner, {
      name: "owner-admin",
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: false,
      },
    });
    expect(await syncPush(ownerAdmin.rawToken, doc.id, trashed.trashGeneration!, trashed.version + 10)).toMatchObject({
      status: "rejected",
      errorCode: "VERSION_CONFLICT",
    });
    expect(await syncPush(ownerAdmin.rawToken, "doc_missing_01ARZ3NDEKTSV4RR", wrongUuid)).toMatchObject({
      status: "applied",
    });
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id)).not.toBeNull();
  });

  test("sync atomic group rollback discards purge cleanup, protects shared blobs, and avoids duplicate events", async () => {
    const harness = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const { instance, dataDir } = harness;
    const owner = makeOwnerPrincipal();
    const doc1 = await instance.services.document.createDocument(owner, {
      kind: "article",
      title: "Shared blob doc 1",
      contentMarkdown: "one",
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const doc2 = await instance.services.document.createDocument(owner, {
      kind: "article",
      title: "Shared blob doc 2",
      contentMarkdown: "two",
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    const att1 = await instance.services.attachment.uploadAttachment(owner, {
      filename: "shared-a.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
      bindTarget: { entityType: "document", entityId: doc1.id, role: "inline" },
    });
    const att2 = await instance.services.attachment.uploadAttachment(owner, {
      filename: "shared-b.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
      bindTarget: { entityType: "document", entityId: doc2.id, role: "inline" },
    });
    expect(att1.attachment.storageKey).toBe(att2.attachment.storageKey);
    const blobPath = join(dataDir, "attachments", att1.attachment.storageKey);
    expect(existsSync(blobPath)).toBe(true);

    const trashed1 = await instance.services.document.trashDocument(owner, doc1.id);
    const events: InkadeEvent[] = [];
    instance.sseHub.onPublish((ev) => events.push(ev));

    // Group fails on member 2 -> member 1 hard_delete rolls back completely (row, blob, events).
    const rollbackRes = await instance.fetch(
      makeSyncPushReq([
        {
          mutationId: "mut_grp_del",
          clientId: "cli_guard",
          clientSeq: 1,
          groupId: "grp_rollback",
          partitionKey: `doc:${doc1.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "document",
            entityId: doc1.id,
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: trashed1.trashGeneration },
          },
        },
        {
          mutationId: "mut_grp_fail",
          clientId: "cli_guard",
          clientSeq: 2,
          groupId: "grp_rollback",
          partitionKey: `doc:${doc2.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "document",
            entityId: doc2.id,
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: randomUUID() },
          },
        },
      ]),
    );
    expect(rollbackRes.status).toBe(200);
    const rollbackBody = (await rollbackRes.json()) as { results: Array<{ status: string }> };
    expect(rollbackBody.results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc1.id)).not.toBeNull();
    expect(existsSync(blobPath)).toBe(true);
    expect(
      events.filter((e) => e.type === "entity.changed" && e.payload.entityId === doc1.id && e.payload.action === "deleted"),
    ).toHaveLength(0);

    // Committing doc1 hard_delete removes doc1 while keeping doc2's shared blob bytes intact.
    const commitReq = makeSyncPushReq([
      {
        mutationId: "mut_commit_del",
        clientId: "cli_guard",
        clientSeq: 3,
        partitionKey: `doc:${doc1.id}`,
        createdAt: new Date().toISOString(),
        op: {
          op: "object.lifecycle",
          entityType: "document",
          entityId: doc1.id,
          transition: "hard_delete",
          transitionParams: { expectedTrashGeneration: trashed1.trashGeneration },
        },
      },
    ]);
    const commitRes = await instance.fetch(commitReq);
    expect(commitRes.status).toBe(200);
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc1.id)).toBeNull();
    expect(existsSync(blobPath)).toBe(true);
    const doc2Att = await instance.services.attachment.downloadAttachment(owner, att2.attachment.id);
    expect(doc2Att.bytes).toEqual(TINY_PNG_BYTES);
    expect(
      events.filter((e) => e.type === "entity.changed" && e.payload.entityId === doc1.id && e.payload.action === "deleted"),
    ).toHaveLength(1);

    // Replay + repeated non-replayed hard_delete emit zero duplicate delete events.
    await instance.fetch(
      makeSyncPushReq([
        {
          mutationId: "mut_commit_del",
          clientId: "cli_guard",
          clientSeq: 3,
          partitionKey: `doc:${doc1.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "document",
            entityId: doc1.id,
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: trashed1.trashGeneration },
          },
        },
        {
          mutationId: "mut_commit_del_repeat",
          clientId: "cli_guard",
          clientSeq: 4,
          partitionKey: `doc:${doc1.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.lifecycle",
            entityType: "document",
            entityId: doc1.id,
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: trashed1.trashGeneration },
          },
        },
      ]),
    );
    expect(
      events.filter((e) => e.type === "entity.changed" && e.payload.entityId === doc1.id && e.payload.action === "deleted"),
    ).toHaveLength(1);
  });
});
