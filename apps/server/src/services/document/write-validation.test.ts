import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import {
  createClientDeterministicId,
  createId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationEnvelope,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { prepareDocumentUpdateWrite } from "../../application/pre-write-guards.ts";
import { updateDocumentOp } from "./update.ts";
import { assertNewInlineTagsAllowed } from "./write-validation.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

let mutationSeq = 1;

function makeEnvelope(clientId: string, op: SyncMutationOp): SyncMutationEnvelope {
  const partitionTargetId = op.op === "prose.patch" ? op.documentId : op.entityId;
  return {
    mutationId: createClientDeterministicId(ID_PREFIXES.event),
    clientId,
    clientSeq: mutationSeq++,
    partitionKey: `doc:${partitionTargetId}`,
    createdAt: new Date().toISOString(),
    op,
  };
}

function makeZip(markdown: string): Uint8Array {
  return zipSync({ "doc.md": new TextEncoder().encode(markdown) });
}

describe("document write validation: unified create/import/sync contracts", () => {
  test("import enforces the space document property schema and normalizes legal values", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-import-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const spaceId = DEFAULT_SPACE_IDS.research;
    await instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      id: createId(ID_PREFIXES.entityPropertySchema),
      spaceId,
      entityType: "document",
      scopeType: "space",
      scopeId: spaceId,
      fields: [
        {
          key: "priority",
          label: "Priority",
          type: "number",
          options: [],
          showInTable: true,
          showInCard: false,
          requiredByAgent: false,
        },
      ],
    });

    await expectInkadeError(
      instance.services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "bad.zip",
        payloadBase64: Buffer.from(
          makeZip("---\ntitle: Imported Bad Props\nkind: article\npriority: not-a-number\n---\n\nbody\n"),
        ).toString("base64"),
        targetSpaceId: spaceId,
        conflictPolicy: "rename",
      }),
      { code: "VALIDATION_ERROR" },
    );

    const afterReject = await instance.kernel.proseTree.listDocumentSummaries(owner.workspaceId, {
      includeTrashed: true,
      limit: null,
    });
    expect(afterReject.some((doc) => doc.title === "Imported Bad Props")).toBe(false);

    const accepted = await instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "good.zip",
      payloadBase64: Buffer.from(
        makeZip("---\ntitle: Imported Good Props\nkind: article\npriority: '7'\n---\n\nbody\n"),
      ).toString("base64"),
      targetSpaceId: spaceId,
      conflictPolicy: "rename",
    });
    expect(accepted.createdDocumentIds).toHaveLength(1);
    const imported = await instance.kernel.proseTree.getDocumentById(
      owner.workspaceId,
      accepted.createdDocumentIds[0]!,
    );
    expect(imported?.properties).toMatchObject({ priority: 7 });
  });

  test("sync document.create rejects Markdown inline #tag outside tagAllowlist and admits allowed tags", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-sync-create-",
      inMemory: true,
    });
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const clientId = "cli_write_validation_create";

    const deniedEmptyTags = createClientDeterministicId(ID_PREFIXES.document);
    const deniedWithExplicit = createClientDeterministicId(ID_PREFIXES.document);
    const allowedDocId = createClientDeterministicId(ID_PREFIXES.document);

    const deniedEmptyRes = await instance.services.syncPush.push(
      scoped,
      {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(clientId, {
            op: "object.upsert",
            entityType: "document",
            entityId: deniedEmptyTags,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Sync Denied Empty Tags",
              contentMarkdown: "Body with #secret inline tag",
              tags: [],
              pinned: false,
            },
          }),
        ],
      },
    );
    expect(deniedEmptyRes.results[0]?.status).toBe("rejected");
    expect(deniedEmptyRes.results[0]?.errorCode).toBe("FORBIDDEN");

    const deniedWithExplicitRes = await instance.services.syncPush.push(
      scoped,
      {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(clientId, {
            op: "object.upsert",
            entityType: "document",
            entityId: deniedWithExplicit,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Sync Denied Explicit Work Tag",
              contentMarkdown: "Explicit work plus smuggled #secret",
              tags: ["work"],
              pinned: false,
            },
          }),
        ],
      },
    );
    expect(deniedWithExplicitRes.results[0]?.status).toBe("rejected");
    expect(deniedWithExplicitRes.results[0]?.errorCode).toBe("FORBIDDEN");

    const allowedRes = await instance.services.syncPush.push(
      scoped,
      {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(clientId, {
            op: "object.upsert",
            entityType: "document",
            entityId: allowedDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Sync Allowed Inline Work",
              contentMarkdown: "Body carries inline #work tag",
              tags: [],
              pinned: false,
            },
          }),
        ],
      },
    );
    expect(allowedRes.results[0]?.status).toBe("applied");
    expect(
      await instance.kernel.proseTree.getDocumentById(scoped.workspaceId, allowedDocId),
    ).not.toBeNull();

    expect(
      await instance.kernel.proseTree.getDocumentById(scoped.workspaceId, deniedEmptyTags),
    ).toBeNull();
    expect(
      await instance.kernel.proseTree.getDocumentById(scoped.workspaceId, deniedWithExplicit),
    ).toBeNull();
  });

  test("sync document.update_content rejects newly introduced inline tags while preserving clean docs", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-sync-update-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const clientId = "cli_write_validation_update";
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Sync Update Tagged Doc",
      contentMarkdown: "Original body #work",
      tags: ["work"],
    });

    const deniedMarkdown = "Smuggled #secret into body";
    const deniedRes = await instance.services.syncPush.push(
      scoped,
      {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(clientId, {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion: doc.version,
            baseContentSha256: sha256Hex("Original body #work"),
            contentMarkdown: deniedMarkdown,
            contentSha256: sha256Hex(deniedMarkdown),
            referencedAttachmentIds: [],
          }),
        ],
      },
    );
    expect(deniedRes.results[0]?.status).toBe("rejected");
    expect(deniedRes.results[0]?.errorCode).toBe("FORBIDDEN");

    const afterReject = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterReject?.contentMarkdown).toBe("Original body #work");
    expect(afterReject?.tags).not.toContain("secret");
    const persistedTags = await instance.kernel.object.listTagsForEntity(
      owner.workspaceId,
      "document",
      doc.id,
    );
    expect(persistedTags).not.toContain("secret");

    const allowedMarkdown = "Edited body #work again";
    const allowedRes = await instance.services.syncPush.push(
      scoped,
      {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(clientId, {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion: doc.version,
            baseContentSha256: sha256Hex("Original body #work"),
            contentMarkdown: allowedMarkdown,
            contentSha256: sha256Hex(allowedMarkdown),
            referencedAttachmentIds: [],
          }),
        ],
      },
    );
    expect(allowedRes.results[0]?.status).toBe("applied");
    const afterAllow = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterAllow?.contentMarkdown).toBe(allowedMarkdown);
  });

  test("REST DocumentService.updateDocument also rejects newly introduced inline tags", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-rest-update-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "REST Update Tagged Doc",
      contentMarkdown: "Original body #work",
      tags: ["work"],
    });

    await expectInkadeError(
      instance.services.document.updateDocument(scoped, doc.id, {
        contentMarkdown: "REST smuggled #secret",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    const afterReject = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterReject?.contentMarkdown).toBe("Original body #work");
  });
});

