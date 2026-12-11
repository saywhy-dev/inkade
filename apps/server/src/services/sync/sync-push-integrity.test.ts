import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  type SyncMutationOp,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import { SyncPushService } from "./sync-push-service.ts";

registerAutoCleanup();

async function setupHarness() {
  const harness = await createTestApp({ prefix: "inkade-sync-integrity-", inMemory: true });
  const service = new SyncPushService({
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
  return { instance: harness.instance, service };
}

let mutationCounter = 1;

async function pushOp(
  service: SyncPushService,
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
): Promise<Awaited<ReturnType<SyncPushService["push"]>>["results"][number]> {
  const response = await service.push(makeOwnerPrincipal(), {
    clientId,
    protocolVersion: 1,
    mutations: [
      {
        mutationId: `mut_integrity_${mutationCounter++}`,
        clientId,
        clientSeq: mutationCounter,
        partitionKey,
        createdAt: new Date().toISOString(),
        op,
      },
    ],
  });
  return response.results[0]!;
}

describe("Sync push dual-engine write integrity", () => {
  test("document.update_content rejects outline documents exactly like the REST/MCP path and leaves no illegal revision, dirty FTS or version bump", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;

    const doc = await instance.repos.document.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "outline guard",
      contentMarkdown: "",
    });
    await instance.repos.revisionLink.ensureOutlineBaselineRevision(doc);
    await instance.repos.outline.createOutlineNode(wsId, {
      documentId: doc.id,
      parentNodeId: null,
      contentMarkdown: "原始节点内容",
      noteMarkdown: "",
      collapsed: false,
      checked: null,
    });

    const before = await instance.repos.document.getDocumentById(wsId, doc.id);
    const bogus = "- 全新的内容，完全替换\n- 第二行\n";
    const result = await pushOp(service, "cli_outline_guard", `doc:${doc.id}`, {
      kind: "document.update_content",
      entityId: doc.id,
      baseVersion: before!.version,
      contentMarkdown: bogus,
      contentSha256: sha256Hex(bogus),
    });

    expect(result.status).toBe("rejected");
    expect(result.errorCode).toBe("VALIDATION_ERROR");
    expect(result.errorMessage).toContain("outline node operations");

    const after = await instance.repos.document.getDocumentById(wsId, doc.id);
    expect(after!.version).toBe(before!.version);
    expect(after!.contentMarkdown).toBe(before!.contentMarkdown);

    const nodes = await instance.repos.outline.listOutlineNodes(doc.id);
    expect(nodes.map((node) => node.contentMarkdown)).toEqual(["原始节点内容"]);

    const latestRevision = await instance.repos.revisionLink.getLatestRevision(doc.id);
    expect(latestRevision?.contentMarkdown).not.toBe(bogus);
    const rawRevision = instance.sqlite
      .query<
        { content_markdown: string; outline_snapshot_json: string | null },
        [string]
      >(
        "SELECT content_markdown, outline_snapshot_json FROM document_revisions WHERE document_id = ? ORDER BY version DESC LIMIT 1",
      )
      .get(doc.id);
    expect(rawRevision?.content_markdown).not.toBe(bogus);
    expect(rawRevision?.outline_snapshot_json).not.toBeNull();

    const ftsRow = instance.sqlite
      .query<{ body: string }, [string]>("SELECT body FROM search_fts WHERE entity_key = ?")
      .get(`doc:${doc.id}`);
    expect(ftsRow?.body ?? "").not.toContain("全新的内容");
  });

  test("outline.batch echoes the document's own entity_seq so local document syncSeq matches server checksums and bucket verification converges", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;

    const doc = await instance.repos.document.createDocument(wsId, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "outline",
      title: "entity seq drift",
      contentMarkdown: "",
    });
    await instance.repos.revisionLink.ensureOutlineBaselineRevision(doc);

    const nodeIds = Array.from({ length: 5 }, () =>
      createClientDeterministicId(ID_PREFIXES.outlineNode),
    );
    const result = await pushOp(service, "cli_outline_seq", `doc:${doc.id}`, {
      kind: "outline.batch",
      entityId: doc.id,
      operations: nodeIds.map((nodeId, index) => ({
        op: "create" as const,
        id: nodeId,
        parentNodeId: index === 0 ? null : nodeIds[index - 1]!,
        contentMarkdown: `offline node ${index}`,
        noteMarkdown: "",
        collapsed: false,
        checked: null,
      })),
    });

    expect(result.status).toBe("applied");
    const serverDocSeq = await instance.repos.sync.getEntityChecksumSeq(wsId, "document", doc.id);
    expect(serverDocSeq).not.toBeNull();
    expect(result.syncSeq).toBe(serverDocSeq!);

    // The document's own changelog entry must exist so other clients learn the new version too.
    const changelog = await instance.repos.sync.listChangelogSince(wsId, 0, { limit: 2000 });
    const docRow = changelog.find(
      (row) => row.entityType === "document" && row.entityId === doc.id,
    );
    expect(docRow?.op).toBe("put");
    expect(docRow?.syncSeq).toBe(serverDocSeq!);

    // Every outline node written by the batch also owns a checksum row.
    for (const nodeId of nodeIds) {
      const nodeSeq = await instance.repos.sync.getEntityChecksumSeq(wsId, "outline_node", nodeId);
      expect(nodeSeq).not.toBeNull();
    }
  });

  test("daily.append echoes the daily document's entity_seq and records its changelog put", async () => {
    const { instance, service } = await setupHarness();
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);

    const result = await pushOp(service, "cli_daily_seq", "daily:2026-12-08", {
      kind: "daily.append",
      entityId: createClientDeterministicId(ID_PREFIXES.document),
      nodeId,
      date: "2026-12-08",
      input: {
        contentMarkdown: "daily offline node",
        noteMarkdown: "",
        collapsed: false,
        checked: null,
      },
    });

    expect(result.status).toBe("applied");
    const dailyDocId = asDocumentId(result.canonicalDocumentId!);
    const serverDocSeq = await instance.repos.sync.getEntityChecksumSeq(
      wsId,
      "document",
      dailyDocId,
    );
    expect(serverDocSeq).not.toBeNull();
    expect(result.syncSeq).toBe(serverDocSeq!);

    const changelog = await instance.repos.sync.listChangelogSince(wsId, 0, { limit: 2000 });
    const docRow = changelog.find(
      (row) => row.entityType === "document" && row.entityId === dailyDocId,
    );
    expect(docRow?.op).toBe("put");
    expect(docRow?.syncSeq).toBe(serverDocSeq!);
  });
});
