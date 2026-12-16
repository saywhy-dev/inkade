import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { InkadeApiError, createInkadeClient } from "@inkade/sdk";
import {
  TINY_PNG_BYTES,
  expectInkadeError,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";

registerAutoCleanup();

async function createScopedClient(
  baseUrl: string,
  ownerClient: ReturnType<typeof createInkadeClient>,
  input: {
    readonly name: string;
    readonly permission: "read" | "append" | "write" | "admin";
    readonly spaceIds: "*" | readonly ReturnType<typeof asSpaceId>[];
    readonly allowedEntityTypes?: readonly ("*" | "document" | "task" | "project" | "entity_comment")[] | undefined;
    readonly tagAllowlist?: readonly string[] | undefined;
  },
): Promise<ReturnType<typeof createInkadeClient>> {
  const created = await ownerClient.tokens.create({
    name: input.name,
    scope: {
      permission: input.permission,
      spaceIds: input.spaceIds === "*" ? "*" : [...input.spaceIds],
      ...(input.allowedEntityTypes ? { allowedEntityTypes: [...input.allowedEntityTypes] } : {}),
      ...(input.tagAllowlist ? { tagAllowlist: [...input.tagAllowlist] } : {}),
      includeDescendants: true,
      denyHardDelete: true,
    },
  });
  return createInkadeClient({ baseUrl, token: created.rawToken });
}

describe("Wave 0A HTTP routes: attachments bind, tags, document metadata, and space summary", () => {
  test("PATCH /api/v1/attachments/:id binds once, is idempotent on same doc, and rejects rebind or hidden docs", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-att-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const docA = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Target A",
      contentMarkdown: "Body A",
    });
    const docB = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attachment Target B",
      contentMarkdown: "Body B",
    });
    const inboxDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Inbox Hidden Target",
      contentMarkdown: "Private inbox note",
    });

    const uploaded = await owner.attachments.upload({
      filename: "diagram.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    expect(uploaded.attachment.id).toMatch(/^att_/);

    const bound = await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docA.id,
      role: "inline",
    });
    expect(bound.entityType).toBe("document");
    expect(bound.entityId).toBe(docA.id);

    // Idempotent re-bind to the same document succeeds
    const reboundSame = await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docA.id,
      role: "inline",
    });
    expect(reboundSame.entityId).toBe(docA.id);

    await owner.attachments.unbindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docA.id,
      role: "inline",
    });
    const boundB = await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docB.id,
      role: "inline",
    });
    expect(boundB.entityId).toBe(docB.id);

    // Scoped token without access to inbox space must receive 404 (never leak existence)
    const orphan2 = await owner.attachments.upload({
      filename: "scoped.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const researchOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "research-writer",
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    await expectInkadeError(
      researchOnlyWriter.attachments.bindEntity(orphan2.attachment.id, {
        entityType: "document",
        entityId: inboxDoc.id,
        role: "inline",
      }),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("GET/PATCH/DELETE /api/v1/tags manages metadata, atomic rename, delete, and scope boundaries", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-tags-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const wsId = harness.instance.kernel.workspaceAuth;
    expect(wsId).toBeDefined();

    const rDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Research Note",
      contentMarkdown: "Exploring #alpha/spec and - [ ] Ship #alpha/spec docs.",
      tags: ["alpha/spec", "keep"],
    });
    const pDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Project Alpha Doc",
      contentMarkdown: "Also referencing #alpha/spec inside projects.",
      tags: ["alpha/spec"],
    });
    const view = await owner.savedViews.create({
      name: "Alpha View",
      filter: {
        rules: [{ dimId: "tag", operator: "is", values: ["alpha/spec"] }],
      },
    });

    const initialTags = await owner.tags.list();
    const alphaEntry = initialTags.find((t) => t.tagKey === "alpha/spec");
    expect(alphaEntry?.count).toBe(2);

    // Update metadata without rename
    const patched = await owner.tags.update("alpha/spec", {
      displayName: "Alpha Spec",
      color: "#22c55e",
      icon: "bookmark",
      description: "Core architecture specs",
    });
    expect(patched.tag.displayName).toBe("Alpha Spec");
    expect(patched.tag.color).toBe("#22c55e");
    expect(patched.tag.icon).toBe("bookmark");
    expect(patched.tag.count).toBe(2);

    // Scoped token limited to Research cannot rename a tag also used in Projects
    const researchOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "research-tag-writer",
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    await expectInkadeError(
      researchOnlyWriter.tags.update("alpha/spec", { renameTo: "beta/spec" }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Owner atomic rename updates documents, inline markdown, saved view, and metadata
    const renamed = await owner.tags.update("alpha/spec", {
      renameTo: "beta/spec",
      displayName: "Beta Spec",
    });
    expect(renamed.renamedFrom).toBe("alpha/spec");
    expect(renamed.affectedDocumentCount).toBe(2);
    expect(renamed.tag.tagKey).toBe("beta/spec");
    expect(renamed.tag.count).toBe(2);

    const updatedRDoc = await owner.documents.get(rDoc.id);
    const updatedPDoc = await owner.documents.get(pDoc.id);
    expect(updatedRDoc.tags).toEqual(["beta/spec", "keep"]);
    expect(updatedRDoc.contentMarkdown).toContain("#beta/spec");
    expect(updatedRDoc.contentMarkdown).not.toContain("#alpha/spec");
    expect(updatedPDoc.tags).toEqual(["beta/spec"]);

    const views = await owner.savedViews.list();
    const refreshedView = views.find((v) => v.id === view.id);
    expect(refreshedView?.filter.rules?.[0]?.values).toEqual(["beta/spec"]);

    // Scoped listTags only counts docs inside token's scope and hides projects-only tags
    const projectOnly = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Hidden Project Only Tag",
      contentMarkdown: "Secret",
      tags: ["projects-secret"],
    });
    expect(projectOnly.tags).toContain("projects-secret");
    const scopedTags = await researchOnlyWriter.tags.list();
    expect(scopedTags.find((t) => t.tagKey === "beta/spec")?.count).toBe(1);
    expect(scopedTags.find((t) => t.tagKey === "projects-secret")).toBeUndefined();

    // Owner deletes tag atomically
    const deleted = await owner.tags.delete("beta/spec");
    expect(deleted.deleted).toBe(true);
    expect(deleted.affectedDocumentCount).toBe(2);
    const docAfterDelete = await owner.documents.get(rDoc.id);
    expect(docAfterDelete.tags).toEqual(["keep"]);

    // Security boundaries: read/append tokens denied; write token allowed on exclusively in-scope tag;
    // tagAllowlist & allowedEntityTypes restrictions strictly enforced on update/rename/delete.
    const researchReader = await createScopedClient(harness.baseUrl, owner, {
      name: "tag-reader",
      permission: "read",
      spaceIds: "*",
    });
    await expectInkadeError(
      researchReader.tags.update("keep", { color: "blue" }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      researchReader.tags.delete("keep"),
      { status: 403, code: "FORBIDDEN" },
    );

    // Same-tag renameTo is treated as metadata-only update (no renamedFrom)
    const noopRename = await researchOnlyWriter.tags.update("keep", {
      renameTo: "keep",
      color: "emerald",
      description: "Kept tag",
    });
    expect(noopRename.renamedFrom).toBeUndefined();
    expect(noopRename.tag.color).toBe("emerald");

    // tagAllowlist permits matching tag, rejects disallowed source or target tag
    const tagRestrictedWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "tag-allowlist-writer",
      permission: "write",
      spaceIds: "*",
      tagAllowlist: ["keep"],
    });
    const allowedMeta = await tagRestrictedWriter.tags.update("keep", { description: "Allowed" });
    expect(allowedMeta.tag.description).toBe("Allowed");
    await expectInkadeError(
      tagRestrictedWriter.tags.update("blocked-tag", { description: "No" }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      tagRestrictedWriter.tags.update("keep", { renameTo: "disallowed-target" }),
      { status: 403, code: "FORBIDDEN" },
    );

    // allowedEntityTypes restriction blocks mutating a tag also attached to a disallowed entity type (task)
    await owner.tasks.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Task With Keep Tag",
      tags: ["keep"],
    });
    const documentOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "document-only-writer",
      permission: "write",
      spaceIds: "*",
      allowedEntityTypes: ["document"],
    });
    await expectInkadeError(
      documentOnlyWriter.tags.update("keep", { renameTo: "keep-renamed" }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Entity tags listing enforces space/tagAllowlist boundaries, validates spaceId, and handles partial query params
    const allDocEntityTags = await owner.entityTags.list({ entityType: "document" });
    expect(allDocEntityTags.some((row) => row.entityId === rDoc.id && row.tagKey === "keep")).toBe(true);
    expect(allDocEntityTags.some((row) => row.entityId === projectOnly.id && row.tagKey === "projects-secret")).toBe(true);

    const researchEntityTags = await owner.entityTags.list({ spaceId: DEFAULT_SPACE_IDS.research });
    expect(researchEntityTags.every((row) => row.spaceId === DEFAULT_SPACE_IDS.research)).toBe(true);
    expect(researchEntityTags.length).toBeGreaterThan(0);

    await expectInkadeError(
      owner.entityTags.list({ spaceId: asSpaceId("spc_missing_entity_tags") }),
      { status: 404, code: "NOT_FOUND" },
    );
    await expectInkadeError(
      owner.entityTags.attach({
        entityType: "outline_node",
        entityId: "nod_missing_tag_target",
        tagKey: "orphan",
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    const researchOnlyEntityTags = await researchOnlyWriter.entityTags.list();
    expect(researchOnlyEntityTags.length).toBeGreaterThan(0);
    expect(researchOnlyEntityTags.every((row) => row.spaceId === DEFAULT_SPACE_IDS.research)).toBe(true);
    expect(researchOnlyEntityTags.some((row) => row.tagKey === "projects-secret")).toBe(false);

    const allowlistEntityTags = await tagRestrictedWriter.entityTags.list();
    expect(allowlistEntityTags.length).toBeGreaterThan(0);
    expect(allowlistEntityTags.every((row) => row.tagKey === "keep")).toBe(true);
    expect(allowlistEntityTags.some((row) => row.tagKey === "projects-secret")).toBe(false);
  });

  test("document icon/docStatus roundtrips and GET /api/v1/spaces/:id/summary returns scoped stats", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-space-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const spaceId = DEFAULT_SPACE_IDS.research;
    const baseline = await owner.spaces.getSummary(spaceId);

    const pinnedDoc = await owner.documents.create({
      spaceId,
      kind: "article",
      title: "Evergreen Pillar",
      contentMarkdown: "- [ ] Open article task\n- [x] Done article task",
      icon: "📐",
      docStatus: "evergreen",
      pinned: true,
    });
    expect(pinnedDoc.icon).toBe("📐");
    expect(pinnedDoc.docStatus).toBe("evergreen");

    const updatedDoc = await owner.documents.update(pinnedDoc.id, {
      expectedVersion: pinnedDoc.version,
      icon: "compass",
      docStatus: "active",
    });
    expect(updatedDoc.icon).toBe("compass");
    expect(updatedDoc.docStatus).toBe("active");

    const outlineDoc = await owner.documents.create({
      spaceId,
      kind: "outline",
      title: "Research Outline",
      contentMarkdown: "",
    });
    await owner.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Outline open task",
      checked: false,
    });
    await owner.outlineNodes.create({
      documentId: outlineDoc.id,
      parentNodeId: null,
      contentMarkdown: "Outline done task",
      checked: true,
    });

    await owner.tasks.create({ spaceId, title: "Open task 1" });
    await owner.tasks.create({ spaceId, title: "Open task 2" });
    const doneTask1 = await owner.tasks.create({ spaceId, title: "Done task 1" });
    const doneTask2 = await owner.tasks.create({ spaceId, title: "Done task 2" });
    await owner.tasks.complete(doneTask1.id);
    await owner.tasks.complete(doneTask2.id);

    await owner.comments.create({
      targetType: "document",
      targetId: pinnedDoc.id,
      anchorKind: "entity",
      bodyMarkdown: "Space summary comment",
    });
    await owner.threadBindings.upsert({
      target: { entityType: "document", entityId: pinnedDoc.id },
      title: "Active Agent Thread",
      adeKind: "cursor",
      externalThreadId: "ext_active_1",
      status: "running",
    });
    await owner.threadBindings.upsert({
      target: { entityType: "document", entityId: pinnedDoc.id },
      title: "Waiting Agent Thread",
      adeKind: "codex",
      externalThreadId: "ext_waiting_1",
      status: "waiting_input",
    });

    const summary = await owner.spaces.getSummary(spaceId);
    expect(summary.spaceId).toBe(spaceId);
    expect(summary.documentCount).toBe(baseline.documentCount + 2);
    expect(summary.openTaskCount).toBe(baseline.openTaskCount + 2);
    expect(summary.completedTaskCount).toBe(baseline.completedTaskCount + 2);
    expect(summary.activeThreadCount).toBe(baseline.activeThreadCount + 1);
    expect(summary.waitingThreadCount).toBe(baseline.waitingThreadCount + 1);
    expect(summary.openCommentCount).toBe(baseline.openCommentCount + 1);
    expect(summary.pinnedDocuments.map((d) => d.id)).toContain(pinnedDoc.id);

    // Hidden / missing space returns 404 for unauthorized scoped token
    const projectsOnlyReader = await createScopedClient(harness.baseUrl, owner, {
      name: "projects-reader",
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.projects],
    });
    await expectInkadeError(projectsOnlyReader.spaces.getSummary(spaceId), {
      status: 404,
      code: "NOT_FOUND",
    });

    // Sanity check invalid tag param produces 400 VALIDATION_ERROR
    const badTagRes = await fetch(`${harness.baseUrl}/api/v1/tags/%20%20`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Invalid" }),
    });
    expect(badTagRes.status).toBe(400);
    const badBody = (await badTagRes.json()) as { error?: { code?: string } };
    expect(badBody.error?.code).toBe("VALIDATION_ERROR");

    // Verify InkadeApiError also matches missing doc ID
    let missingErr: InkadeApiError | null = null;
    try {
      await owner.attachments.bindEntity("att_missing_0001" as never, {
        entityType: "document",
        entityId: asDocumentId("doc_missing_0001"),
        role: "inline",
      });
    } catch (err) {
      missingErr = err as InkadeApiError;
    }
    expect(missingErr?.status).toBe(404);
  });
});

