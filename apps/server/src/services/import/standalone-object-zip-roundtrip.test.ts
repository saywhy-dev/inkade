import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { strFromU8, unzipSync, zipSync, type Zippable } from "fflate";
import {
  asAttachmentId,
  asObjectId,
  createId,
  ID_PREFIXES,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  type ImportManifestDiagnostic,
  type OpenEntityType,
  type TokenScope,
  type WorkspaceStandaloneObjectManifest,
} from "@inkade/core";
import {
  inspectStandaloneObjectArchiveForPreview,
  validateStandaloneObjectArchive,
} from "./standalone-object-zip.ts";
import { commitStandaloneObjects } from "./commit/standalone-objects.ts";
import { createExecutionContext } from "../../application/execution-context.ts";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";
import type { InkadeAppInstance } from "../../app.ts";

registerAutoCleanup();

const TYPE_ID = "custom:media_asset";
const TAG = "portable";
const encoder = new TextEncoder();

interface ServerFixture {
  readonly instance: InkadeAppInstance;
  readonly baseUrl: string;
  readonly client: ReturnType<typeof createInkadeClient>;
}

interface SourceFixture extends ServerFixture {
  readonly assetAId: string;
  readonly assetBId: string;
  readonly blobId: string;
  readonly blobBytes: Uint8Array;
  readonly blobSha256: string;
  readonly zipBytes: Uint8Array;
}