describe("document space move scope", () => {
  test("REST DocumentService.updateDocument enforces scope when moving a document to another space", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-space-move-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const researchWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Space-bound doc",
      contentMarkdown: "body",
    });
    await expectInkadeError(
      instance.services.document.updateDocument(researchWriter, doc.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
      }),
    );
    const stored = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(stored?.spaceId).toBe(DEFAULT_SPACE_IDS.research);
  });
});

describe("outline inline tags inherit document write scope", () => {
  test("REST outline create/batch reject smuggled tags while allowed tags still persist", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-outline-rest-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const writer = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const reader = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["secret"],
      denyHardDelete: true,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Outline Tag Scope",
      contentMarkdown: "",
      tags: ["work"],
    });

    await expectInkadeError(
      instance.services.outline.createNode(writer, {
        documentId: doc.id,
        contentMarkdown: "REST content #secret",
        noteMarkdown: "",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      instance.services.outline.createNode(writer, {
        documentId: doc.id,
        contentMarkdown: "REST clean content",
        noteMarkdown: "REST note #secret",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      instance.services.outline.batchMutate(writer, {
        documentId: doc.id,
        operations: [
          {
            op: "create",
            tempId: "tmp_secret",
            contentMarkdown: "Batch content #secret",
            noteMarkdown: "",
          },
        ],
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const afterReject = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterReject?.tags).toEqual(["work"]);
    await expectInkadeError(instance.services.document.getDocument(reader, doc.id), {
      status: 404,
      code: "NOT_FOUND",
    });

    const allowedNode = await instance.services.outline.createNode(writer, {
      documentId: doc.id,
      contentMarkdown: "Allowed #work content",
      noteMarkdown: "Allowed #work note",
    });
    const batchResult = await instance.services.outline.batchMutate(writer, {
      documentId: doc.id,
      operations: [
        {
          op: "create",
          tempId: "tmp_work",
          contentMarkdown: "Batch allowed #work",
          noteMarkdown: "",
        },
      ],
    });
    expect(allowedNode.contentMarkdown).toContain("#work");
    expect(batchResult.created).toHaveLength(1);
    const afterAllow = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterAllow?.tags).toEqual(["work"]);
    const readerStillDenied = await instance.services.document.getDocument(reader, doc.id).catch(
      (err: unknown) => err,
    );
    expect(readerStillDenied).toMatchObject({ code: "NOT_FOUND" });
  });

  test("sync outline.batch and daily.append reject smuggled tags while allowed tags apply", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-outline-sync-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const writer = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    const reader = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["secret"],
      denyHardDelete: true,
    });
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Sync Outline Tag Scope",
      contentMarkdown: "",
      tags: ["work"],
    });
    const clientId = "cli_outline_tag_scope";
    const deniedNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const deniedNoteNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const deniedContent = await instance.services.syncPush.push(writer, {
      clientId,
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        makeEnvelope(clientId, {
          op: "outline.batch",
          entityId: doc.id,
          operations: [
            {
              op: "create",
              id: deniedNodeId,
              contentMarkdown: "Sync content #secret",
              noteMarkdown: "",
            },
          ],
        }),
      ],
    });
    expect(deniedContent.results[0]?.status).toBe("rejected");
    expect(deniedContent.results[0]?.errorCode).toBe("FORBIDDEN");

    const deniedNote = await instance.services.syncPush.push(writer, {
      clientId,
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        makeEnvelope(clientId, {
          op: "outline.batch",
          entityId: doc.id,
          operations: [
            {
              op: "create",
              id: deniedNoteNodeId,
              contentMarkdown: "Sync clean content",
              noteMarkdown: "Sync note #secret",
            },
          ],
        }),
      ],
    });
    expect(deniedNote.results[0]?.status).toBe("rejected");
    expect(deniedNote.results[0]?.errorCode).toBe("FORBIDDEN");

    const deniedDailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const seededDaily = await instance.services.outline.getOrCreateDailyOutline(owner, "2026-03-04");
    await instance.services.outline.createNode(owner, {
      documentId: seededDaily.document.id,
      contentMarkdown: "Daily seed #work",
      noteMarkdown: "",
    });
    const deniedDaily = await instance.services.syncPush.push(writer, {
      clientId,
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        makeEnvelope(clientId, {
          op: "daily.append",
          entityId: `daily:2026-03-04`,
          date: "2026-03-04",
          nodeId: deniedDailyNodeId,
          input: { contentMarkdown: "Daily #secret", noteMarkdown: "Daily note #secret" },
        }),
      ],
    });
    expect(deniedDaily.results[0]?.status).toBe("rejected");
    expect(deniedDaily.results[0]?.errorCode).toBe("FORBIDDEN");

    const afterReject = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterReject?.tags).toEqual(["work"]);
    await expectInkadeError(instance.services.document.getDocument(reader, doc.id), {
      status: 404,
      code: "NOT_FOUND",
    });
    const dailyDocId = await instance.kernel.proseTree.findActiveDailyDocumentId(
      owner.workspaceId,
      "2026-03-04",
    );
    const dailyNodes = dailyDocId
      ? await instance.kernel.proseTree.listOutlineNodes(dailyDocId)
      : [];
    expect(dailyNodes.some((node) => node.id === deniedDailyNodeId)).toBe(false);

    const allowedNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const allowedBatch = await instance.services.syncPush.push(writer, {
      clientId,
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        makeEnvelope(clientId, {
          op: "outline.batch",
          entityId: doc.id,
          operations: [
            {
              op: "create",
              id: allowedNodeId,
              contentMarkdown: "Sync allowed #work",
              noteMarkdown: "Note allowed #work",
            },
          ],
        }),
      ],
    });
    expect(allowedBatch.results[0]?.status).toBe("applied");

    const allowedDailyNodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const allowedDaily = await instance.services.syncPush.push(writer, {
      clientId,
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        makeEnvelope(clientId, {
          op: "daily.append",
          entityId: `daily:2026-03-04`,
          date: "2026-03-04",
          nodeId: allowedDailyNodeId,
          input: { contentMarkdown: "Daily allowed #work", noteMarkdown: "" },
        }),
      ],
    });
    expect(allowedDaily.results[0]?.status).toBe("applied");
    const afterAllow = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, doc.id);
    expect(afterAllow?.tags).toEqual(["work"]);
    await expectInkadeError(instance.services.document.getDocument(reader, doc.id), {
      status: 404,
      code: "NOT_FOUND",
    });
  });
});