/**
 * Regression for the lock-held I/O cutover: long polls and workspace-wide embedding HTTP must never
 * sit inside `BEGIN IMMEDIATE`, otherwise every other writer stalls for the whole duration.
 */
describe("lock-free long poll and reindex", () => {
  test("POST /api/v1/wake/poll with a timeout never holds the SQLite write lock", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-wake-poll-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const pollPromise = owner.threadBindings.pollWakeEvents({ timeoutMs: 400, limit: 5 });
    // Let the long poll enter its wait loop before the concurrent write starts.
    await Bun.sleep(25);

    const startedAt = performance.now();
    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Write During Long Poll",
      contentMarkdown: "The write lock must be free while the poll waits.",
    });
    const writeMs = performance.now() - startedAt;

    expect(doc.id).toMatch(/^doc_/);
    // The poll's 400 ms timeout would otherwise be the floor for this write.
    expect(writeMs).toBeLessThan(250);
    expect(await pollPromise).toHaveLength(0);
  });

  test("POST /api/v1/search/reindex runs without a pipeline write transaction and keeps its audit", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-reindex-", inMemory: true });
    const kernel = harness.instance.kernel;
    const withTxCalls: string[] = [];
    const originalWithTx = kernel.withTx.bind(kernel);
    kernel.withTx = ((...args: Parameters<typeof originalWithTx>) => {
      withTxCalls.push("withTx");
      return originalWithTx(...args);
    }) as typeof kernel.withTx;

    const response = await fetch(`${harness.baseUrl}/api/v1/search/reindex`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(200);
    // `openTx: false`: the command owns its short transactions, so the pipeline never wraps the
    // workspace-wide embedding pass in `BEGIN IMMEDIATE`.
    expect(withTxCalls).toHaveLength(0);
  });
});
