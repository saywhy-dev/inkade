import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import type { AttachmentId, SpaceId } from "@inkade/core";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { registerAutoCleanup, startTestServer } from "../test/harness.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

interface AttachmentManifestEntry {
  readonly attachmentId: string;
  readonly entryPath: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly bindings: readonly {
    readonly documentPath: string;
    readonly documentId: string;
    readonly source: string;
    readonly role?: string;
  }[];
}

interface AttachmentManifest {
  readonly completeness: "complete" | "partial";
  readonly attachments: readonly AttachmentManifestEntry[];
  readonly missingAttachments: readonly { readonly attachmentId: string; readonly reason: string }[];
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function exportZip(baseUrl: string): Promise<{
  readonly response: Response;
  readonly bytes: Uint8Array;
  readonly entries: Record<string, Uint8Array>;
  readonly manifest: AttachmentManifest | null;
}> {
  const response = await fetch(`${baseUrl}/api/v1/export/zip`);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const entries = unzipSync(bytes);
  const rawManifest = entries["_inkade/attachments.json"];
  return {
    response,
    bytes,
    entries,
    manifest: rawManifest ? (JSON.parse(strFromU8(rawManifest)) as AttachmentManifest) : null,
  };
}

async function createDoc(
  client: ReturnType<typeof createInkadeClient>,
  spaceId: SpaceId,
  title: string,
  contentMarkdown = `# ${title}\n`,
  tags: readonly string[] = [],
) {
  return client.documents.create({
    spaceId,
    kind: "article",
    title,
    contentMarkdown,
    tags: [...tags],
  });
}

async function uploadAndBind(
  client: ReturnType<typeof createInkadeClient>,
  docId: string,
  filename: string,
  payload: string,
  role: "inline" | "cover" = "inline",
) {
  const bytes = encoder.encode(payload);
  const uploaded = await client.attachments.upload({
    filename,
    mimeType: "text/plain",
    data: bytes,
  });
  await client.attachments.bindEntity(uploaded.attachment.id, {
    entityType: "document",
    entityId: docId,
    role,
  });
  return { id: uploaded.attachment.id, bytes, sha256: sha256(bytes) };
}

async function firstSpaceId(
  client: ReturnType<typeof createInkadeClient>,
): Promise<SpaceId> {
  const spaces = await client.spaces.list();
  expect(spaces.length).toBeGreaterThan(0);
  return spaces[0]!.id;
}

describe("P0-05 workspace ZIP attachments", () => {
  test("1. entity_attachments-only bindings are exported (the reported .txt failure)", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const spaceId = await firstSpaceId(client);

    const minutesDoc = await createDoc(client, spaceId, "会议纪要");
    const originalDoc = await createDoc(client, spaceId, "ORIGINAL-702");
    const minutes = await uploadAndBind(client, minutesDoc.id, "会议纪要.txt", "minutes-body-p0-05");
    const original = await uploadAndBind(client, originalDoc.id, "ORIGINAL-702.txt", "original-body-p0-05");

    const exported = await exportZip(server.baseUrl);
    const manifest = exported.manifest;
    expect(manifest).not.toBeNull();
    expect(manifest!.attachments.map((item) => item.attachmentId).sort()).toEqual(
      [minutes.id, original.id].sort(),
    );
    for (const item of [minutes, original]) {
      const entry = manifest!.attachments.find((candidate) => candidate.attachmentId === item.id);
      expect(entry?.sha256).toBe(item.sha256);
      expect(new Uint8Array(exported.entries[entry!.entryPath]!)).toEqual(item.bytes);
      expect(entry?.bindings[0]?.source).toBe("entity_attachment");
    }
  });

  test("2. a markdown download URL with no binding is exported", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const spaceId = await firstSpaceId(client);
    const bytes = encoder.encode("referenced-only-body-p0-05");
    const uploaded = await client.attachments.upload({
      filename: "referenced.txt",
      mimeType: "text/plain",
      data: bytes,
    });
    await createDoc(
      client,
      spaceId,
      "引用型文档",
      `# 引用型文档\n\n[下载](/api/v1/attachments/${uploaded.attachment.id}/download)\n`,
    );

    const exported = await exportZip(server.baseUrl);
    const entry = exported.manifest?.attachments.find(
      (item) => item.attachmentId === uploaded.attachment.id,
    );
    expect(entry?.sha256).toBe(sha256(bytes));
    expect(entry?.bindings[0]?.source).toBe("markdown_ref");
    const markdownPath = Object.keys(exported.entries).find(
      (path) => path.endsWith(".md") && strFromU8(exported.entries[path]!).includes("引用型文档"),
    );
    expect(markdownPath).toBeTruthy();
    expect(strFromU8(exported.entries[markdownPath!]!)).not.toContain("/api/v1/attachments/");
    expect(strFromU8(exported.entries[markdownPath!]!)).toContain(entry!.entryPath);
  });

