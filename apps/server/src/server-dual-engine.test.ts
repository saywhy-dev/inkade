import { afterEach, describe, expect, test } from "bun:test";
import type { InkadeEvent, OutlineNodeId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, subscribeInkadeEvents } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  startTestServer as startSharedTestServer,
} from "./test/harness.ts";

const startTestServer = (options?: { localAutoAuth?: boolean }) =>
  startSharedTestServer({
    prefix: "inkade-dual-engine-test-",
    localAutoAuth: options?.localAutoAuth ?? false,
  });

afterEach(cleanupAllTestServers);

async function waitFor<T>(
  predicate: () => T | undefined | null | false,
  timeoutMs = 3000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = predicate();
    if (value) return value;
    await Bun.sleep(20);
  }
  throw new Error("Timed out waiting for condition");
}

describe("DocumentService dual-engine guards", () => {
  test("guards outline dual-engine integrity, trashed states, daily restore collisions, subtree notes, and scoped backlink SSE", async () => {
    const { baseUrl } = await startTestServer({ localAutoAuth: true });
    const adminSdk = createInkadeClient({ baseUrl });

    const outlineCreated = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Architecture Outline Guard",
      tags: ["shared"],
    });
    const outlineId = outlineCreated.id;

    const n1 = await adminSdk.outlineNodes.create({
      documentId: outlineId,
      contentMarkdown: "Root milestone note check",
      noteMarkdown: "Detailed rationale on root node",
    });
    const n2 = await adminSdk.outlineNodes.create({
      documentId: outlineId,
      parentNodeId: n1.id,
      contentMarkdown: "Sub-task item",
      noteMarkdown: "Child note preserved during promote",
    });
    expect(n2.parentNodeId).toBe(n1.id);

    const directOverwriteRes = await fetch(`${baseUrl}/api/v1/documents/${outlineId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentMarkdown: "Raw markdown overwrite attempt" }),
    });
    expect(directOverwriteRes.status).toBe(400);

    const patchSectionOutlineRes = await fetch(`${baseUrl}/api/v1/documents/${outlineId}/patch-section`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        headingPath: "Root",
        mode: "replace",
        markdown: "Blocked",
      }),
    });
    expect(patchSectionOutlineRes.status).toBe(400);

    const promoteRes = await fetch(`${baseUrl}/api/v1/outline-nodes/${n1.id}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        title: "Promoted Architecture Spec",
        keepLinkInNode: false,
      }),
    });
    expect(promoteRes.status).toBe(201);
    const promoted = (await promoteRes.json()) as { article: { contentMarkdown: string } };
    expect(promoted.article.contentMarkdown).toContain("Detailed rationale on root node");
    expect(promoted.article.contentMarkdown).toContain("Child note preserved during promote");

    const docBeforeUpdate = await adminSdk.documents.get(outlineId);
    await adminSdk.outlineNodes.update(n2.id, { contentMarkdown: "Modified sub-task v3" });
    const afterUpdateNodes = await adminSdk.outlineNodes.list(outlineId);
    expect(afterUpdateNodes.some((n) => n.contentMarkdown.includes("Modified sub-task v3"))).toBe(true);

    const revRestoreRes = await fetch(
      `${baseUrl}/api/v1/documents/${outlineId}/revisions/${docBeforeUpdate.version}/restore`,
      { method: "POST" },
    );
    expect(revRestoreRes.status).toBe(200);
    const restoredNodes = await adminSdk.outlineNodes.list(outlineId);
    expect(restoredNodes.some((n) => n.contentMarkdown === "Sub-task item")).toBe(true);

    await adminSdk.documents.trash(outlineId);
    const trashedPatchRes = await fetch(`${baseUrl}/api/v1/documents/${outlineId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Should fail while trashed" }),
    });
    expect(trashedPatchRes.status).toBe(409);

    const trashedRevRestoreRes = await fetch(
      `${baseUrl}/api/v1/documents/${outlineId}/revisions/1/restore`,
      { method: "POST" },
    );
    expect(trashedRevRestoreRes.status).toBe(409);
    await adminSdk.documents.restore(outlineId);

    const dailyFirst = await adminSdk.documents.getDaily("2026-12-01");
    await adminSdk.documents.trash(dailyFirst.document.id);
    const dailySecond = await adminSdk.documents.getDaily("2026-12-01");
    expect(dailySecond.document.id).not.toBe(dailyFirst.document.id);

    const dailyCollisionRestore = await fetch(
      `${baseUrl}/api/v1/documents/${dailyFirst.document.id}/restore`,
      { method: "POST" },
    );
    expect(dailyCollisionRestore.status).toBe(409);

    const targetDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Original Scope Target",
      contentMarkdown: "# Original Scope Target\n\nCanonical doc.",
      tags: ["public"],
    });
    const allowedSrc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Allowed Backlink Source",
      contentMarkdown: "# Allowed Backlink Source\n\nSee [[Original Scope Target]].",
      tags: ["public"],
    });
    const forbiddenSrc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Forbidden Inbox Backlink",
      contentMarkdown: "# Forbidden Inbox Backlink\n\nSee [[Original Scope Target]].",
      tags: ["public"],
    });

    const { rawToken } = await adminSdk.tokens.create({
      name: "research-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });

    const sseEvents: InkadeEvent[] = [];
    let sseOpen = false;
    const sub = subscribeInkadeEvents(
      { baseUrl },
      {
        onOpen: () => {
          sseOpen = true;
        },
        onEvent: (evt) => {
          sseEvents.push(evt);
        },
      },
    );
    await waitFor(() => sseOpen);

    try {
      await scopedSdk.documents.update(targetDoc.id, {
        title: "Renamed Scope Target",
        syncBacklinks: true,
      });

      const allowedAfter = await adminSdk.documents.get(allowedSrc.id);
      const forbiddenAfter = await adminSdk.documents.get(forbiddenSrc.id);
      expect(allowedAfter.contentMarkdown).toContain("[[Renamed Scope Target]]");
      expect(forbiddenAfter.contentMarkdown).toContain("[[Original Scope Target]]");

      await waitFor(() =>
        sseEvents.find(
          (e) =>
            e.type === "entity.changed" &&
            e.payload.entity === "document" &&
            e.payload.action === "updated" &&
            e.documentId === allowedSrc.id,
        ),
      );
      expect(
        sseEvents.some(
          (e) =>
            e.type === "entity.changed" &&
            e.payload.entity === "document" &&
            e.payload.action === "updated" &&
            e.documentId === allowedSrc.id,
        ),
      ).toBe(true);
    } finally {
      sub.unsubscribe();
    }
  });

  test("P1-10: 10 concurrent outline mutations produce strictly monotonic versions with zero SQLITE_CONSTRAINT 500", async () => {
    const harness = await startTestServer({ localAutoAuth: true });
    const { baseUrl, instance } = harness;
    const adminSdk = createInkadeClient({ baseUrl });

    const outlineDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Concurrent Outline Versioning",
      tags: [],
    });
    const seedNode = await adminSdk.outlineNodes.create({
      documentId: outlineDoc.id,
      contentMarkdown: "Initial seed node",
    });

    const workspace = await instance.kernel.workspaceAuth.getWorkspaceById(outlineDoc.workspaceId);
    expect(workspace).not.toBeNull();
    const principal = {
      kind: "user" as const,
      userId: workspace!.ownerUserId,
      workspaceId: outlineDoc.workspaceId,
      workspaceRole: "owner" as const,
      scope: {
        permission: "admin" as const,
        spaceIds: "*" as const,
        includeDescendants: true,
        denyHardDelete: false,
        allowGovernanceMutation: true,
      },
      actorType: "human" as const,
      actorId: workspace!.ownerUserId,
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        instance.services.outline.batchMutate(principal, {
          documentId: outlineDoc.id,
          operations: [
            {
              op: "create",
              contentMarkdown: `Concurrent node ${idx}`,
              afterNodeId: seedNode.id,
            },
          ],
        }),
      ),
    );

    expect(results).toHaveLength(10);

    const updatedDoc = await adminSdk.documents.get(outlineDoc.id);
    // Initial v1 + 1 seed node (v2) + 10 concurrent batch mutations (v3..v12) = 12
    expect(updatedDoc.version).toBe(12);

    const revsRes = await fetch(`${baseUrl}/api/v1/documents/${outlineDoc.id}/revisions`);
    expect(revsRes.status).toBe(200);
    const { revisions } = (await revsRes.json()) as {
      revisions: Array<{ version: number }>;
    };
    const versions = revisions.map((r) => r.version).sort((a, b) => a - b);
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  test("P1-10: restoring outline revision syncs mirror cluster and prevents stale mirror writeback", async () => {
    const { baseUrl } = await startTestServer({ localAutoAuth: true });
    const adminSdk = createInkadeClient({ baseUrl });

    const docA = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Source Doc A",
      tags: [],
    });
    const docB = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Mirror Host Doc B",
      tags: [],
    });

    const nodeN = await adminSdk.outlineNodes.create({
      documentId: docA.id,
      contentMarkdown: "Original task text",
      checked: false,
    });
    const docAStateV2 = await adminSdk.documents.get(docA.id);

    const mirrorRes = await fetch(`${baseUrl}/api/v1/outline-nodes/${nodeN.id}/mirror`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetDocumentId: docB.id }),
    });
    expect(mirrorRes.status).toBe(201);
    const { node: mirrorM } = (await mirrorRes.json()) as { node: { id: OutlineNodeId } };

    // Modify N in Doc A (syncs "Modified task text" to M in Doc B)
    await adminSdk.outlineNodes.update(nodeN.id, { contentMarkdown: "Modified task text" });
    const bAfterEdit = await adminSdk.outlineNodes.list(docB.id);
    expect(bAfterEdit.find((n) => n.id === mirrorM.id)?.contentMarkdown).toBe("Modified task text");

    // Restore Doc A back to revision v2 ("Original task text")
    const restoreRes = await fetch(
      `${baseUrl}/api/v1/documents/${docA.id}/revisions/${docAStateV2.version}/restore`,
      { method: "POST" },
    );
    expect(restoreRes.status).toBe(200);

    // Mirror M in Doc B must already be synced back to "Original task text"
    const bAfterRestore = await adminSdk.outlineNodes.list(docB.id);
    expect(bAfterRestore.find((n) => n.id === mirrorM.id)?.contentMarkdown).toBe(
      "Original task text",
    );

    // Checking M in Doc B must NOT overwrite A with stale "Modified task text"
    await adminSdk.outlineNodes.update(mirrorM.id, { checked: true });
    const aAfterMirrorCheck = await adminSdk.outlineNodes.list(docA.id);
    const finalN = aAfterMirrorCheck.find((n) => n.id === nodeN.id);
    expect(finalN?.checked).toBe(true);
    expect(finalN?.contentMarkdown).toBe("Original task text");
  });
});
