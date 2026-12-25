import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import {
  asApiTokenId,
  asSpaceId,
  InkadeError,
  type Space,
  type TokenScope,
} from "@inkade/core";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";
import { resolveBlobPath } from "../blob-workspace-lock.ts";
import type { Principal } from "../../types.ts";
import {
  buildStandaloneObjectExport,
  planStandaloneObjectExport,
  streamStandaloneObjectExport,
} from "./standalone-objects.ts";
import { AttachmentStageSession, StreamingZipWriter } from "./streaming-zip-writer.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

function tokenPrincipal(
  workspaceId: Principal["workspaceId"],
  scope: Partial<TokenScope>,
): Principal {
  const tokenId = asApiTokenId("tok_standalone_export");
  return {
    kind: "token",
    tokenId,
    tokenName: "standalone-export",
    workspaceId,
    scope: {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      ...scope,
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

const TYPE_ID = "custom:standalone_export_asset";

function field(key: string) {
  return {
    key,
    label: key,
    type: "text" as const,
    options: [],
    showInTable: true,
    showInCard: true,
    requiredByAgent: false,
  };
}

describe("standalone object export", () => {
  test("exports workspace fields only and drops links whose endpoints are not exported", async () => {
    const harness = await createTestApp({ prefix: "inkade-export-objects-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);
    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Standalone export asset",
      pluralName: "Standalone export assets",
      capabilities: ["customProperties", "attachments", "tags"],
    });
    await kernel.object.upsertPropertySchema(ws, {
      entityType: TYPE_ID,
      scopeType: "workspace",
      fields: [field("shared_field")],
    });
    await kernel.object.upsertPropertySchema(ws, {
      entityType: TYPE_ID,
      scopeType: "space",
      scopeId: asSpaceId("spc_inbox"),
      fields: [field("inbox_secret")],
    });

    const objectA = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Export A",
      spaceId: asSpaceId("spc_research"),
      data: { shared_field: "visible" },
    });
    const objectB = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Export B",
      spaceId: asSpaceId("spc_research"),
      data: { shared_field: "companion" },
    });
    const hiddenObject = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Inbox object",
      spaceId: asSpaceId("spc_inbox"),
      data: { shared_field: "hidden" },
    });

    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "readable.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: objectA.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });

    await kernel.object.createLink(ws, {
      srcType: TYPE_ID,
      srcId: objectA.id,
      srcSpaceId: asSpaceId("spc_research"),
      dstType: TYPE_ID,
      dstId: objectB.id,
      dstSpaceId: asSpaceId("spc_research"),
      relationKind: "relates_to",
    });
    await kernel.object.createLink(ws, {
      srcType: TYPE_ID,
      srcId: hiddenObject.id,
      srcSpaceId: asSpaceId("spc_inbox"),
      dstType: TYPE_ID,
      dstId: objectB.id,
      dstSpaceId: asSpaceId("spc_research"),
      relationKind: "relates_to",
    });

    const reader = tokenPrincipal(ws, {
      spaceIds: [asSpaceId("spc_research")],
      allowedEntityTypes: [TYPE_ID, "attachment_meta"],
    });
    const result = await buildStandaloneObjectExport({
      kernel,
      principal: reader,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([
        [asSpaceId("spc_research"), "research"],
        [asSpaceId("spc_inbox"), "inbox"],
      ]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(result.manifest.completeness).toBe("complete");
    expect(result.manifest.missingFiles).toEqual([]);
    expect(result.manifest.objectLinks).toHaveLength(1);
    expect(result.manifest.objectLinks[0]?.srcId).toBe(objectA.id as never);
    const exportedType = result.manifest.objectTypes.find((type) => type.typeId === TYPE_ID);
    expect(exportedType?.fields.map((item) => item.key)).toEqual(["shared_field"]);
    const entry = result.manifest.objects.find((item) => item.objectId === objectA.id);
    expect(entry?.files).toHaveLength(1);
  });

  test("reports hash mismatches as missing files with the closed reason", async () => {
    const harness = await createTestApp({ prefix: "inkade-export-hash-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);
    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Hash export asset",
      pluralName: "Hash export assets",
      capabilities: ["attachments"],
    });
    const object = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Hash host",
      spaceId: asSpaceId("spc_research"),
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "integrity.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: object.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });
    const blobPath = resolveBlobPath(
      join(harness.dataDir, "attachments"),
      uploaded.attachment.storageKey,
    );
    writeFileSync(blobPath, new Uint8Array([9, 9, 9, 9]));
    const corrupted = await buildStandaloneObjectExport({
      kernel,
      principal: owner,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(corrupted.manifest.completeness).toBe("partial");
    expect(corrupted.manifest.missingFiles).toHaveLength(1);
    expect(corrupted.manifest.missingFiles[0]?.reason).toBe("hash_mismatch");
    expect(corrupted.manifest.missingFiles[0]?.blobId).toBe(uploaded.attachment.id);

    const origGetAttachment = services.attachment.getAttachment.bind(services.attachment);
    services.attachment.getAttachment = () => Promise.reject(new InkadeError("INTERNAL_ERROR", "io boom"));
    try {
      const readFailed = await buildStandaloneObjectExport({
        kernel,
        principal: owner,
        attachmentService: services.attachment,
        allSpaces: spaces,
        spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
        exportedSpaceIds: new Set([asSpaceId("spc_research")]),
      });
      expect(readFailed.manifest.missingFiles).toHaveLength(1);
      expect(readFailed.manifest.missingFiles[0]?.reason).toBe("read_error");
    } finally {
      services.attachment.getAttachment = origGetAttachment;
    }
  });

  test("silently excludes live blobs whose attachment scope is unreadable", async () => {
    const harness = await createTestApp({ prefix: "inkade-export-denied-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);
    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Denied export asset",
      pluralName: "Denied export assets",
      capabilities: ["attachments"],
    });
    const object = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Denied export",
      spaceId: asSpaceId("spc_research"),
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "denied.png",
      mimeType: "image/png",
      bytes: new Uint8Array([5, 6, 7]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: object.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });
    const reader = tokenPrincipal(ws, {
      spaceIds: [asSpaceId("spc_research")],
      allowedEntityTypes: [TYPE_ID],
    });
    const result = await buildStandaloneObjectExport({
      kernel,
      principal: reader,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(result.manifest.completeness).toBe("complete");
    expect(result.manifest.missingFiles).toEqual([]);
    const entry = result.manifest.objects.find((item) => item.objectId === object.id);
    expect(entry?.files).toEqual([]);
  });

  test("P1-4: packages authorized standalone coverBlobId & inline_ref, strips unauthorized cover, and paginates >500 links", async () => {
    const harness = await createTestApp({ prefix: "inkade-export-cover-links-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);
    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Cover & links asset",
      pluralName: "Cover & links assets",
      capabilities: ["attachments", "links"],
    });

    const standaloneCover = await services.attachment.uploadAttachment(owner, {
      filename: "standalone-cover.png",
      mimeType: "image/png",
      bytes: new Uint8Array([10, 20, 30, 40]),
    });
    const inlineImg = await services.attachment.uploadAttachment(owner, {
      filename: "inline-img.png",
      mimeType: "image/png",
      bytes: new Uint8Array([40, 30, 20, 10]),
    });
    const secretInboxDoc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_inbox"),
      kind: "article",
      title: "Secret inbox doc",
      contentMarkdown: "secret",
    });
    const secretCover = await services.attachment.uploadAttachment(owner, {
      filename: "secret-cover.png",
      mimeType: "image/png",
      bytes: new Uint8Array([99, 98, 97]),
      bindTarget: { entityType: "document", entityId: secretInboxDoc.id, role: "cover" },
    });

    const hostWithCover = await services.objects.createObject(owner, {
      typeId: TYPE_ID,
      spaceId: asSpaceId("spc_research"),
      title: "Standalone cover host",
      summary: `![inline](/api/v1/attachments/${inlineImg.attachment.id}/download)`,
      coverBlobId: standaloneCover.attachment.id,
    });
    const hiddenCoverHost = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      spaceId: asSpaceId("spc_research"),
      title: "Hidden cover host",
      coverBlobId: secretCover.attachment.id,
    });

    // Create 505 links to prove export does not truncate at 500.
    const targets = await Promise.all(
      Array.from({ length: 505 }, (_, i) =>
        kernel.object.createObject(ws, {
          typeId: TYPE_ID,
          spaceId: asSpaceId("spc_research"),
          title: `Target ${i}`,
        }),
      ),
    );
    for (const target of targets) {
      await kernel.object.createLink(ws, {
        srcType: TYPE_ID,
        srcId: hostWithCover.id,
        srcSpaceId: asSpaceId("spc_research"),
        dstType: TYPE_ID,
        dstId: target.id,
        dstSpaceId: asSpaceId("spc_research"),
        relationKind: "relates_to",
      });
    }

    const ownerExport = await buildStandaloneObjectExport({
      kernel,
      principal: owner,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(ownerExport.manifest.completeness).toBe("complete");
    expect(ownerExport.manifest.objectLinks).toHaveLength(505);
    const exportedHost = ownerExport.manifest.objects.find(
      (item) => item.objectId === hostWithCover.id,
    );
    expect(exportedHost?.coverBlobId).toBe(standaloneCover.attachment.id);
    expect(exportedHost?.files.some((f) => f.blobId === standaloneCover.attachment.id)).toBe(true);
    expect(exportedHost?.files.some((f) => f.blobId === inlineImg.attachment.id)).toBe(true);

    // Scoped token with TYPE_ID + attachment_meta reads hostWithCover's cover & inline_ref;
    // without attachment_meta, coverBlobId is unauthorized and stripped to null.
    const scopedReader = tokenPrincipal(ws, {
      spaceIds: [asSpaceId("spc_research")],
      allowedEntityTypes: [TYPE_ID, "attachment_meta"],
    });
    const scopedExport = await buildStandaloneObjectExport({
      kernel,
      principal: scopedReader,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(scopedExport.manifest.completeness).toBe("complete");
    const scopedHost = scopedExport.manifest.objects.find(
      (item) => item.objectId === hostWithCover.id,
    );
    expect(scopedHost?.coverBlobId).toBe(standaloneCover.attachment.id);

    const noMetaReader = tokenPrincipal(ws, {
      spaceIds: [asSpaceId("spc_research")],
      allowedEntityTypes: [TYPE_ID],
    });
    const strippedExport = await buildStandaloneObjectExport({
      kernel,
      principal: noMetaReader,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });
    expect(strippedExport.manifest.completeness).toBe("complete");
    const scopedDeniedCover = strippedExport.manifest.objects.find(
      (item) => item.objectId === hiddenCoverHost.id,
    );
    expect(scopedDeniedCover?.coverBlobId).toBeNull();
    expect(scopedDeniedCover?.files).toEqual([]);
  });

  test("exportWorkspaceZip and GET /api/v1/export/zip report partial completeness when only a standalone object blob is missing", async () => {
    const server = await startTestServer({ prefix: "inkade-export-zip-partial-obj-" });
    const { kernel, services } = server.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;

    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Partial zip asset",
      pluralName: "Partial zip assets",
      capabilities: ["attachments"],
    });
    const object = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Object with missing blob",
      spaceId: asSpaceId("spc_research"),
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "gone.bin",
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([7, 8, 9]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: object.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });

    const blobPath = resolveBlobPath(
      join(server.dataDir, "attachments"),
      uploaded.attachment.storageKey,
    );
    unlinkSync(blobPath);

    const exported = await services.export.exportWorkspaceZip(owner);
    expect(exported.completeness).toBe("partial");
    expect(exported.missingAttachmentsCount).toBe(0);

    const res = await fetch(`${server.baseUrl}/api/v1/export/zip`);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Inkade-Export-Completeness")).toBe("partial");

    const auditRow = server.instance.sqlite
      .query<{ summary: string }, [string]>(
        "SELECT summary FROM audit_logs WHERE workspace_id = ? AND action = 'workspace.export.zip' ORDER BY created_at DESC LIMIT 1",
      )
      .get(ws);
    expect(auditRow?.summary).toContain("(partial)");
  });

  test("P1-1 TOCTOU: deleting a standalone object blob between Phase 1 and Phase 2 reports partial in objects.json and backup-manifest.json", async () => {
    const server = await startTestServer({ prefix: "inkade-obj-toctou-" });
    const { kernel, services } = server.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;

    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "TOCTOU object asset",
      pluralName: "TOCTOU object assets",
      capabilities: ["attachments"],
    });
    const object = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "TOCTOU standalone host",
      spaceId: asSpaceId("spc_research"),
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "toctou-obj.bin",
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([1, 2, 3, 4, 5]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: object.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });

    const origGetAttachment = services.attachment.getAttachment.bind(services.attachment);
    let tombstoned = false;
    services.attachment.getAttachment = async (principal, attachmentId) => {
      if (!tombstoned && attachmentId === uploaded.attachment.id) {
        tombstoned = true;
        server.instance.sqlite
          .query("UPDATE blobs SET deleted_at = ? WHERE id = ?")
          .run(new Date().toISOString(), uploaded.attachment.id);
      }
      return await origGetAttachment(principal, attachmentId);
    };

    try {
      const exported = await services.export.exportWorkspaceZip(owner);
      expect(exported.completeness).toBe("partial");
      const entries = unzipSync(exported.bytes);
      const objectsManifest = JSON.parse(
        new TextDecoder().decode(entries["_inkade/objects.json"]),
      ) as {
        readonly completeness: string;
        readonly missingFiles: readonly {
          readonly objectId: string;
          readonly blobId: string;
          readonly reason: string;
        }[];
      };
      const backupManifest = JSON.parse(
        new TextDecoder().decode(entries["_inkade/backup-manifest.json"]),
      ) as { readonly completeness: string };
      expect(objectsManifest.completeness).toBe("partial");
      expect(objectsManifest.missingFiles).toEqual([
        { objectId: object.id, blobId: uploaded.attachment.id, reason: "missing_file" },
      ]);
      expect(backupManifest.completeness).toBe("partial");
    } finally {
      services.attachment.getAttachment = origGetAttachment;
    }
  });

  test("P2-3: streamStandaloneObjectExport deduplicates identical SHA-256 across different blobIds without double-charging maxTotalBytes", async () => {
    const harness = await createTestApp({ prefix: "inkade-obj-dedup-budget-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);

    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Dedup budget asset",
      pluralName: "Dedup budget assets",
      capabilities: ["attachments"],
    });
    const host = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Dedup Host",
      spaceId: asSpaceId("spc_research"),
    });
    const payload = new Uint8Array(1000);
    payload.fill(0x42);
    const dupA = await services.attachment.uploadAttachment(owner, {
      filename: "dup-a.bin",
      mimeType: "application/octet-stream",
      bytes: payload,
    });
    const dupB = await services.attachment.uploadAttachment(owner, {
      filename: "dup-b.bin",
      mimeType: "application/octet-stream",
      bytes: payload,
    });
    expect(dupA.attachment.id).not.toBe(dupB.attachment.id);
    expect(dupA.attachment.sha256).toBe(dupB.attachment.sha256);

    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: host.id,
      blobId: dupA.attachment.id,
      role: "primary",
      source: "explicit",
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: host.id,
      blobId: dupB.attachment.id,
      role: "attachment",
      source: "explicit",
    });

    const plan = await planStandaloneObjectExport({
      kernel,
      principal: owner,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    });

    const tmp = mkdtempSync(join(tmpdir(), "inkade-dedup-zip-"));
    const writer = await StreamingZipWriter.create({
      filePath: join(tmp, "dedup.zip"),
      maxTotalBytes: 1200,
    });
    const stageSession = new AttachmentStageSession(tmp);
    try {
      const streamed = await streamStandaloneObjectExport({
        plan,
        kernel,
        principal: owner,
        attachmentService: services.attachment,
        writer,
        stageSession,
      });
      expect(streamed.manifest.completeness).toBe("complete");
      expect(streamed.manifest.objects[0]?.files).toHaveLength(2);
      expect(writer.getUncompressedBytes()).toBe(1000);
      await writer.finish();
    } finally {
      await stageSession.close();
      await writer.abortAndCleanup();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