describe("trust-tier write scope on documents and comments", () => {
  test("allowedTrustTiers admits matching writes and still denies cross-tier targets", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-write-validation-trust-tier-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const agentWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedTrustTiers: ["agent_authored"],
      denyHardDelete: true,
    });
    const ownerWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedTrustTiers: ["owner_authored"],
      denyHardDelete: true,
    });
    const taggedAgentWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      allowedTrustTiers: ["agent_authored"],
      denyHardDelete: true,
    });

    const agentDoc = await instance.services.document.createDocument(agentWriter, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Agent Authored Article",
      contentMarkdown: "agent body",
      tags: [],
    });
    expect(agentDoc.trustTier).toBe("agent_authored");

    const updatedAgentDoc = await instance.services.document.updateDocument(
      agentWriter,
      agentDoc.id,
      { contentMarkdown: "agent body updated" },
    );
    expect(updatedAgentDoc.contentMarkdown).toBe("agent body updated");

    const agentComment = await instance.services.entityComment.createComment(agentWriter, {
      targetType: "document",
      targetId: agentDoc.id,
      bodyMarkdown: "agent comment",
    });
    expect(agentComment.trustTier).toBe("agent_authored");

    const ownerDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Owner Authored Article",
      contentMarkdown: "owner body",
      tags: [],
    });
    expect(ownerDoc.trustTier).toBe("owner_authored");

    const updatedOwnerDoc = await instance.services.document.updateDocument(
      ownerWriter,
      ownerDoc.id,
      { contentMarkdown: "owner body updated" },
    );
    expect(updatedOwnerDoc.contentMarkdown).toBe("owner body updated");

    const taggedWorkDoc = await instance.services.document.createDocument(taggedAgentWriter, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tagged Agent Article",
      contentMarkdown: "body #work",
      tags: ["work"],
    });
    expect(taggedWorkDoc.trustTier).toBe("agent_authored");

    await expectInkadeError(
      instance.services.document.createDocument(taggedAgentWriter, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Tagged Agent Smuggle",
        contentMarkdown: "body #secret",
        tags: ["work"],
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const ownerCrossTierDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Owner Cross Tier Doc",
      contentMarkdown: "owner cross tier body",
      tags: [],
    });
    await expectInkadeError(
      instance.services.document.updateDocument(agentWriter, ownerCrossTierDoc.id, {
        contentMarkdown: "agent writing owner doc",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      instance.services.entityComment.createComment(agentWriter, {
        targetType: "document",
        targetId: ownerCrossTierDoc.id,
        bodyMarkdown: "agent comment on owner doc",
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    // A visible owner document still rejects a comment whose derived tier (agent) is outside the
    // token's allowedTrustTiers: the mismatch must stay a hard FORBIDDEN.
    const ownerCommentTarget = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Owner Comment Target",
      contentMarkdown: "owner comment body",
      tags: [],
    });
    await expectInkadeError(
      instance.services.entityComment.createComment(ownerWriter, {
        targetType: "document",
        targetId: ownerCommentTarget.id,
        bodyMarkdown: "owner-scoped token writes an agent comment",
      }),
      { status: 403, code: "FORBIDDEN" },
    );
  });

  test("assertNewInlineTagsAllowed keeps extractInlineTags union even when parsedInlineTags omits a tag", () => {
    const taggedWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["work"],
      denyHardDelete: true,
    });
    expect(() =>
      assertNewInlineTagsAllowed(
        taggedWriter,
        DEFAULT_SPACE_IDS.research,
        [],
        "Allowed #work and smuggled #secret",
        [{ id: DEFAULT_SPACE_IDS.research, parentId: null }],
        { parsedInlineTags: ["work"] },
      ),
    ).toThrow(/forbidden|tag|allow/i);
  });

  test("updateDocumentOp rejects tag mismatches between prepared guard and update input", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-update-guard-tags-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const allSpaces = await instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tag Guard Match",
      contentMarkdown: "body",
      tags: ["one"],
    });

    const guardNoTags = await prepareDocumentUpdateWrite(
      instance.kernel,
      owner,
      doc,
      { title: "Renamed" },
      allSpaces,
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel: instance.kernel, sseHub: instance.sseHub },
        owner,
        doc.id,
        { title: "Renamed", tags: ["injected"] },
        guardNoTags,
      ),
      { code: "INTERNAL_ERROR" },
    );

    const guardWithTags = await prepareDocumentUpdateWrite(
      instance.kernel,
      owner,
      doc,
      { title: "Renamed", tags: ["one"] },
      allSpaces,
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel: instance.kernel, sseHub: instance.sseHub },
        owner,
        doc.id,
        { title: "Renamed" },
        guardWithTags,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel: instance.kernel, sseHub: instance.sseHub },
        owner,
        doc.id,
        { title: "Renamed", tags: ["one", "two"] },
        guardWithTags,
      ),
      { code: "INTERNAL_ERROR" },
    );
    await expectInkadeError(
      updateDocumentOp(
        { kernel: instance.kernel, sseHub: instance.sseHub },
        owner,
        doc.id,
        { title: "Renamed", tags: ["other"] },
        guardWithTags,
      ),
      { code: "INTERNAL_ERROR" },
    );
  });
});