  test("3. identical filenames with different bytes never overwrite each other", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const spaceId = await firstSpaceId(client);
    const docA = await createDoc(client, spaceId, "同名 A");
    const docB = await createDoc(client, spaceId, "同名 B");
    const first = await uploadAndBind(client, docA.id, "report.txt", "first-content-p0-05");
    const second = await uploadAndBind(client, docB.id, "report.txt", "second-content-p0-05");
    expect(first.id).not.toBe(second.id);

    const exported = await exportZip(server.baseUrl);
    expect(exported.manifest?.attachments).toHaveLength(2);
    const firstEntry = exported.manifest!.attachments.find((item) => item.attachmentId === first.id);
    const secondEntry = exported.manifest!.attachments.find((item) => item.attachmentId === second.id);
    expect(firstEntry?.entryPath).not.toBe(secondEntry?.entryPath);
    expect(firstEntry?.filename).toBe("report.txt");
    expect(new Uint8Array(exported.entries[firstEntry!.entryPath]!)).toEqual(first.bytes);
    expect(new Uint8Array(exported.entries[secondEntry!.entryPath]!)).toEqual(second.bytes);
  });

  test("4. one attachment referenced many times is packed once with every binding recorded", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const spaceId = await firstSpaceId(client);
    const docA = await createDoc(client, spaceId, "绑定文档");
    const docB = await createDoc(
      client,
      spaceId,
      "引用文档",
      `# 引用文档\n\n[下载](/api/v1/attachments/PLACEHOLDER/download)\n`,
    );
    const bytes = encoder.encode("shared-content-p0-05");
    const uploaded = await client.attachments.upload({
      filename: "shared.txt",
      mimeType: "text/plain",
      data: bytes,
    });
    await client.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docA.id,
      role: "inline",
    });
    await client.attachments.bindEntity(uploaded.attachment.id, {
      entityType: "document",
      entityId: docB.id,
      role: "cover",
    });
    await client.documents.update(docB.id, {
      contentMarkdown: `# 引用文档\n\n[下载](/api/v1/attachments/${uploaded.attachment.id}/download) [再下载](/api/v1/attachments/${uploaded.attachment.id}/download)\n`,
    });

    const exported = await exportZip(server.baseUrl);
    const entries = Object.keys(exported.entries).filter((path) =>
      path.startsWith("_attachments/"),
    );
    expect(entries).toHaveLength(1);
    const manifest = exported.manifest!.attachments;
    expect(manifest).toHaveLength(1);
    const sources = manifest[0]!.bindings.map((binding) => binding.source).sort();
    expect(sources.filter((source) => source === "entity_attachment")).toHaveLength(2);
    expect(sources).toContain("markdown_ref");
    expect(new Set(manifest[0]!.bindings.map((b) => b.documentId))).toEqual(
      new Set([docA.id, docB.id]),
    );
  });

  test("5. a missing blob produces partial status in manifest and HTTP headers", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const spaceId = await firstSpaceId(client);
    const doc = await createDoc(client, spaceId, "缺失附件文档");
    const uploaded = await uploadAndBind(client, doc.id, "missing-blob.txt", "gone-p0-05");
    rmSync(join(server.dataDir, "attachments", DEFAULT_WORKSPACE_ID, uploaded.id), { force: true });

    const exported = await exportZip(server.baseUrl);
    expect(exported.manifest?.completeness).toBe("partial");
    expect(exported.manifest?.missingAttachments.map((item) => item.attachmentId)).toContain(
      uploaded.id,
    );
    expect(exported.response.headers.get("X-Inkade-Export-Completeness")).toBe("partial");
    expect(exported.response.headers.get("X-Inkade-Export-Missing-Attachments-Count")).toBe("1");
    expect(exported.manifest?.attachments ?? []).toHaveLength(0);
  });

  test("6. a scoped token never receives out-of-scope attachment bytes or paths", async () => {
    const server = await startTestServer();
    const client = createInkadeClient({ baseUrl: server.baseUrl });
    const publicSpace = await client.spaces.create({ parentId: null, name: "P0-05 Public", slug: "p005-public" });
    const secretSpace = await client.spaces.create({ parentId: null, name: "P0-05 Secret", slug: "p005-secret" });
    const publicDoc = await createDoc(client, publicSpace.id, "公开文档", "# 公开文档\n", ["public"]);
    const secretDoc = await createDoc(client, secretSpace.id, "机密文档", "# 机密文档\n", ["public"]);
    const publicAttachment = await uploadAndBind(client, publicDoc.id, "public.txt", "public-p0-05");
    const secretAttachment = await uploadAndBind(client, secretDoc.id, "secret.txt", "secret-p0-05");

    const { rawToken } = await client.tokens.create({
      name: "p005-scoped",
      scope: {
        permission: "read",
        spaceIds: [publicSpace.id],
        includeDescendants: true,
        allowedEntityTypes: ["space", "document", "attachment_meta"],
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const scopedResponse = await fetch(`${server.baseUrl}/api/v1/export/zip`, {
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(scopedResponse.status).toBe(200);
    const scopedBytes = new Uint8Array(await scopedResponse.arrayBuffer());
    const scopedEntries = unzipSync(scopedBytes);
    const scopedManifestRaw = scopedEntries["_inkade/attachments.json"];
    const scopedManifest = scopedManifestRaw
      ? (JSON.parse(strFromU8(scopedManifestRaw)) as AttachmentManifest)
      : null;

    const names = Object.keys(scopedEntries);
    expect(names.some((name) => name.includes(secretAttachment.id))).toBe(false);
    expect(strFromU8(scopedBytes)).not.toContain("secret-p0-05");
    expect(scopedManifest?.attachments.map((item) => item.attachmentId)).toEqual([
      publicAttachment.id,
    ]);
    expect(scopedResponse.headers.get("X-Inkade-Export-Completeness")).toBe("complete");
  });

  test("7. a fresh empty workspace restores bytes, SHA-256, and document bindings", async () => {
    const source = await startTestServer({ prefix: "inkade-p005-source-" });
    const target = await startTestServer({ prefix: "inkade-p005-target-" });
    const sourceClient = createInkadeClient({ baseUrl: source.baseUrl });
    const spaceId = await firstSpaceId(sourceClient);

    const boundDoc = await createDoc(sourceClient, spaceId, "仅绑定文档");
    const bound = await uploadAndBind(sourceClient, boundDoc.id, "会议纪要.txt", "restore-bound-p0-05");
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const pngUpload = await sourceClient.attachments.upload({
      filename: "linked.png",
      mimeType: "image/png",
      data: pngBytes,
    });
    await createDoc(
      sourceClient,
      spaceId,
      "正文链接文档",
      `# 正文链接文档\n\n![图](/api/v1/attachments/${pngUpload.attachment.id}/download)\n`,
    );

    const exported = await exportZip(source.baseUrl);
    expect(exported.manifest?.completeness).toBe("complete");

    const importResponse = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "p005-export.zip",
        payloadBase64: Buffer.from(exported.bytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importResponse.status).toBe(201);
    const imported = (await importResponse.json()) as {
      attachmentIds: string[];
      warnings: string[];
    };

    const db = new Database(target.dbPath, { readonly: true });
    const restored = db
      .query(
        `SELECT a.id AS id, a.sha256 AS sha256, a.byte_size AS byteSize, a.filename AS filename,
                e.entity_id AS entityId, e.entity_type AS entityType, d.title AS documentTitle
         FROM entity_attachments e
         JOIN attachments a ON a.id = e.attachment_id
         JOIN documents d ON d.id = e.entity_id AND e.entity_type = 'document'
         WHERE e.workspace_id = ? AND e.deleted_at IS NULL`,
      )
      .all(DEFAULT_WORKSPACE_ID) as {
      readonly id: string;
      readonly sha256: string;
      readonly byteSize: number;
      readonly filename: string;
      readonly entityId: string;
      readonly entityType: string;
      readonly documentTitle: string;
    }[];
    db.close();

    const boundEntry = exported.manifest!.attachments.find((item) => item.attachmentId === bound.id);
    expect(
      restored.some(
        (row) =>
          row.sha256 === bound.sha256 &&
          row.filename === "会议纪要.txt" &&
          row.byteSize === bound.bytes.byteLength &&
          row.entityType === "document" &&
          row.entityId.length > 0 &&
          row.documentTitle === "仅绑定文档",
      ),
    ).toBe(true);
    expect(imported.attachmentIds.length).toBeGreaterThanOrEqual(2);

    const targetClient = createInkadeClient({ baseUrl: target.baseUrl });
    const bytesByHash = new Map<string, Uint8Array>();
    for (const id of imported.attachmentIds) {
      const download = await targetClient.attachments.download(id as AttachmentId);
      bytesByHash.set(sha256(download), download);
    }
    expect(bytesByHash.get(bound.sha256)).toEqual(bound.bytes);
    expect(bytesByHash.get(sha256(pngBytes))).toEqual(pngBytes);
    expect(restored.some((row) => row.sha256 === sha256(pngBytes))).toBe(false);
    expect(boundEntry?.bindings[0]?.source).toBe("entity_attachment");
    expect(imported.warnings.filter((warning) => /partial|missing|hash/i.test(warning))).toEqual([]);
  });

  test("8. restoring a partial archive reports the missing attachment honestly", async () => {
    const source = await startTestServer({ prefix: "inkade-p005-partial-source-" });
    const target = await startTestServer({ prefix: "inkade-p005-partial-target-" });
    const sourceClient = createInkadeClient({ baseUrl: source.baseUrl });
    const spaceId = await firstSpaceId(sourceClient);
    const doc = await createDoc(sourceClient, spaceId, "残包文档");
    const uploaded = await uploadAndBind(sourceClient, doc.id, "lost.txt", "lost-p0-05");
    rmSync(join(source.dataDir, "attachments", DEFAULT_WORKSPACE_ID, uploaded.id), { force: true });

    const exported = await exportZip(source.baseUrl);
    expect(exported.response.headers.get("X-Inkade-Export-Completeness")).toBe("partial");

    const importResponse = await fetch(`${target.baseUrl}/api/v1/import/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "obsidian",
        filename: "p005-partial.zip",
        payloadBase64: Buffer.from(exported.bytes).toString("base64"),
        conflictPolicy: "rename",
      }),
    });
    expect(importResponse.status).toBe(201);
    const imported = (await importResponse.json()) as {
      attachmentIds: string[];
      warnings: string[];
      attachmentRestore?: {
        completeness: string;
        missingAttachments: readonly { readonly attachmentId: string }[];
      };
    };
    expect(imported.attachmentRestore?.completeness).toBe("partial");
    expect(imported.attachmentRestore?.missingAttachments.map((item) => item.attachmentId)).toContain(
      uploaded.id,
    );
    expect(imported.warnings.some((warning) => warning.includes("missing at export time"))).toBe(true);
    expect(imported.attachmentIds).toEqual([]);
  });
});
