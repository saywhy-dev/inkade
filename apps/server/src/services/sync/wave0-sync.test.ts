import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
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

registerAutoCleanup();

let mutSeq = 1;

async function pushSyncOps(
  service: SyncPushService,
  principal: Parameters<SyncPushService["push"]>[0],
  clientId: string,
  ops: readonly { readonly partitionKey: string; readonly op: SyncMutationOp }[],
) {
  return service.push(principal, {
    clientId,
    protocolVersion: 1,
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
  return new SyncPushService({
    tx: harness.instance.repos.tx,
    syncRepo: harness.instance.repos.sync,
    spaceRepo: harness.instance.repos.space,
    documentRepo: harness.instance.repos.document,
    outlineRepo: harness.instance.repos.outline,
    revisionLinkRepo: harness.instance.repos.revisionLink,
    propertySchemaRepo: harness.instance.repos.propertySchema,
    workspaceRepo: harness.instance.repos.workspace,
    preferencesRepo: harness.instance.repos.preferences,
    attachmentRepo: harness.instance.repos.attachment,
    tagRepo: harness.instance.repos.tag,
    sseHub: harness.instance.sseHub,
    documentService: harness.instance.services.document,
    outlineService: harness.instance.services.outline,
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
          kind: "tag.upsert_meta",
          entityId: "sync-src",
          input: { displayName: "Sync Src", color: "#3b82f6", icon: "tag" },
        },
      },
    ]);
    expect(metaRes.results[0]?.status).toBe("applied");

    // Read-only principal is rejected for tag.upsert_meta
    const readerPrincipal = makeScopedPrincipal({ permission: "read", spaceIds: "*" });
    const readDenied = await pushSyncOps(service, readerPrincipal, "cli_tag_read", [
      {
        partitionKey: "tag:sync-src",
        op: { kind: "tag.upsert_meta", entityId: "sync-src", input: { color: "rose" } },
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
          kind: "tag.upsert_meta",
          entityId: "sync-src",
          input: { description: "Allowlisted description" },
        },
      },
    ]);
    expect(allowlistOk.results[0]?.status).toBe("applied");
    const allowlistTargetDenied = await pushSyncOps(service, allowlistWriter, "cli_tag_allow", [
      {
        partitionKey: "tag:sync-src",
        op: { kind: "tag.upsert_meta", entityId: "sync-src", input: { renameTo: "blocked-dst" } },
      },
    ]);
    expect(allowlistTargetDenied.results[0]?.status).toBe("rejected");
    expect(allowlistTargetDenied.results[0]?.errorCode).toBe("FORBIDDEN");

    // allowedKinds restriction rejects renaming a tag attached to a clip doc
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "clip",
      title: "Clip With Sync Tag",
      contentMarkdown: "Clipped #sync-src",
      tags: ["sync-src"],
    });
    const articleOnlyWriter = makeScopedPrincipal({
      permission: "write",
      spaceIds: "*",
      allowedKinds: ["article"],
    });
    const kindDenied = await pushSyncOps(service, articleOnlyWriter, "cli_tag_kind", [
      {
        partitionKey: "tag:sync-src",
        op: { kind: "tag.upsert_meta", entityId: "sync-src", input: { renameTo: "sync-dst" } },
      },
    ]);
    expect(kindDenied.results[0]?.status).toBe("rejected");
    expect(kindDenied.results[0]?.errorCode).toBe("FORBIDDEN");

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
          kind: "tag.upsert_meta",
          entityId: "research-only",
          input: { renameTo: "research-renamed", displayName: "Research Renamed" },
        },
      },
    ]);
    expect(inScopeRename.results[0]?.status).toBe("applied");

    // Scoped writer limited to research cannot rename tag used in projects
    const denied = await pushSyncOps(service, researchWriter, "cli_tag_2", [
      {
        partitionKey: "tag:sync-src",
        op: {
          kind: "tag.upsert_meta",
          entityId: "sync-src",
          input: { renameTo: "sync-dst" },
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
          kind: "tag.upsert_meta",
          entityId: "sync-src",
          input: { renameTo: "sync-dst", description: "Merged via sync" },
        },
      },
    ]);
    expect(renamed.results[0]?.status).toBe("applied");
    expect(renamed.results[0]?.canonicalEntityId).toBe("sync-dst");

    const updatedDoc = await harness.instance.repos.document.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      doc.id,
    );
    expect(updatedDoc?.tags).toEqual(["sync-dst"]);
  });

  test("attachment.bind_document binds orphan attachments, rejects conflicts, and supports doc aliases", async () => {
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
    const att = await harness.instance.services.attachment.uploadAttachment(owner, {
      id: createClientDeterministicId(ID_PREFIXES.attachment),
      documentId: null,
      filename: "asset.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });

    // Offline create document + bind attachment in same sync push
    const pushRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: docAId,
        op: {
          kind: "document.create",
          entityId: docAId,
          input: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Offline Sync Doc",
            contentMarkdown: "Body",
            icon: "📎",
            docStatus: "draft",
          },
        },
      },
      {
        partitionKey: att.attachment.id,
        op: {
          kind: "attachment.bind_document",
          entityId: att.attachment.id,
          documentId: docAId,
        },
      },
    ]);
    expect(pushRes.results[0]?.status).toBe("applied");
    expect(pushRes.results[1]?.status).toBe("applied");

    const reloaded = await harness.instance.repos.attachment.getAttachmentById(
      DEFAULT_WORKSPACE_ID,
      att.attachment.id,
    );
    expect(reloaded?.documentId).toBe(docAId);

    // Idempotent rebind to same doc succeeds cleanly with mutated=false
    const sameDocRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.attachment.id,
        op: {
          kind: "attachment.bind_document",
          entityId: att.attachment.id,
          documentId: docAId,
        },
      },
    ]);
    expect(sameDocRes.results[0]?.status).toBe("applied");

    // Rebind attempt to a different doc rejects with CONFLICT
    const conflict = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.attachment.id,
        op: {
          kind: "attachment.bind_document",
          entityId: att.attachment.id,
          documentId: otherDoc.id,
        },
      },
    ]);
    expect(conflict.results[0]?.status).toBe("rejected");
    expect(conflict.results[0]?.errorCode).toBe("CONFLICT");

    // Binding to a missing/trashed doc rejects with NOT_FOUND
    const missingDocRes = await pushSyncOps(service, owner, "cli_att_1", [
      {
        partitionKey: att.attachment.id,
        op: {
          kind: "attachment.bind_document",
          entityId: att.attachment.id,
          documentId: asDocumentId("doc_missing_sync_01"),
        },
      },
    ]);
    expect(missingDocRes.results[0]?.status).toBe("rejected");
    expect(missingDocRes.results[0]?.errorCode).toBe("NOT_FOUND");
  });

  test("/api/v1/sync/pull replicates document icon/docStatus, document highlights, and workspace_tag entities", async () => {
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
    const hl = await owner.highlights.create(doc.id, {
      anchorKind: "document",
      noteMarkdown: "Pull check note",
    });
    await owner.tags.update("sync-pull-tag", {
      displayName: "Pull Tag",
      color: "#ef4444",
    });

    const pullRes = await owner.sync.pull({
      clientId: "cli_pull_probe",
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    const pulledDoc = pullRes.entries.find(
      (c) => c.entityType === "document" && c.entityId === doc.id,
    );
    const pulledHl = pullRes.entries.find(
      (c) => c.entityType === "document_highlight" && c.entityId === hl.id,
    );
    const pulledTag = pullRes.entries.find(
      (c) => c.entityType === "workspace_tag" && c.entityId === "sync-pull-tag",
    );

    const docData = pulledDoc?.op === "put" && !pulledDoc.oversize ? pulledDoc.data : null;
    const hlData = pulledHl?.op === "put" && !pulledHl.oversize ? pulledHl.data : null;
    const tagData = pulledTag?.op === "put" && !pulledTag.oversize ? pulledTag.data : null;

    expect((docData as { icon?: string; docStatus?: string } | null)?.icon).toBe("🛰️");
    expect((docData as { docStatus?: string } | null)?.docStatus).toBe("evergreen");
    expect((hlData as { anchorKind?: string } | null)?.anchorKind).toBe("document");
    expect((tagData as { color?: string } | null)?.color).toBe("#ef4444");

    // Verify patch_meta updates icon and docStatus cleanly via SyncPushService
    const hlSyncId = createClientDeterministicId(ID_PREFIXES.highlight);
    const pushRes = await owner.sync.push({
      clientId: "cli_pull_probe",
      protocolVersion: 1,
      mutations: [
        {
          mutationId: `mut_patch_meta_${mutSeq++}`,
          clientId: "cli_pull_probe",
          clientSeq: mutSeq,
          partitionKey: doc.id,
          createdAt: new Date().toISOString(),
          op: {
            kind: "document.patch_meta",
            entityId: asDocumentId(doc.id),
            patch: { icon: "🔭", docStatus: "archived" },
          },
        },
        {
          mutationId: `mut_hl_create_${mutSeq++}`,
          clientId: "cli_pull_probe",
          clientSeq: mutSeq,
          partitionKey: doc.id,
          createdAt: new Date().toISOString(),
          op: {
            kind: "highlight.create",
            entityId: hlSyncId,
            documentId: doc.id,
            baseDocVersion: doc.version,
            input: { anchorKind: "document", noteMarkdown: "Synced doc-level highlight" },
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
