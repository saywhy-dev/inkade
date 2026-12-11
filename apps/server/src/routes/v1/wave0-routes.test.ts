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
    readonly allowedKinds?: readonly ("article" | "outline" | "clip")[] | undefined;
    readonly tagAllowlist?: readonly string[] | undefined;
  },
): Promise<ReturnType<typeof createInkadeClient>> {
  const created = await ownerClient.tokens.create({
    name: input.name,
    scope: {
      permission: input.permission,
      spaceIds: input.spaceIds === "*" ? "*" : [...input.spaceIds],
      ...(input.allowedKinds ? { allowedKinds: [...input.allowedKinds] } : {}),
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
      documentId: null,
    });
    expect(uploaded.attachment.documentId).toBeNull();

    const bound = await owner.attachments.bindDocument(uploaded.attachment.id, docA.id);
    expect(bound.documentId).toBe(docA.id);

    // Idempotent re-bind to the same document succeeds
    const reboundSame = await owner.attachments.bindDocument(uploaded.attachment.id, docA.id);
    expect(reboundSame.documentId).toBe(docA.id);

    // Conflicting re-bind to another document fails 409 CONFLICT
    await expectInkadeError(
      owner.attachments.bindDocument(uploaded.attachment.id, docB.id),
      { status: 409, code: "CONFLICT" },
    );

    // Scoped token without access to inbox space must receive 404 (never leak existence)
    const orphan2 = await owner.attachments.upload({
      filename: "scoped.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
      documentId: null,
    });
    const researchOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "research-writer",
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    await expectInkadeError(
      researchOnlyWriter.attachments.bindDocument(orphan2.attachment.id, inboxDoc.id),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("GET/PATCH/DELETE /api/v1/tags manages metadata, atomic rename, delete, and scope boundaries", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-tags-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    const wsId = harness.instance.repos.workspace;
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
    // tagAllowlist & allowedKinds restrictions strictly enforced on update/rename/delete.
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

    // allowedKinds restriction blocks mutating a tag also attached to a disallowed kind (clip)
    await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Clip With Keep Tag",
      contentMarkdown: "Clipped",
      tags: ["keep"],
    });
    const articleOnlyWriter = await createScopedClient(harness.baseUrl, owner, {
      name: "article-only-writer",
      permission: "write",
      spaceIds: "*",
      allowedKinds: ["article"],
    });
    await expectInkadeError(
      articleOnlyWriter.tags.update("keep", { renameTo: "keep-renamed" }),
      { status: 403, code: "FORBIDDEN" },
    );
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

    await owner.highlights.create(pinnedDoc.id, {
      anchorKind: "document",
      noteMarkdown: "Space summary highlight",
    });
    await owner.threadBindings.upsert({
      documentId: pinnedDoc.id,
      title: "Active Agent Thread",
      adeKind: "cursor",
      externalThreadId: "ext_active_1",
      status: "running",
    });
    await owner.threadBindings.upsert({
      documentId: pinnedDoc.id,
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
    expect(summary.openHighlightCount).toBe(baseline.openHighlightCount + 1);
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
      await owner.attachments.bindDocument(
        "att_missing_0001" as never,
        asDocumentId("doc_missing_0001"),
      );
    } catch (err) {
      missingErr = err as InkadeApiError;
    }
    expect(missingErr?.status).toBe(404);
  });
});
