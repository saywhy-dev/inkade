import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  TINY_PNG_BYTES,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

const noopBlobReader: SyncBlobReader = {
  readAssembledUtf8: () => Promise.resolve(null),
  releaseAssembledBlob: () => Promise.resolve(false),
};

let mutSeq = 1;

async function pushSyncOps(
  service: SyncPushService,
  principal: Parameters<SyncPushService["push"]>[0],
  clientId: string,
  ops: readonly { readonly partitionKey: string; readonly op: SyncMutationOp }[],
) {
  return service.push(principal, {
    clientId,
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    mutations: ops.map((item) => ({
      mutationId: `mut_w0_${mutSeq++}`,
      clientId,
      clientSeq: mutSeq,
      partitionKey: item.partitionKey,
      createdAt: new Date().toISOString(),
      op: item.op,
    })),
  });
}

function makeService(harness: Awaited<ReturnType<typeof createTestApp>>) {
  const { kernel, services, sseHub } = harness.instance;
  return new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: noopBlobReader,
  });
}

describe("Wave 0A sync protocol extensions", () => {
  test("tag.upsert_meta updates metadata, renames atomically, and enforces scoped token rules", async () => {
    const harness = await createTestApp({ prefix: "inkade-w0-sync-tag-", inMemory: true });
    const service = makeService(harness);
    const owner = makeOwnerPrincipal();

    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Synced Tag Doc",
      contentMarkdown: "Body with #sync-src",
      tags: ["sync-src"],
    });
    const projectDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Project Sync Doc",
      contentMarkdown: "Project #sync-src",
      tags: ["sync-src"],
    });
    expect(doc.id).toBeDefined();
    expect(projectDoc.id).toBeDefined();

    const metaRes = await pushSyncOps(service, owner, "cli_tag_1", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: {
            displayName: "Sync Src",
            color: "#3b82f6",
            icon: "tag",
            description: "Initial sync description",
          },
        },
      },
    ]);
    expect(metaRes.results[0]?.status).toBe("applied");
    const fullMeta = await harness.instance.kernel.object.getTagMeta(DEFAULT_WORKSPACE_ID, "sync-src");
    expect(fullMeta?.displayName).toBe("Sync Src");
    expect(fullMeta?.color).toBe("#3b82f6");
    expect(fullMeta?.icon).toBe("tag");
    expect(fullMeta?.description).toBe("Initial sync description");

    // Partial update omits color/icon/description and preserves existing metadata fields
    const partialRes = await pushSyncOps(service, owner, "cli_tag_1", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { displayName: "Sync Src Renamed" },
        },
      },
    ]);
    expect(partialRes.results[0]?.status).toBe("applied");
    const afterPartial = await harness.instance.kernel.object.getTagMeta(DEFAULT_WORKSPACE_ID, "sync-src");
    expect(afterPartial?.displayName).toBe("Sync Src Renamed");
    expect(afterPartial?.color).toBe("#3b82f6");
    expect(afterPartial?.icon).toBe("tag");
    expect(afterPartial?.description).toBe("Initial sync description");

    // Read-only principal is rejected for tag.upsert_meta
    const readerPrincipal = makeScopedPrincipal({ permission: "read", spaceIds: "*" });
    const readDenied = await pushSyncOps(service, readerPrincipal, "cli_tag_read", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { color: "rose" },
        },
      },
    ]);
    expect(readDenied.results[0]?.status).toBe("rejected");
    expect(readDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // tagAllowlist permits listed tag metadata update and blocks unlisted source/target
    const allowlistWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: "*",
      tagAllowlist: ["sync-src"],
    });
    const allowlistOk = await pushSyncOps(service, allowlistWriter, "cli_tag_allow", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { description: "Allowlisted description" },
        },
      },
    ]);
    expect(allowlistOk.results[0]?.status).toBe("applied");
    const allowlistTargetDenied = await pushSyncOps(service, allowlistWriter, "cli_tag_allow", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { renameTo: "blocked-dst" },
        },
      },
    ]);
    expect(allowlistTargetDenied.results[0]?.status).toBe("rejected");
    expect(allowlistTargetDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // allowedEntityTypes restriction rejects renaming a tag attached to a task
    const taggedTask = await harness.instance.kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Task With Sync Tag",
      tags: ["sync-src"],
    });
    await harness.instance.kernel.object.attachTag(
      DEFAULT_WORKSPACE_ID,
      DEFAULT_SPACE_IDS.research,
      { entityType: "task", entityId: taggedTask.id },
      "sync-src",
    );
    const docOnlyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: "*",
      allowedEntityTypes: ["document"],
    });
    const entityTypeDenied = await pushSyncOps(service, docOnlyWriter, "cli_tag_kind", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { renameTo: "sync-dst" },
        },
      },
    ]);
    expect(entityTypeDenied.results[0]?.status).toBe("rejected");
    expect(entityTypeDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // In-scope write principal can rename a tag used exclusively inside its accessible space
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Local Tag Doc",
      contentMarkdown: "Only in research",
      tags: ["research-only"],
    });
    const researchWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    const inScopeRename = await pushSyncOps(service, researchWriter, "cli_tag_2", [
      {
        partitionKey: "tag:research-only",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "research-only",
          payload: { renameTo: "research-renamed", displayName: "Research Renamed" },
        },
      },
    ]);
    expect(inScopeRename.results[0]?.status).toBe("applied");

    // Scoped writer limited to research cannot rename tag used in projects
    const denied = await pushSyncOps(service, researchWriter, "cli_tag_2", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { renameTo: "sync-dst" },
        },
      },
    ]);
    expect(denied.results[0]?.status).toBe("rejected");
    expect(denied.results[0]?.errorCode).toBe("FORBIDDEN");

    // Owner renames cleanly across both docs
    const renamed = await pushSyncOps(service, owner, "cli_tag_1", [
      {
        partitionKey: "tag:sync-src",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "sync-src",
          payload: { renameTo: "sync-dst", description: "Merged via sync" },
        },
      },
    ]);
    expect(renamed.results[0]?.status).toBe("applied");
    expect(renamed.results[0]?.canonicalEntityId).toBe("sync-dst");

    const updatedDoc = await harness.instance.kernel.proseTree.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      doc.id,
    );
    expect(updatedDoc?.tags).toEqual(["sync-dst"]);
  });

  test("workspace_tag renameTo/mergeInto checks outline_node scope and normalizes case, and saved_view upsert normalizes filter tags", async () => {
    const harness = await createTestApp({ prefix: "inkade-w2-sync-tag-", inMemory: true });
    const service = makeService(harness);
    const owner = makeOwnerPrincipal();

    const outlineInProjects = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "outline",
      title: "Hidden Outline",
      contentMarkdown: "",
    });
    const outOfScopeNode = await harness.instance.kernel.proseTree.createOutlineNode(
      DEFAULT_WORKSPACE_ID,
      {
        documentId: outlineInProjects.id,
        parentNodeId: null,
        contentMarkdown: "Node with synced tag",
      },
    );
    await harness.instance.services.tag.attachTag(owner, {
      entityType: "outline_node",
      entityId: outOfScopeNode.id,
      tagKey: "NodeTag",
    });

    const researchWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      tagAllowlist: ["nodetag", "renamed-node", "merged-node"],
    });
    const renameBlocked = await pushSyncOps(service, researchWriter, "cli_tag_node", [
      {
        partitionKey: "tag:NodeTag",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "NodeTag",
          payload: { renameTo: "Renamed-Node" },
        },
      },
    ]);
    expect(renameBlocked.results[0]?.status).toBe("rejected");
    expect(renameBlocked.results[0]?.errorCode).toBe("FORBIDDEN");

    const mergeBlocked = await pushSyncOps(service, researchWriter, "cli_tag_node", [
      {
        partitionKey: "tag:other",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "Merged-Node",
          payload: { mergeInto: "NODETAG" },
        },
      },
    ]);
    expect(mergeBlocked.results[0]?.status).toBe("rejected");
    expect(mergeBlocked.results[0]?.errorCode).toBe("FORBIDDEN");

    const mixedUpsert = await pushSyncOps(service, owner, "cli_tag_case", [
      {
        partitionKey: "tag:MixedMeta",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "MixedMeta",
          payload: { displayName: "Mixed Meta" },
        },
      },
    ]);
    expect(mixedUpsert.results[0]?.status).toBe("applied");
    expect(mixedUpsert.results[0]?.canonicalEntityId).toBe("mixedmeta");
    const rawMetaRow = harness.instance.sqlite
      .query<{ tag_key: string }, [string, string]>(
        "SELECT tag_key FROM workspace_tags WHERE workspace_id = ? AND LOWER(tag_key) = ?",
      )
      .get(DEFAULT_WORKSPACE_ID, "mixedmeta");
    expect(rawMetaRow?.tag_key).toBe("mixedmeta");

    const mixedRename = await pushSyncOps(service, owner, "cli_tag_case", [
      {
        partitionKey: "tag:MixedMeta",
        op: {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "MIXEDMETA",
          payload: { renameTo: "NormalizedDst" },
        },
      },
    ]);
    expect(mixedRename.results[0]?.status).toBe("applied");
    expect(mixedRename.results[0]?.canonicalEntityId).toBe("normalizeddst");
    const renamedRow = harness.instance.sqlite
      .query<{ tag_key: string }, [string, string]>(
        "SELECT tag_key FROM workspace_tags WHERE workspace_id = ? AND LOWER(tag_key) = ?",
      )
      .get(DEFAULT_WORKSPACE_ID, "normalizeddst");
    expect(renamedRow?.tag_key).toBe("normalizeddst");

    const viewId = createClientDeterministicId(ID_PREFIXES.savedView);
    const createdView = await pushSyncOps(service, owner, "cli_view_norm", [
      {
        partitionKey: `view:${viewId}`,
        op: {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: viewId,
          payload: {
            name: "Normalized View",
            filter: {
              tag: " #Mixed/Case ",
              rules: [{ dimId: "tag", operator: "is_any_of", values: ["#Alpha", "ALPHA"] }],
              taskFilter: {
                tag: "#Task/Tag",
                rules: [{ dimId: "tag", operator: "is_any_of", values: ["#Beta", "beta"] }],
              },
            },
          },
        },
      },
    ]);
    expect(createdView.results[0]?.status).toBe("applied");
    const savedAfterCreate = await harness.instance.services.savedView.getView(owner, viewId);
    expect(savedAfterCreate.filter.tag).toBe("mixed/case");
    expect(savedAfterCreate.filter.rules?.[0]?.values).toEqual(["alpha"]);
    expect(savedAfterCreate.filter.taskFilter?.tag).toBe("task/tag");
    expect(savedAfterCreate.filter.taskFilter?.rules?.[0]?.values).toEqual(["beta"]);

    const updatedView = await pushSyncOps(service, owner, "cli_view_norm", [
      {
        partitionKey: `view:${viewId}`,
        op: {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: viewId,
          payload: {
            filter: {
              tag: "#Updated/Tag",
              rules: [{ dimId: "tag", operator: "is_any_of", values: ["#Gamma", "GAMMA"] }],
            },
          },
        },
      },
    ]);
    expect(updatedView.results[0]?.status).toBe("applied");
    const savedAfterUpdate = await harness.instance.services.savedView.getView(owner, viewId);
    expect(savedAfterUpdate.filter.tag).toBe("updated/tag");
    expect(savedAfterUpdate.filter.rules?.[0]?.values).toEqual(["gamma"]);

    const emptyTagView = await pushSyncOps(service, owner, "cli_view_norm", [
      {
        partitionKey: `view:${viewId}`,
        op: {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: viewId,
          payload: { filter: { tag: "#   " } },
        },
      },
    ]);
    expect(emptyTagView.results[0]?.status).toBe("rejected");
    expect(emptyTagView.results[0]?.errorCode).toBe("VALIDATION_ERROR");
  });

  test("attachment.bind_entity binds attachments idempotently, unbinds, rejects conflicts, and supports doc aliases", async () => {
    const harness = await createTestApp({ prefix: "inkade-w0-sync-att-", inMemory: true });
    const service = makeService(harness);
    const owner = makeOwnerPrincipal();

    const docAId = createClientDeterministicId(ID_PREFIXES.document);
    const otherDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Other Doc",
      contentMarkdown: "Body",
    });
    const attId = createClientDeterministicId(ID_PREFIXES.attachment);
    const att = await harness.instance.kernel.blob.createAttachment(DEFAULT_WORKSPACE_ID, {
      id: attId,
      filename: "asset.png",
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: sha256Hex(TINY_PNG_BYTES),
      storageKey: `${DEFAULT_WORKSPACE_ID}/${attId}`,
    });
    const bindId = createClientDeterministicId(ID_PREFIXES.entityAttachment);
    const conflictingBindId = createClientDeterministicId(ID_PREFIXES.entityAttachment);

    // Offline create document + bind attachment in same sync push
    const pushRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: docAId,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: docAId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Offline Sync Doc",
            contentMarkdown: "Body",
            icon: "📎",
            docStatus: "draft",
            tags: [],
            pinned: false,
          },
        },
      },
      {
        partitionKey: att.id,
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: bindId,
          blobId: att.id,
          targetType: "document",
          targetId: docAId,
          role: "companion",
        },
      },
    ]);
    expect(pushRes.results[0]?.status).toBe("applied");
    expect(pushRes.results[1]?.status).toBe("applied");

    const bindings = await harness.instance.kernel.blob.listBindingsForAttachment(
      DEFAULT_WORKSPACE_ID,
      att.id,
    );
    expect(bindings.some((b) => b.entityType === "document" && b.entityId === docAId)).toBe(true);

    // Idempotent rebind to same doc succeeds cleanly
    const sameDocRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.id,
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: bindId,
          blobId: att.id,
          targetType: "document",
          targetId: docAId,
          role: "companion",
        },
      },
    ]);
    expect(sameDocRes.results[0]?.status).toBe("applied");

    // Multi-target bind works cleanly for another document
    const secondBindRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.id,
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: conflictingBindId,
          blobId: att.id,
          targetType: "document",
          targetId: otherDoc.id,
          role: "companion",
        },
      },
    ]);
    expect(secondBindRes.results[0]?.status).toBe("applied");

    // Binding to a missing doc rejects with NOT_FOUND
    const missingDocRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.id,
        op: {
          op: "relation.mutate",
          relation: "object_blob",
          action: "bind",
          entityId: createClientDeterministicId(ID_PREFIXES.entityAttachment),
          blobId: att.id,
          targetType: "document",
          targetId: asDocumentId("doc_missing_sync_01"),
          role: "companion",
        },
      },
    ]);
    expect(missingDocRes.results[0]?.status).toBe("rejected");
    expect(missingDocRes.results[0]?.errorCode).toBe("NOT_FOUND");
  });

  test("/api/v1/sync/pull V2 replicates document icon/docStatus, entity_comment, and workspace_tag entities", async () => {
    const harness = await startTestServer({ prefix: "inkade-w0-sync-pull-", inMemory: true });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pull Replication Doc",
      contentMarkdown: "Body",
      icon: "🛰️",
      docStatus: "evergreen",
    });
    const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    await owner.sync.push({
      clientId: "cli_pull_probe",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_cmt_init_${mutSeq++}`,
          clientId: "cli_pull_probe",
          clientSeq: mutSeq,
          partitionKey: doc.id,
          createdAt: new Date().toISOString(),
          op: {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "create",
            entityId: commentId,
            targetType: "document",
            targetId: doc.id,
            input: {
              targetType: "document",
              targetId: doc.id,
              anchorKind: "entity",
              bodyMarkdown: "Pull check note",
            },
          },
        },
      ],
    });
    await owner.tags.update("sync-pull-tag", {
      displayName: "Pull Tag",
      color: "#ef4444",
    });

    const pullRes = await owner.sync.pull({
      clientId: "cli_pull_probe",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(pullRes.protocolVersion).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    const pulledDoc = pullRes.entries.find(
      (c) => c.entityType === "document" && c.entityId === doc.id,
    );
    const pulledComment = pullRes.entries.find(
      (c) => c.entityType === "entity_comment" && c.entityId === commentId,
    );
    const pulledTag = pullRes.entries.find(
      (c) => c.entityType === "workspace_tag" && c.entityId === "sync-pull-tag",
    );

    const docData = pulledDoc?.op === "put" && !pulledDoc.oversize ? pulledDoc.data : null;
    const commentData = pulledComment?.op === "put" && !pulledComment.oversize ? pulledComment.data : null;
    const tagData = pulledTag?.op === "put" && !pulledTag.oversize ? pulledTag.data : null;

    expect((docData as { icon?: string; docStatus?: string } | null)?.icon).toBe("🛰️");
    expect((docData as { docStatus?: string } | null)?.docStatus).toBe("evergreen");
    expect((commentData as { anchorKind?: string } | null)?.anchorKind).toBe("entity");
    expect((tagData as { color?: string } | null)?.color).toBe("#ef4444");

    // Verify patch_meta updates icon and docStatus cleanly via V2 SyncPushService
    const commentSyncId2 = createClientDeterministicId(ID_PREFIXES.entityComment);
    const pushRes = await owner.sync.push({
      clientId: "cli_pull_probe",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_patch_meta_${mutSeq++}`,
          clientId: "cli_pull_probe",
          clientSeq: mutSeq,
          partitionKey: doc.id,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: asDocumentId(doc.id),
            patch: { icon: "🔭", docStatus: "archived" },
          },
        },
        {
          mutationId: `mut_cmt_create_${mutSeq++}`,
          clientId: "cli_pull_probe",
          clientSeq: mutSeq,
          partitionKey: doc.id,
          createdAt: new Date().toISOString(),
          op: {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "create",
            entityId: commentSyncId2,
            targetType: "document",
            targetId: doc.id,
            input: {
              targetType: "document",
              targetId: doc.id,
              anchorKind: "entity",
              bodyMarkdown: "Synced doc-level comment",
            },
          },
        },
      ],
    });
    expect(pushRes.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const afterDoc = await owner.documents.get(doc.id);
    expect(afterDoc.icon).toBe("🔭");
    expect(afterDoc.docStatus).toBe("archived");
  });
});