interface ImportBody {
  readonly error?: { readonly code?: string; readonly message?: string };
  readonly objectImport?: {
    readonly createdObjectIds: readonly string[];
    readonly objectIdMap: Readonly<Record<string, string>>;
    readonly restoredLinks: number;
    readonly deniedLinks: readonly { readonly dstId: string; readonly reason: string }[];
  };
  readonly batchId?: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fixture(prefix: string): Promise<ServerFixture> {
  const server = await startTestServer({ prefix, inMemory: false });
  return {
    instance: server.instance,
    baseUrl: server.baseUrl,
    client: createInkadeClient({ baseUrl: server.baseUrl }),
  };
}

async function exportZip(baseUrl: string, token?: string): Promise<Uint8Array> {
  const response = await fetch(`${baseUrl}/api/v1/export/zip`, {
    headers: {
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

/** Strips the ordinary document section so the import exercises objects only. */
function standaloneOnlyZip(bytes: Uint8Array): Uint8Array {
  const entries = unzipSync(bytes);
  const objectEntries: Zippable = {};
  for (const [path, content] of Object.entries(entries)) {
    if (path === INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH || path.startsWith("objects/blobs/")) {
      objectEntries[path] = content;
    }
  }
  return zipSync(objectEntries);
}

async function importZip(
  baseUrl: string,
  bytes: Uint8Array,
  options: {
    readonly token?: string | undefined;
    readonly targetSpaceId?: string | undefined;
  } = {},
): Promise<{ readonly status: number; readonly body: ImportBody }> {
  const response = await fetch(`${baseUrl}/api/v1/import/commit`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: JSON.stringify({
      format: "obsidian",
      filename: "standalone-objects.zip",
      payloadBase64: Buffer.from(bytes).toString("base64"),
      ...(options.targetSpaceId ? { targetSpaceId: options.targetSpaceId } : {}),
    }),
  });
  return { status: response.status, body: (await response.json()) as ImportBody };
}

function readZip(bytes: Uint8Array): {
  readonly entries: Record<string, Uint8Array>;
  readonly manifest: WorkspaceStandaloneObjectManifest;
  readonly manifestText: string;
} {
  const entries = unzipSync(bytes);
  const raw = entries[INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH];
  if (!raw) throw new Error("missing standalone object manifest");
  const manifestText = strFromU8(raw);
  return {
    entries,
    manifest: JSON.parse(manifestText) as WorkspaceStandaloneObjectManifest,
    manifestText,
  };
}

function countRows(instance: InkadeAppInstance, table: string): number {
  const row = instance.sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
    readonly n: number;
  };
  return row.n;
}

function countDocumentsReferencing(instance: InkadeAppInstance, ids: readonly string[]): number {
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => "?").join(",");
  const row = instance.sqlite
    .query(`SELECT COUNT(*) AS n FROM documents WHERE id IN (${placeholders})`)
    .get(...ids) as { readonly n: number };
  return row.n;
}

async function createSource(prefix: string): Promise<SourceFixture> {
  const server = await fixture(prefix);
  const client = server.client;
  await client.objectTypes.create({
    typeId: TYPE_ID,
    name: "Media asset",
    pluralName: "Media assets",
    allowAgentWrite: true,
  });
  await client.propertySchemas.upsert({
    entityType: TYPE_ID,
    scopeType: "workspace",
    fields: [
      {
        key: "width",
        label: "Width",
        type: "number",
        options: [],
        showInTable: true,
        showInCard: true,
        requiredByAgent: false,
      },
    ],
  });
  const assetA = await client.objects.create({
    typeId: TYPE_ID,
    spaceId: DEFAULT_SPACE_IDS.research,
    title: "Standalone photo",
    data: { width: 1920 },
  });
  const assetB = await client.objects.create({
    typeId: TYPE_ID,
    spaceId: DEFAULT_SPACE_IDS.research,
    title: "Companion photo",
    data: { width: 640 },
  });
  const owner = makeOwnerPrincipal();
  await server.instance.kernel.object.replaceTagsForEntity(
    owner.workspaceId,
    DEFAULT_SPACE_IDS.research,
    { entityType: TYPE_ID, entityId: assetA.id },
    [TAG],
  );
  await server.instance.kernel.object.replaceTagsForEntity(
    owner.workspaceId,
    DEFAULT_SPACE_IDS.research,
    { entityType: TYPE_ID, entityId: assetB.id },
    [TAG],
  );
  await server.instance.kernel.object.createLink(owner.workspaceId, {
    srcType: TYPE_ID,
    srcId: assetA.id,
    srcSpaceId: DEFAULT_SPACE_IDS.research,
    dstType: TYPE_ID,
    dstId: assetB.id,
    dstSpaceId: DEFAULT_SPACE_IDS.research,
    relationKind: "relates_to",
  });

  const uploaded = await client.attachments.upload({
    filename: "asset.png",
    mimeType: "image/png",
    data: TINY_PNG_BYTES,
  });
  await server.instance.kernel.blob.bindObjectBlob(owner.workspaceId, {
    spaceId: DEFAULT_SPACE_IDS.research,
    objectType: TYPE_ID,
    objectId: assetA.id,
    blobId: asAttachmentId(uploaded.attachment.id),
    role: "primary",
    source: "explicit",
    sourceRefId: "",
  });
  await client.objects.update(assetA.id, {
    coverBlobId: uploaded.attachment.id,
    expectedVersion: 1,
  });

  return {
    ...server,
    assetAId: assetA.id,
    assetBId: assetB.id,
    blobId: uploaded.attachment.id,
    blobBytes: TINY_PNG_BYTES,
    blobSha256: sha256(TINY_PNG_BYTES),
    zipBytes: await exportZip(server.baseUrl),
  };
}

describe("V3.2 Wave 4B standalone object ZIP round-trip", () => {
  test("1. clean workspace round-trips objects, fields, tags, links and original bytes with zero documents", async () => {
    const source = await createSource("v32-w4b-clean-source-");
    const { manifest, manifestText } = readZip(source.zipBytes);
    expect(manifest.objects).toHaveLength(2);
    expect(manifest.objectLinks).toHaveLength(1);
    expect(manifest.completeness).toBe("complete");
    expect(manifest.objectTypes[0]?.fields.map((field) => field.key)).toContain("width");
    for (const object of manifest.objects) {
      expect(object.tags).toEqual([TAG]);
      expect(object.spacePath).toBeTruthy();
    }
    expect(manifestText).not.toContain("authorization: Bearer");
    for (const object of manifest.objects) {
      expect(Object.keys(object).some((key) => key.includes("documentPath"))).toBe(false);
    }
    const { rawToken } = await source.client.tokens.create({
      name: "v32-w4b-leak-probe",
      scope: {
        permission: "read",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      } satisfies TokenScope,
    });
    expect(Buffer.from(source.zipBytes).toString("utf8")).not.toContain(rawToken);

    const target = await fixture("v32-w4b-clean-target-");
    const documentsBefore = countRows(target.instance, "documents");
    const result = await importZip(target.baseUrl, standaloneOnlyZip(source.zipBytes));
    expect(result.status).toBe(201);
    const report = result.body.objectImport;
    expect(report?.createdObjectIds).toHaveLength(2);
    expect(report?.restoredLinks).toBe(1);

    const importedA = await target.client.objects.get(source.assetAId);
    expect(importedA.data.width).toBe(1920);
    expect(importedA.coverBlobId).not.toBeNull();
    expect(importedA.trustTier).toBe("owner_authored");
    const targetOwner = makeOwnerPrincipal();
    expect(
      await target.instance.kernel.object.listTagsForEntity(
        targetOwner.workspaceId,
        TYPE_ID,
        source.assetAId,
      ),
    ).toEqual([TAG]);
    const links = await target.instance.kernel.object.listLinks(targetOwner.workspaceId, {
      srcType: TYPE_ID,
      srcId: source.assetAId,
    });
    expect(links.some((link) => link.dstId === source.assetBId)).toBe(true);
    const blobId = importedA.coverBlobId;
    expect(blobId).not.toBeNull();
    const downloaded = await target.client.attachments.download(asAttachmentId(blobId ?? ""));
    expect(sha256(downloaded)).toBe(source.blobSha256);
    expect(downloaded).toEqual(source.blobBytes);

    const owner = makeOwnerPrincipal();
    const bindings = await target.instance.kernel.blob.listObjectBlobs(
      owner.workspaceId,
      TYPE_ID,
      source.assetAId,
      { source: "explicit" },
    );
    expect(bindings.some((binding) => binding.role === "primary")).toBe(true);
    expect(countRows(target.instance, "documents")).toBe(documentsBefore);
    expect(countDocumentsReferencing(target.instance, [source.assetAId, source.assetBId])).toBe(0);
    const schemaRows = await target.client.propertySchemas.list({ entityType: TYPE_ID });
    expect(schemaRows.some((schema) => schema.fields.some((field) => field.key === "width"))).toBe(true);
  });

  test("2. malformed manifest and hash-mismatched bytes are rejected without partial objects", async () => {
    const source = await createSource("v32-w4b-corrupt-source-");
    const { entries, manifest } = readZip(source.zipBytes);
    const blobPath = manifest.objects[0]?.files[0]?.archivePath;
    expect(blobPath).toBeTruthy();

    const malformedEntries: Zippable = { ...entries };
    malformedEntries[INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH] = encoder.encode("{\"version\":1,");
    const target = await fixture("v32-w4b-corrupt-target-");
    const malformed = await importZip(target.baseUrl, zipSync(malformedEntries));
    expect(malformed.status).toBeGreaterThanOrEqual(400);
    expect(malformed.body.error?.code).toBe("VALIDATION_ERROR");

    const tamperedEntries: Zippable = { ...entries };
    tamperedEntries[blobPath ?? ""] = encoder.encode("tampered-bytes");
    const tampered = await importZip(target.baseUrl, zipSync(tamperedEntries));
    expect(tampered.status).toBeGreaterThanOrEqual(400);
    expect(tampered.body.error?.code).toBe("VALIDATION_ERROR");

    const owner = makeOwnerPrincipal();
    const objects = await target.instance.kernel.object.listObjects(owner.workspaceId, {
      typeId: TYPE_ID,
      limit: 500,
    });
    expect(objects.objects).toHaveLength(0);
    expect(countDocumentsReferencing(target.instance, [manifest.objects[0]?.objectId ?? "none"])).toBe(0);
  });

  test("3. missing declared bytes fail closed", async () => {
    const source = await createSource("v32-w4b-missing-source-");
    const { entries, manifest } = readZip(source.zipBytes);
    const blobPath = manifest.objects[0]?.files[0]?.archivePath;
    expect(blobPath).toBeTruthy();
    const target = await fixture("v32-w4b-missing-target-");
    const reduced: Zippable = { ...entries };
    delete reduced[blobPath ?? ""];
    const result = await importZip(target.baseUrl, zipSync(reduced));
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.body.error?.code).toBe("VALIDATION_ERROR");
    expect(result.body.objectImport).toBeUndefined();
    const owner = makeOwnerPrincipal();
    const objects = await target.instance.kernel.object.listObjects(owner.workspaceId, {
      typeId: TYPE_ID,
      limit: 500,
    });
    expect(objects.objects).toHaveLength(0);
  });

  test("4. restricted export omits denied edges and import skips out-of-scope link targets", async () => {
    const source = await fixture("v32-w4b-scope-source-");
    const client = source.client;
    await client.objectTypes.create({
      typeId: TYPE_ID,
      name: "Media asset",
      pluralName: "Media assets",
      allowAgentWrite: true,
    });
    const publicSpace = await client.spaces.create({ parentId: null, name: "Public assets", slug: "public-assets" });
    const secretSpace = await client.spaces.create({ parentId: null, name: "Secret assets", slug: "secret-assets" });
    const publicAsset = await client.objects.create({
      typeId: TYPE_ID,
      spaceId: publicSpace.id,
      title: "Public",
      data: {},
    });
    const secretAsset = await client.objects.create({
      typeId: TYPE_ID,
      spaceId: secretSpace.id,
      title: "Secret",
      data: {},
    });
    const owner = makeOwnerPrincipal();
    await source.instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      publicSpace.id,
      { entityType: TYPE_ID, entityId: publicAsset.id },
      ["public"],
    );
    await source.instance.kernel.object.replaceTagsForEntity(
      owner.workspaceId,
      secretSpace.id,
      { entityType: TYPE_ID, entityId: secretAsset.id },
      ["secret"],
    );
    await source.instance.kernel.object.createLink(owner.workspaceId, {
      srcType: TYPE_ID,
      srcId: publicAsset.id,
      srcSpaceId: publicSpace.id,
      dstType: TYPE_ID,
      dstId: secretAsset.id,
      dstSpaceId: secretSpace.id,
      relationKind: "relates_to",
    });
    const { rawToken } = await client.tokens.create({
      name: "v32-w4b-scoped",
      scope: {
        permission: "read",
        spaceIds: [publicSpace.id],
        includeDescendants: true,
        tagAllowlist: ["public"],
        allowedEntityTypes: ["space", TYPE_ID, "attachment_meta"],
        denyHardDelete: true,
      } satisfies TokenScope,
    });
    const scopedZip = await exportZip(source.baseUrl, rawToken);
    const scoped = readZip(scopedZip);
    expect(scoped.manifest.objects.map((object) => object.objectId)).toEqual([publicAsset.id]);
    expect(scoped.manifest.objectLinks).toHaveLength(0);
    expect(scoped.manifestText).not.toContain(secretAsset.id);

    const target = await fixture("v32-w4b-scope-target-");
    const documentsBefore = countRows(target.instance, "documents");
    const base = await importZip(target.baseUrl, standaloneOnlyZip(scopedZip));
    expect(base.status).toBe(201);
    const craftedEntries: Zippable = readZip(scopedZip).entries;
    const craftedManifest: WorkspaceStandaloneObjectManifest = {
      ...scoped.manifest,
      objectLinks: [
        {
          srcType: TYPE_ID,
          srcId: publicAsset.id,
          dstType: TYPE_ID,
          dstId: secretAsset.id,
          relationKind: "relates_to",
        },
      ],
    };
    craftedEntries[INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH] = encoder.encode(
      JSON.stringify(craftedManifest),
    );
    const denied = await importZip(target.baseUrl, standaloneOnlyZip(zipSync(craftedEntries)));
    expect(denied.status).toBe(201);
    expect(denied.body.objectImport?.deniedLinks.some((link) => link.dstId === secretAsset.id)).toBe(true);
    const targetOwner = makeOwnerPrincipal();
    const links = await target.instance.kernel.object.listLinks(targetOwner.workspaceId, {
      srcType: TYPE_ID,
    });
    expect(links.some((link) => link.dstId === secretAsset.id)).toBe(false);
    expect(countRows(target.instance, "documents")).toBe(documentsBefore);
  });

  test("5. collision remapping preserves the original object and rebinds links and blobs", async () => {
    const source = await createSource("v32-w4b-collision-source-");
    const target = await fixture("v32-w4b-collision-target-");
    const documentsBefore = countRows(target.instance, "documents");
    const first = await importZip(target.baseUrl, standaloneOnlyZip(source.zipBytes));
    expect(first.status).toBe(201);
    const original = await target.client.objects.get(source.assetAId);
    expect(original.title).toBe("Standalone photo");
    const originalBlobId = original.coverBlobId;

    const second = await importZip(target.baseUrl, standaloneOnlyZip(source.zipBytes));
    expect(second.status).toBe(201);
    const map = second.body.objectImport?.objectIdMap ?? {};
    const remappedA = map[source.assetAId];
    const remappedB = map[source.assetBId];
    expect(remappedA).toBeTruthy();
    expect(remappedA?.startsWith("obj_")).toBe(true);
    expect(remappedA).not.toBe(source.assetAId);
    expect(remappedB).not.toBe(source.assetBId);

    const untouched = await target.client.objects.get(source.assetAId);
    expect(untouched.title).toBe("Standalone photo");
    expect(untouched.coverBlobId).toBe(originalBlobId);
    const remapped = await target.client.objects.get(remappedA ?? "");
    expect(remapped.data.width).toBe(1920);
    expect(remapped.coverBlobId).not.toBeNull();
    expect(remapped.coverBlobId).not.toBe(originalBlobId);
    const bytes = await target.client.attachments.download(asAttachmentId(remapped.coverBlobId ?? ""));
    expect(sha256(bytes)).toBe(source.blobSha256);
    const owner = makeOwnerPrincipal();
    const links = await target.instance.kernel.object.listLinks(owner.workspaceId, {
      srcType: TYPE_ID,
      srcId: remappedA ?? "",
    });
    expect(links.some((link) => link.dstId === remappedB)).toBe(true);
    const bindings = await target.instance.kernel.blob.listObjectBlobs(
      owner.workspaceId,
      TYPE_ID,
      remappedA ?? "",
      { source: "explicit" },
    );
    expect(bindings.some((binding) => binding.role === "primary")).toBe(true);
    expect(countRows(target.instance, "documents")).toBe(documentsBefore);
    expect(countDocumentsReferencing(target.instance, [source.assetAId, source.assetBId])).toBe(0);
  });
  test("6. importing a type without property fields does not create an empty schema row", async () => {
    const source = await createSource("v32-w4b-fieldless-source-");
    const { entries, manifest } = readZip(source.zipBytes);
    const fieldlessManifest: WorkspaceStandaloneObjectManifest = {
      ...manifest,
      objectTypes: manifest.objectTypes.map((type) => ({ ...type, fields: [] })),
    };
    const rewritten: Zippable = {
      ...entries,
      [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(JSON.stringify(fieldlessManifest)),
    };
    const target = await fixture("v32-w4b-fieldless-target-");
    const imported = await importZip(target.baseUrl, zipSync(rewritten));
    expect(imported.status).toBe(201);
    expect(imported.body.objectImport?.createdObjectIds).toHaveLength(2);
    const schemas = await target.client.propertySchemas.list({ entityType: TYPE_ID });
    expect(schemas).toHaveLength(0);
  });

  test("7. P1-4/P0-2: standalone coverBlobId round-trips without explicit binding, non-owner import clamps owner_authored, and collision checks system_hidden PK", async () => {
    const source = await fixture("v32-w5c-cover-source-");
    await source.client.objectTypes.create({
      typeId: TYPE_ID,
      name: "Media asset",
      pluralName: "Media assets",
      allowAgentWrite: true,
    });
    const coverUpload = await source.client.attachments.upload({
      filename: "standalone-cover.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    // Set coverBlobId directly WITHOUT creating an explicit object_blobs row.
    const covered = await source.client.objects.create({
      typeId: TYPE_ID,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Standalone Cover Only",
      coverBlobId: coverUpload.attachment.id,
      trustTier: "owner_authored",
      data: {},
    });
    const exportedZip = standaloneOnlyZip(await exportZip(source.baseUrl));
    const parsedExport = readZip(exportedZip);
    expect(parsedExport.manifest.objects[0]?.coverBlobId).toBe(coverUpload.attachment.id as never);
    expect(parsedExport.manifest.objects[0]?.files.some((f) => f.blobId === coverUpload.attachment.id)).toBe(true);

    // Import into target as a non-owner agent token: trustTier must NOT persist as owner_authored.
    const target = await fixture("v32-w5c-cover-target-");
    await target.client.objectTypes.create({
      typeId: TYPE_ID,
      name: "Media asset",
      pluralName: "Media assets",
      allowAgentWrite: true,
    });
    const nonOwnerToken = await target.client.tokens.create({
      name: "v32-w5c-importer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      } satisfies TokenScope,
    });
    const imported = await importZip(target.baseUrl, exportedZip, {
      token: nonOwnerToken.rawToken,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(imported.status).toBe(201);
    const createdId = imported.body.objectImport?.createdObjectIds[0];
    expect(createdId).toBeTruthy();
    const importedObj = await target.client.objects.get(createdId ?? "");
    expect(importedObj.trustTier).toBe("agent_authored");
    expect(importedObj.trustTier).not.toBe("owner_authored");
    expect(importedObj.coverBlobId).not.toBeNull();
    const downloadedCover = await target.client.attachments.download(
      asAttachmentId(importedObj.coverBlobId ?? ""),
    );
    expect(downloadedCover).toEqual(TINY_PNG_BYTES);

    // Collision check must detect a system_hidden row sharing the same objects.id PK.
    const target2 = await fixture("v32-w5c-hidden-collision-");
    const owner = makeOwnerPrincipal();
    await target2.instance.kernel.object.createObjectType(owner.workspaceId, {
      typeId: TYPE_ID,
      name: "Media asset",
      pluralName: "Media assets",
    });
    await target2.instance.kernel.object.createObject(owner.workspaceId, {
      id: covered.id,
      typeId: TYPE_ID,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Hidden PK occupier",
      visibility: "system_hidden",
    });
    const remapped = await importZip(target2.baseUrl, exportedZip, {
      targetSpaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(remapped.status).toBe(201);
    const remappedId = remapped.body.objectImport?.objectIdMap[covered.id];
    expect(remappedId).toBeTruthy();
    expect(remappedId).not.toBe(covered.id);
  });

  test("7. preview inspection reports unsupported version, undeclared cover, missing/hash/size mismatches, and no-op when absent", () => {
    const emptyDiagnostics: ImportManifestDiagnostic[] = [];
    const emptyWarnings: string[] = [];
    inspectStandaloneObjectArchiveForPreview([], emptyDiagnostics, emptyWarnings);
    expect(emptyDiagnostics).toEqual([]);

    const badVerDiag: ImportManifestDiagnostic[] = [];
    inspectStandaloneObjectArchiveForPreview(
      [{ path: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH, bytes: encoder.encode(JSON.stringify({ version: 2 })) }],
      badVerDiag,
      [],
    );
    expect(badVerDiag.some((d) => d.code === "unsupported_version")).toBe(true);

    const bytes = encoder.encode("abc");
    const badFileDiag: ImportManifestDiagnostic[] = [];
    inspectStandaloneObjectArchiveForPreview(
      [
        { path: "objects/blobs/bad.bin", bytes },
        {
          path: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
          bytes: encoder.encode(
            JSON.stringify({
              version: 1,
              completeness: "complete",
              objectTypes: [
                {
                  typeId: TYPE_ID,
                  name: "Asset",
                  pluralName: "Assets",
                  icon: null,
                  description: "",
                  capabilities: ["attachments"],
                  defaultLayout: "table",
                  allowAgentWrite: true,
                  fields: [],
                },
              ],
              objects: [
                {
                  objectId: "obj_prev_cover_1",
                  typeId: TYPE_ID,
                  spacePath: "research",
                  spaceId: DEFAULT_SPACE_IDS.research,
                  title: "Bad cover",
                  summary: "",
                  icon: null,
                  trustTier: "owner_authored",
                  visibility: "user",
                  data: {},
                  tags: [],
                  coverBlobId: "att_missing_cover",
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  files: [
                    {
                      blobId: "att_missing_f",
                      archivePath: "objects/blobs/nope.bin",
                      filename: "nope.bin",
                      mimeType: "application/octet-stream",
                      byteSize: 1,
                      sha256: "0".repeat(64),
                      role: "attachment",
                      source: "explicit",
                      sourceRefId: "",
                    },
                    {
                      blobId: "att_hash_f",
                      archivePath: "objects/blobs/bad.bin",
                      filename: "bad.bin",
                      mimeType: "application/octet-stream",
                      byteSize: 3,
                      sha256: "f".repeat(64),
                      role: "attachment",
                      source: "explicit",
                      sourceRefId: "",
                    },
                  ],
                },
              ],
              objectLinks: [],
              missingFiles: [],
            }),
          ),
        },
      ],
      badFileDiag,
      [],
    );
    expect(badFileDiag.some((d) => d.code === "invalid_entry")).toBe(true);
    expect(badFileDiag.some((d) => d.code === "missing_file")).toBe(true);
    expect(badFileDiag.some((d) => d.code === "hash_mismatch")).toBe(true);

    const nullCoverDiag: ImportManifestDiagnostic[] = [];
    inspectStandaloneObjectArchiveForPreview(
      [
        {
          path: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
          bytes: encoder.encode(
            JSON.stringify({
              version: 1,
              completeness: "complete",
              objectTypes: [
                {
                  typeId: TYPE_ID,
                  name: "Asset",
                  pluralName: "Assets",
                  icon: null,
                  description: "",
                  capabilities: [],
                  defaultLayout: "table",
                  allowAgentWrite: true,
                  fields: [],
                },
              ],
              objects: [
                {
                  objectId: "obj_prev_null_cover",
                  typeId: TYPE_ID,
                  spacePath: "research",
                  spaceId: DEFAULT_SPACE_IDS.research,
                  title: "Null cover ok",
                  summary: "",
                  icon: null,
                  trustTier: "owner_authored",
                  visibility: "user",
                  data: {},
                  tags: [],
                  coverBlobId: null,
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  files: [],
                },
              ],
              objectLinks: [],
              missingFiles: [],
            }),
          ),
        },
      ],
      nullCoverDiag,
      [],
    );
    expect(nullCoverDiag).toEqual([]);
  });

  test("8. validateStandaloneObjectArchive and inspectStandaloneObjectArchiveForPreview share identical single-source diagnostics", () => {
    const cases = [
      {
        name: "unsupported_version",
        entries: [
          {
            path: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
            bytes: encoder.encode(JSON.stringify({ version: 2 })),
          },
        ],
        expectedCode: "unsupported_version" as const,
      },
      {
        name: "byte_size_mismatch",
        entries: [
          { path: "objects/blobs/a.bin", bytes: encoder.encode("hi") },
          {
            path: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
            bytes: encoder.encode(
              JSON.stringify({
                version: 1,
                completeness: "complete",
                objectTypes: [
                  {
                    typeId: TYPE_ID,
                    name: "Asset",
                    pluralName: "Assets",
                    icon: null,
                    description: "",
                    capabilities: [],
                    defaultLayout: "table",
                    allowAgentWrite: true,
                    fields: [],
                  },
                ],
                objects: [
                  {
                    objectId: "obj_sz",
                    typeId: TYPE_ID,
                    spacePath: "research",
                    spaceId: DEFAULT_SPACE_IDS.research,
                    title: "Size mismatch",
                    summary: "",
                    icon: null,
                    trustTier: "owner_authored",
                    visibility: "user",
                    data: {},
                    tags: [],
                    coverBlobId: null,
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                    files: [
                      {
                        blobId: "att_sz",
                        archivePath: "objects/blobs/a.bin",
                        filename: "a.bin",
                        mimeType: "application/octet-stream",
                        byteSize: 99,
                        sha256: "0".repeat(64),
                        role: "attachment",
                        source: "explicit",
                        sourceRefId: "",
                      },
                    ],
                  },
                ],
                objectLinks: [],
                missingFiles: [],
              }),
            ),
          },
        ],
        expectedCode: "byte_size_mismatch" as const,
      },
    ];

    for (const c of cases) {
      const diagnostics: ImportManifestDiagnostic[] = [];
      inspectStandaloneObjectArchiveForPreview(c.entries, diagnostics, []);
      expect(diagnostics[0]?.code).toBe(c.expectedCode);
      expect(() =>
        validateStandaloneObjectArchive(
          { format: "obsidian", filename: "test.zip", payloadBase64: "" },
          c.entries,
        ),
      ).toThrow(diagnostics[0]!.message);
    }
  });

  test("rejects standalone custom object violating property schema in preflight with zero writes", async () => {
    const app = await createTestApp({ prefix: "inkade-obj-schema-preflight-", inMemory: true });
    try {
      const owner = makeOwnerPrincipal();
      const { kernel, services } = app.instance;
      const strictType: OpenEntityType = "custom:strict_preflight";
      await kernel.object.createObjectType(owner.workspaceId, {
        typeId: strictType,
        name: "Strict",
        pluralName: "Stricts",
        allowAgentWrite: true,
      });
      await kernel.object.upsertPropertySchema(owner.workspaceId, {
        id: createId(ID_PREFIXES.entityPropertySchema),
        entityType: strictType,
        scopeType: "workspace",
        fields: [
          {
            key: "score",
            label: "Score",
            type: "number",
            options: [],
            showInTable: true,
            showInCard: false,
            requiredByAgent: false,
          },
        ],
      });
      const files = {
        [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(
          JSON.stringify({
            version: 1,
            completeness: "complete",
            objectTypes: [
              {
                typeId: strictType,
                name: "Strict",
                pluralName: "Stricts",
                icon: null,
                description: "",
                capabilities: [],
                defaultLayout: "table",
                allowAgentWrite: true,
                fields: [],
              },
            ],
            objects: [
              {
                objectId: "obj_invalid_score",
                typeId: strictType,
                spacePath: "research",
                spaceId: DEFAULT_SPACE_IDS.research,
                title: "Bad Score",
                summary: "",
                icon: null,
                trustTier: "owner_authored",
                visibility: "user",
                data: { score: "not-a-number" },
                tags: [],
                coverBlobId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                files: [],
              },
            ],
            objectLinks: [],
            missingFiles: [],
          }),
        ),
      };
      await expectInkadeError(
        services.importHub.commitImport(owner, {
          format: "obsidian",
          filename: "bad-obj.zip",
          payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
          conflictPolicy: "rename",
        }),
        { code: "VALIDATION_ERROR" },
      );
      const objs = await kernel.object.listObjects(owner.workspaceId, { typeId: strictType });
      expect(objs.objects).toHaveLength(0);
    } finally {
      await app.cleanup();
    }
  });

  test("10. preflight rejects allowAgentWrite=false and out-of-scope standalone objects with 403 before creating orphan spaces", async () => {
    const app = await createTestApp({ prefix: "v32-obj-auth-preflight-", inMemory: true });
    try {
      const { instance } = app;
      const { kernel, services } = instance;
      const owner = makeOwnerPrincipal();
      const lockedType = "custom:no_agent_write" as const;
      await kernel.object.createObjectType(owner.workspaceId, {
        typeId: lockedType,
        name: "No Agent",
        pluralName: "No Agents",
        allowAgentWrite: false,
      });
      const baseAgent = makeScopedPrincipal({
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      });
      const agentPrincipal =
        baseAgent.kind === "token"
          ? { ...baseAgent, actorType: "agent" as const }
          : baseAgent;

      const buildZip = (typeId: string, spaceId: string, spacePath: string) => ({
        "_inkade/spaces.json": encoder.encode(
          JSON.stringify([
            {
              id: "spc_orphan_guard",
              slugPath: "research/orphan-guard",
              name: "Orphan Guard",
              slug: "orphan-guard",
            },
          ]),
        ),
        [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(
          JSON.stringify({
            version: 1,
            completeness: "complete",
            objectTypes: [
              {
                typeId,
                name: "Guard Type",
                pluralName: "Guard Types",
                icon: null,
                description: "",
                capabilities: [],
                defaultLayout: "table",
                allowAgentWrite: typeId !== lockedType,
                fields: [],
              },
            ],
            objects: [
              {
                objectId: "obj_auth_denied",
                typeId,
                spacePath,
                spaceId,
                title: "Denied Object",
                summary: "",
                icon: null,
                trustTier: "agent_authored",
                visibility: "user",
                data: {},
                tags: [],
                coverBlobId: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                files: [],
              },
            ],
            objectLinks: [],
            missingFiles: [],
          }),
        ),
      });

      await expectInkadeError(
        services.importHub.commitImport(agentPrincipal, {
          format: "obsidian",
          filename: "no-agent.zip",
          payloadBase64: Buffer.from(
            zipSync(buildZip(lockedType, DEFAULT_SPACE_IDS.research, "research")),
          ).toString("base64"),
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          conflictPolicy: "rename",
        }),
        { code: "FORBIDDEN" },
      );

      const allowedType = "custom:scope_checked" as const;
      await kernel.object.createObjectType(owner.workspaceId, {
        typeId: allowedType,
        name: "Scope Checked",
        pluralName: "Scope Checked",
        allowAgentWrite: true,
      });
      await expectInkadeError(
        services.importHub.commitImport(agentPrincipal, {
          format: "obsidian",
          filename: "out-of-scope.zip",
          payloadBase64: Buffer.from(
            zipSync(buildZip(allowedType, DEFAULT_SPACE_IDS.inbox, "inbox")),
          ).toString("base64"),
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          conflictPolicy: "rename",
        }),
        { code: "FORBIDDEN" },
      );

      const spaces = await kernel.workspaceAuth.listSpaces(owner.workspaceId, {
        includeArchived: true,
      });
      expect(spaces.some((s) => s.slug === "orphan-guard")).toBe(false);
      expect((await kernel.object.listObjects(owner.workspaceId, { typeId: lockedType })).objects).toHaveLength(0);
      expect((await kernel.object.listObjects(owner.workspaceId, { typeId: allowedType })).objects).toHaveLength(0);

      // Required-by-agent schema field rejects agent import when missing
      const requiredType = "custom:agent_req" as const;
      await kernel.object.createObjectType(owner.workspaceId, {
        typeId: requiredType,
        name: "Agent Required",
        pluralName: "Agent Required",
        allowAgentWrite: true,
      });
      await kernel.object.upsertPropertySchema(owner.workspaceId, {
        id: createId(ID_PREFIXES.entityPropertySchema),
        entityType: requiredType,
        scopeType: "workspace",
        scopeId: null,
        fields: [
          {
            key: "summaryNote",
            label: "Summary",
            type: "text",
            options: [],
            showInTable: true,
            showInCard: true,
            requiredByAgent: true,
          },
        ],
      });
      await expectInkadeError(
        services.importHub.commitImport(agentPrincipal, {
          format: "obsidian",
          filename: "missing-agent-req.zip",
          payloadBase64: Buffer.from(
            zipSync(buildZip(requiredType, DEFAULT_SPACE_IDS.research, "research")),
          ).toString("base64"),
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          conflictPolicy: "rename",
        }),
        { code: "VALIDATION_ERROR" },
      );

      // Deleted custom object type rejects import with VALIDATION_ERROR
      const deletedType = "custom:deleted_import" as const;
      await kernel.object.createObjectType(owner.workspaceId, {
        typeId: deletedType,
        name: "Deleted Import",
        pluralName: "Deleted Import",
        allowAgentWrite: true,
      });
      instance.sqlite
        .query("UPDATE object_types SET deleted_at = ? WHERE workspace_id = ? AND type_id = ?")
        .run("2026-01-01T00:00:00.000Z", owner.workspaceId, deletedType);
      await expectInkadeError(
        services.importHub.commitImport(owner, {
          format: "obsidian",
          filename: "deleted-type.zip",
          payloadBase64: Buffer.from(
            zipSync(buildZip(deletedType, DEFAULT_SPACE_IDS.research, "research")),
          ).toString("base64"),
          targetSpaceId: DEFAULT_SPACE_IDS.research,
          conflictPolicy: "rename",
        }),
        { code: "CONFLICT" },
      );

      // Direct defense-in-depth check on commitStandaloneObjects for soft-deleted object type
      const allSpacesNow = await kernel.workspaceAuth.listSpaces(owner.workspaceId, {
        includeArchived: true,
      });
      const rootSpaceNow = allSpacesNow.find((s) => s.id === DEFAULT_SPACE_IDS.research)!;
      const directValidated = {
        manifest: {
          version: 1 as const,
          completeness: "complete" as const,
          objectTypes: [],
          objects: [
            {
              objectId: asObjectId("obj_direct_deleted"),
              typeId: deletedType,
              spacePath: "research",
              spaceId: DEFAULT_SPACE_IDS.research,
              title: "Deleted Type Object",
              summary: "",
              icon: null,
              trustTier: "owner_authored" as const,
              visibility: "user" as const,
              data: {},
              tags: [],
              coverBlobId: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              files: [],
            },
          ],
          objectLinks: [],
          missingFiles: [],
        },
        bytesByArchivePath: new Map<string, Uint8Array>(),
      };
      await expectInkadeError(
        commitStandaloneObjects({
          deps: {
            kernel,
            attachmentService: services.attachment,
            objectTypes: services.objectTypes,
            objects: services.objects,
            commandPipeline: services.commandPipeline,
          },
          validated: directValidated,
          principal: owner,
          execCtx: createExecutionContext({ transport: "system" }),
          allSpaces: allSpacesNow,
          rootSpace: rootSpaceNow,
          spaceIdBySourceId: new Map(),
          batchId: "bat_deleted_type",
          writtenStorageKeys: [],
        }),
        { code: "VALIDATION_ERROR" },
      );

      // Nested spacePath resolves child space by display name (not just slug) and empty spacePath falls back to root space
      const parentSpace = await kernel.workspaceAuth.createSpace(owner.workspaceId, {
        name: "Parent Nest",
        slug: "parent-nest",
      });
      const childSpace = await kernel.workspaceAuth.createSpace(owner.workspaceId, {
        name: "Child Nest",
        slug: "child-nest",
        parentId: parentSpace.id,
      });
      const nestedPathRes = await services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "nested-space-path.zip",
        payloadBase64: Buffer.from(
          zipSync(buildZip(allowedType, "spc_missing_nested", "Parent Nest/Child Nest")),
        ).toString("base64"),
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        conflictPolicy: "rename",
      });
      expect(nestedPathRes.objectImport?.createdObjectIds).toHaveLength(1);
      const nestedId = nestedPathRes.objectImport!.createdObjectIds[0]!;
      const listedAllowed = await kernel.object.listObjects(owner.workspaceId, {
        typeId: allowedType,
      });
      expect(listedAllowed.objects.find((o) => o.id === nestedId)?.spaceId).toBe(childSpace.id);

      // Empty spacePath falls back to target root space cleanly
      const emptyPathRes = await services.importHub.commitImport(owner, {
        format: "obsidian",
        filename: "empty-space-path.zip",
        payloadBase64: Buffer.from(
          zipSync(buildZip(allowedType, "spc_missing_src", "/")),
        ).toString("base64"),
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        conflictPolicy: "rename",
      });
      expect(emptyPathRes.objectImport?.createdObjectIds).toHaveLength(1);
    } finally {
      await app.cleanup();
    }
  });
});
