import { describe, expect, spyOn, test } from "bun:test";
import { zipSync } from "fflate";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  type DocumentSummary,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../../test/harness.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

async function createSpace(baseUrl: string, name: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/spaces`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    body: JSON.stringify({ parentId: null, name }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { space: { id: string } }).space.id;
}

/** Creates a token that may write the Space but only documents carrying the `allowed` tag. */
async function createTagScopedToken(
  baseUrl: string,
  spaceId: string,
  permission: "write" | "append" = "write",
): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    body: JSON.stringify({
      name: "import-overwrite-preflight",
      scope: {
        permission,
        spaceIds: [spaceId],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        allowedEntityTypes: ["document", "space"],
        denyHardDelete: true,
      },
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { rawToken?: string };
  expect(body.rawToken).toBeTruthy();
  return body.rawToken!;
}

function markdownFile(frontmatter: string, body: string): Uint8Array {
  return encoder.encode(`---\n${frontmatter}\n---\n\n${body}\n`);
}

interface ImportEnvelope {
  readonly error?: { readonly code?: string; readonly message?: string };
  readonly createdDocumentIds?: readonly string[];
  readonly restoredLinks?: number;
  readonly manifestDiagnostics?: readonly {
    readonly manifestPath: string;
    readonly code: string;
    readonly severity: string;
  }[];
}

async function postImportPacket(input: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly targetSpaceId: SpaceId;
  readonly files: Record<string, Uint8Array>;
  readonly conflictPolicy?: "rename" | "skip" | "overwrite";
}): Promise<{ readonly status: number; readonly body: ImportEnvelope }> {
  const res = await fetch(`${input.baseUrl}/api/v1/import/commit`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
      ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
    },
    body: JSON.stringify({
      format: "obsidian",
      filename: "packet.zip",
      payloadBase64: Buffer.from(zipSync(input.files)).toString("base64"),
      targetSpaceId: input.targetSpaceId,
      ...(input.conflictPolicy ? { conflictPolicy: input.conflictPolicy } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as ImportEnvelope };
}

async function createScopedToken(baseUrl: string, scope: TokenScope): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    body: JSON.stringify({ name: "import-standalone-governance", scope }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { rawToken?: string };
  expect(body.rawToken).toBeTruthy();
  return body.rawToken!;
}

async function listLiveDocuments(baseUrl: string): Promise<readonly DocumentSummary[]> {
  const res = await fetch(`${baseUrl}/api/v1/documents?limit=500`, {
    headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { documents?: DocumentSummary[] };
  return body.documents ?? [];
}

/** `zz-` sorts after every `a-` file, so the invalid document always lands in chunk 2. */
function chunkOneFiles(prefix: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (let index = 0; index < 50; index += 1) {
    files[`${prefix}-${String(index).padStart(3, "0")}.md`] = markdownFile(
      `title: Benign ${index}\nkind: article\ntags: [allowed]`,
      `body ${index}`,
    );
  }
  return files;
}

describe("Import preflight schema rejection", () => {
  test("a chunk-2 property schema violation is rejected in preflight before chunk 1 or blobs are written", async () => {
    const server = await startTestServer({ prefix: "inkade-import-partial-blob-" });
    const owner = makeOwnerPrincipal();
    const vaultId = asSpaceId(await createSpace(server.baseUrl, "Vault"));
    // A schema violation in chunk 2 must fail preflight before chunk 1 commits anything.
    await server.instance.kernel.object.upsertPropertySchema(owner.workspaceId, {
      id: createId(ID_PREFIXES.entityPropertySchema),
      spaceId: vaultId,
      entityType: "document",
      scopeType: "space",
      scopeId: vaultId,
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

    const files = chunkOneFiles("a");
    files["a-000.md"] = markdownFile(
      "title: Attachment Doc\nkind: article\ntags: [allowed]",
      "![diagram](diagram.png)",
    );
    files["zz-broken.md"] = markdownFile(
      "title: Broken Props\nkind: article\npriority: not-a-number",
      "broken body",
    );
    files["diagram.png"] = TINY_PNG_BYTES;

    const docsBefore = await listLiveDocuments(server.baseUrl);
    const attachmentsBefore = await server.instance.kernel.blob.listAttachments(owner.workspaceId);

    const pokes: string[] = [];
    const unsubscribe = server.instance.sseHub.onPublish((event) => {
      if (event.type === "sync.poke") {
        pokes.push((event.payload as { reason?: string }).reason ?? "");
      }
    });
    try {
      await expectInkadeError(
        server.instance.services.importHub.commitImport(owner, {
          format: "obsidian",
          filename: "packet.zip",
          payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
          targetSpaceId: vaultId,
          conflictPolicy: "rename",
        }),
        { code: "VALIDATION_ERROR" },
      );
    } finally {
      unsubscribe();
    }

    // Zero chunk-1 documents, zero broken doc, zero uploaded blobs, zero commit pokes.
    const docsAfter = await listLiveDocuments(server.baseUrl);
    expect(docsAfter).toHaveLength(docsBefore.length);
    expect(docsAfter.some((doc) => doc.title === "Attachment Doc")).toBe(false);
    expect(docsAfter.some((doc) => doc.title.startsWith("Benign "))).toBe(false);
    expect(docsAfter.some((doc) => doc.title === "Broken Props")).toBe(false);
    expect(pokes).not.toContain("import.committed");

    const attachmentsAfter = await server.instance.kernel.blob.listAttachments(owner.workspaceId);
    expect(attachmentsAfter).toHaveLength(attachmentsBefore.length);
  });
});

describe("Import overwrite preflight", () => {
  test("a denied overwrite in chunk 2 is rejected before chunk 1 writes anything", async () => {
    const server = await startTestServer({ prefix: "inkade-import-overwrite-preflight-" });
    const owner = makeOwnerPrincipal();
    const vaultId = asSpaceId(await createSpace(server.baseUrl, "Vault"));
    const protectedDoc = await server.instance.services.document.createDocument(owner, {
      spaceId: vaultId,
      kind: "article",
      title: "Protected Note",
      contentMarkdown: "protected body\n",
      tags: ["allowed"],
    });
    const token = await createTagScopedToken(server.baseUrl, vaultId, "append");

    const files = chunkOneFiles("a");
    files["zz-protected-note.md"] = markdownFile(
      "title: Protected Note\nkind: article\ntags: [allowed]",
      "overwrite body",
    );

    const before = (await listLiveDocuments(server.baseUrl)).map((doc) => doc.id).sort();
    const denied = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: vaultId,
      conflictPolicy: "overwrite",
      files,
    });

    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe("FORBIDDEN");
    expect(denied.body.error?.message).toContain("permission");

    // Zero writes: chunk 1 never ran, and the existing target is byte-for-byte untouched.
    const after = (await listLiveDocuments(server.baseUrl)).map((doc) => doc.id).sort();
    expect(after).toEqual(before);
    const reloaded = await server.instance.kernel.proseTree.getDocumentById(
      owner.workspaceId,
      protectedDoc.id,
    );
    expect(reloaded?.contentMarkdown).toBe("protected body\n");
    expect(reloaded?.version).toBe(protectedDoc.version);
  });
});

function propertyField(key: string) {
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

describe("Scoped import commit security", () => {
  test("scoped preview and commit agree and never dedupe-match hidden documents", async () => {
    const server = await startTestServer({ prefix: "inkade-import-concealed-dedupe-" });
    const owner = makeOwnerPrincipal();
    const hiddenSpaceId = asSpaceId(await createSpace(server.baseUrl, "Hidden Vault"));
    const hiddenDoc = await server.instance.services.document.createDocument(owner, {
      spaceId: hiddenSpaceId,
      kind: "article",
      title: "Hidden Dedupe Target",
      sourceUrl: "https://example.com/hidden-dedupe",
      contentMarkdown: "hidden body\n",
    });
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      includeDescendants: true,
      denyHardDelete: true,
      allowedEntityTypes: ["document", "space"],
    });
    const files = {
      "probe.md": markdownFile(
        "title: Hidden Dedupe Target\nkind: article\nsourceUrl: https://example.com/hidden-dedupe",
        "new body",
      ),
    };
    const input = {
      format: "obsidian" as const,
      filename: "probe.zip",
      payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      conflictPolicy: "skip" as const,
    };

    const preview = await server.instance.services.importHub.previewImport(scoped, input);
    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]?.action).toBe("create");
    expect(preview.items[0]?.dedupeMatchedDocId ?? null).toBeNull();

    const committed = await server.instance.services.importHub.commitImport(scoped, input);
    expect(committed.createdDocumentIds).toHaveLength(1);
    expect(committed.skippedCount).toBe(0);
    expect(committed.createdDocumentIds[0]).not.toBe(hiddenDoc.id);
  });

  test("scoped tokens cannot inject workspace or out-of-scope space schema plans", async () => {
    const server = await startTestServer({ prefix: "inkade-import-schema-scope-" });
    const owner = makeOwnerPrincipal();
    const hiddenSpaceId = asSpaceId(await createSpace(server.baseUrl, "Hidden Vault"));
    const kernel = server.instance.kernel;
    await kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: "document",
      scopeType: "workspace",
      fields: [propertyField("safe_workspace")],
    });
    await kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: "document",
      scopeType: "space",
      scopeId: hiddenSpaceId,
      spaceId: hiddenSpaceId,
      fields: [propertyField("safe_hidden")],
    });
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      includeDescendants: true,
      denyHardDelete: true,
      allowedEntityTypes: ["document", "space"],
    });
    const importSchema = (schemas: unknown[]) => {
      const files = {
        "_inkade/document-schemas.json": encoder.encode(
          JSON.stringify({ version: 1, schemas }),
        ),
      };
      return server.instance.services.importHub.commitImport(scoped, {
        format: "obsidian",
        filename: "schema.zip",
        payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
        targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        conflictPolicy: "rename",
      });
    };

    await expectInkadeError(
      importSchema([
        { scopeType: "workspace", fields: [propertyField("injected_workspace")] },
      ]),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      importSchema([
        {
          scopeType: "space",
          spaceSlugPath: "hidden-vault",
          fields: [propertyField("injected_hidden")],
        },
      ]),
      { code: "FORBIDDEN" },
    );

    const schemas = await kernel.object.listPropertySchemas(owner.workspaceId, "document");
    const workspaceFields =
      schemas.find((schema) => schema.scopeType === "workspace")?.fields.map((f) => f.key) ?? [];
    const hiddenFields =
      schemas
        .find((schema) => schema.scopeType === "space" && schema.scopeId === hiddenSpaceId)
        ?.fields.map((f) => f.key) ?? [];
    expect(workspaceFields).toEqual(["safe_workspace"]);
    expect(hiddenFields).toEqual(["safe_hidden"]);
  });
});

describe("Standalone object import governance preflight", () => {
  const TYPE_ID = "custom:import_schema_target";

  function standaloneManifest(fields: readonly ReturnType<typeof propertyField>[]) {
    return {
      version: 1,
      completeness: "complete",
      objectTypes: [
        {
          typeId: TYPE_ID,
          name: "Import schema target",
          pluralName: "Import schema targets",
          icon: null,
          description: "",
          capabilities: [],
          defaultLayout: "table",
          allowAgentWrite: true,
          fields,
        },
      ],
      objects: [],
      objectLinks: [],
      missingFiles: [],
    };
  }

  test("non-admin, non-governance, and space-limited admin tokens cannot overwrite an existing workspace custom object schema", async () => {
    const server = await startTestServer({ prefix: "inkade-import-object-schema-" });
    const owner = makeOwnerPrincipal();
    const kernel = server.instance.kernel;
    await kernel.object.createObjectType(owner.workspaceId, {
      typeId: TYPE_ID,
      name: "Import schema target",
      pluralName: "Import schema targets",
      allowAgentWrite: true,
    });
    await kernel.object.upsertPropertySchema(owner.workspaceId, {
      entityType: TYPE_ID,
      scopeType: "workspace",
      fields: [propertyField("safe_field")],
    });

    const scopedSpace = asSpaceId(DEFAULT_SPACE_IDS.research);
    const tokens: readonly { readonly label: string; readonly scope: TokenScope }[] = [
      {
        label: "scoped write token",
        scope: {
          permission: "write",
          spaceIds: [scopedSpace],
          includeDescendants: true,
          denyHardDelete: true,
        },
      },
      {
        label: "unrestricted non-governance admin token",
        scope: {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
          allowGovernanceMutation: false,
        },
      },
      {
        label: "governance-enabled space-limited admin token",
        scope: {
          permission: "admin",
          spaceIds: [scopedSpace],
          includeDescendants: true,
          denyHardDelete: true,
          allowGovernanceMutation: true,
        },
      },
    ];

    for (const { scope } of tokens) {
      const token = await createScopedToken(server.baseUrl, scope);
      const denied = await postImportPacket({
        baseUrl: server.baseUrl,
        token,
        targetSpaceId: scopedSpace,
        files: {
          "_inkade/objects.json": encoder.encode(
            JSON.stringify(standaloneManifest([propertyField("attacker_field")])),
          ),
        },
      });
      expect(denied.status).toBe(403);
      expect(denied.body.error?.code).toBe("FORBIDDEN");
    }

    const schemas = await kernel.object.listPropertySchemas(owner.workspaceId, TYPE_ID);
    expect(
      schemas.find((schema) => schema.scopeType === "workspace")?.fields.map((field) => field.key),
    ).toEqual(["safe_field"]);
  });

  test("denied standalone object type mutation is rejected before companion documents commit", async () => {
    const server = await startTestServer({ prefix: "inkade-import-object-preflight-" });
    const owner = makeOwnerPrincipal();
    const scopedSpace = asSpaceId(DEFAULT_SPACE_IDS.research);
    const token = await createScopedToken(server.baseUrl, {
      permission: "write",
      spaceIds: [scopedSpace],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const files = {
      "note.md": markdownFile("title: Must Not Commit\nkind: article", "body should not persist"),
      "_inkade/objects.json": encoder.encode(
        JSON.stringify(standaloneManifest([propertyField("attacker_field")])),
      ),
    };

    const denied = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: scopedSpace,
      files,
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe("FORBIDDEN");

    const docs = await listLiveDocuments(server.baseUrl);
    expect(docs.some((doc) => doc.title === "Must Not Commit")).toBe(false);
    expect(
      await server.instance.kernel.object.getObjectType(owner.workspaceId, TYPE_ID),
    ).toBeNull();
    expect(
      await server.instance.kernel.object.listPropertySchemas(owner.workspaceId, TYPE_ID),
    ).toHaveLength(0);
  });
});

describe("Cross-workspace import identity collisions", () => {
  test("remaps a colliding exported space id from another workspace instead of throwing a PK violation", async () => {
    const server = await startTestServer({ prefix: "inkade-import-space-id-collision-" });
    const owner = makeOwnerPrincipal();
    const foreignWorkspace = await server.instance.kernel.workspaceAuth.createWorkspace({
      slug: "foreign-workspace",
      name: "Foreign Workspace",
      ownerUserId: owner.actorId,
    });
    const foreignSpace = await server.instance.kernel.workspaceAuth.createSpace(
      foreignWorkspace.id,
      { name: "Foreign Vault", slug: "foreign-vault" },
    );
    const files = {
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([
          {
            id: foreignSpace.id,
            slugPath: "imported-space",
            name: "Imported Space",
            slug: "imported-space",
          },
        ]),
      ),
      "_inkade/document-schemas.json": encoder.encode(
        JSON.stringify({
          version: 1,
          schemas: [
            {
              scopeType: "space",
              spaceSlugPath: "imported-space",
              fields: [propertyField("remapped_field")],
            },
          ],
        }),
      ),
      "imported-space/Imported Note.md": markdownFile(
        "title: Imported Note\nkind: article",
        "imported body",
      ),
    };

    const result = await server.instance.services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "collision.zip",
      payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
      conflictPolicy: "rename",
    });
    const importedSpace = (await server.instance.kernel.workspaceAuth.listSpaces(
      owner.workspaceId,
      { includeArchived: true },
    )).find((space) => space.slug === "imported-space");
    expect(importedSpace).toBeDefined();
    expect(importedSpace?.id).not.toBe(foreignSpace.id);
    expect(result.createdSpaceIds).toContain(importedSpace!.id);
    expect(
      await server.instance.kernel.workspaceAuth.getSpaceById(
        foreignWorkspace.id,
        foreignSpace.id,
      ),
    ).not.toBeNull();
    const docs = await server.instance.kernel.proseTree.listDocumentSummaries(
      owner.workspaceId,
      { includeTrashed: false, includeSystem: false, limit: null },
    );
    const importedDoc = docs.find((doc) => doc.title === "Imported Note");
    expect(importedDoc?.spaceId).toBe(importedSpace!.id);
    const schemas = await server.instance.kernel.object.listPropertySchemas(
      owner.workspaceId,
      "document",
    );
    expect(
      schemas.some(
        (schema) =>
          schema.scopeType === "space" &&
          schema.scopeId === importedSpace!.id &&
          schema.fields.some((field) => field.key === "remapped_field"),
      ),
    ).toBe(true);
  });

  test("tasks/projects preflight uses the same projected space remapping as commit and fails before any document write", async () => {
    const server = await startTestServer({ prefix: "inkade-import-space-projection-" });
    const existingImported = await createSpace(server.baseUrl, "Imported");
    const token = await createScopedToken(server.baseUrl, {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const before = await listLiveDocuments(server.baseUrl);
    const files = {
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([
          { id: "spc_manifest_old", slugPath: "Imported", name: "Imported", slug: "imported" },
        ]),
      ),
      "note.md": markdownFile("title: Projected Note\nkind: article", "body"),
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_projected",
              spaceId: "spc_manifest_old",
              title: "Projected Project",
              statusId: "active",
            },
          ],
          tasks: [
            {
              id: "tsk_projected",
              spaceId: "spc_manifest_old",
              projectId: "prj_projected",
              title: "Projected Task",
              statusId: "todo",
            },
          ],
        }),
      ),
    };
    const result = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      files,
      conflictPolicy: "rename",
    });
    expect(result.status).toBe(404);
    expect(result.body.error?.code).toBe("NOT_FOUND");
    expect(await listLiveDocuments(server.baseUrl)).toHaveLength(before.length);
    const spaces = await server.instance.kernel.workspaceAuth.listSpaces(DEFAULT_WORKSPACE_ID, {
      includeArchived: true,
    });
    expect(spaces.find((space) => space.id === existingImported)?.name).toBe("Imported");
  });

  test("relations are resolved post-mapping and fail closed per link with a diagnostic instead of aborting the import", async () => {
    const server = await startTestServer({ prefix: "inkade-import-relation-boundary-" });
    const token = await createScopedToken(server.baseUrl, {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["document", "space", "project"],
      denyHardDelete: true,
    });
    const files = {
      "plain.md": markdownFile("title: Relation Boundary Doc\nkind: article", "body"),
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_relation_boundary",
              spaceId: DEFAULT_SPACE_IDS.research,
              title: "Relation Boundary Project",
              statusId: "active",
            },
          ],
          tasks: [],
        }),
      ),
      "_inkade/relations.json": encoder.encode(
        JSON.stringify({
          version: 1,
          documentPathBySourceId: { doc_relation_src: "plain.md" },
          links: [
            {
              id: "lnk_relation_boundary",
              srcType: "document",
              srcId: "doc_relation_src",
              dstType: "project",
              dstId: "prj_relation_boundary",
              relationKind: "relates_to",
            },
          ],
        }),
      ),
    };
    const result = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      files,
      conflictPolicy: "rename",
    });
    expect(result.status).toBe(201);
    expect(result.body.createdDocumentIds?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(result.body.restoredLinks ?? 0).toBe(0);
    expect(
      (result.body.manifestDiagnostics ?? []).some(
        (diag) =>
          diag.manifestPath === "_inkade/relations.json" &&
          diag.code === "denied_link" &&
          diag.severity === "error",
      ),
    ).toBe(true);
  });

  test("F-P1-14/F-P1-15: overwrite on an unwritable project and same-bundle duplicate projects preflight before any document write", async () => {
    const server = await startTestServer({ prefix: "inkade-import-preflight-project-" });
    const owner = makeOwnerPrincipal();
    await server.instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      name: "Locked Overwrite Project",
      slug: "locked-overwrite",
      keyPrefix: "LOCK",
    });
    const token = await createScopedToken(server.baseUrl, {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedEntityTypes: ["document", "space", "project"],
      denyHardDelete: true,
    });
    const lockedFiles = {
      "research/locked-doc.md": markdownFile(
        "title: Locked Overwrite Doc\nkind: article",
        "must not persist",
      ),
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_locked_ow",
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Attempted Overwrite",
              slug: "locked-overwrite",
              keyPrefix: "LOCK",
              status: "active",
            },
          ],
          tasks: [],
        }),
      ),
    };
    const docsBefore = await listLiveDocuments(server.baseUrl);
    const lockedResult = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      files: lockedFiles,
      conflictPolicy: "overwrite",
    });
    expect(lockedResult.status).not.toBe(201);
    expect([403, 404]).toContain(lockedResult.status);
    expect(await listLiveDocuments(server.baseUrl)).toHaveLength(docsBefore.length);

    const duplicateFiles = {
      "research/self-dup.md": markdownFile("title: Self Duplicate Doc\nkind: article", "ok"),
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_self_dup_1",
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Self Duplicate One",
              slug: "self-duplicate",
              keyPrefix: "DUPX",
              status: "active",
            },
            {
              id: "prj_self_dup_2",
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Self Duplicate Two",
              slug: "self-duplicate",
              keyPrefix: "DUPX",
              status: "active",
            },
          ],
          tasks: [],
        }),
      ),
    };
    const dupResult = await postImportPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      files: duplicateFiles,
      conflictPolicy: "rename",
    });
    expect(dupResult.status).toBe(201);
    expect(dupResult.body.createdDocumentIds?.length ?? 0).toBeGreaterThanOrEqual(1);
    const projects = (
      await server.instance.services.project.listProjects(owner)
    ).filter((project) => project.name.startsWith("Self Duplicate"));
    expect(projects).toHaveLength(2);
    expect(new Set(projects.map((project) => project.slug)).size).toBe(2);
    expect(new Set(projects.map((project) => project.keyPrefix)).size).toBe(2);
  });

  test("previewImport never leaks hidden-space project slugs via conflict_resolved while reporting allowed-space conflicts accurately", async () => {
    const server = await startTestServer({ prefix: "inkade-import-preview-project-oracle-" });
    const owner = makeOwnerPrincipal();
    const hiddenSpaceId = asSpaceId(await createSpace(server.baseUrl, "Hidden Project Vault"));
    await server.instance.services.project.createProject(owner, {
      spaceId: hiddenSpaceId,
      name: "Secret Project",
      slug: "hidden-project-slug",
      keyPrefix: "HIDD",
    });
    await server.instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Visible Project",
      slug: "visible-project-slug",
      keyPrefix: "VISB",
    });
    const scoped = makeScopedPrincipal({
      permission: "write",
      spaceIds: [asSpaceId(DEFAULT_SPACE_IDS.research)],
      includeDescendants: true,
      allowedEntityTypes: ["document", "space", "project"],
      denyHardDelete: true,
    });
    const files = {
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_probe_hidden",
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Probe Hidden",
              slug: "hidden-project-slug",
              keyPrefix: "PRBH",
              status: "active",
            },
            {
              id: "prj_probe_visible",
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Probe Visible",
              slug: "visible-project-slug",
              keyPrefix: "PRBV",
              status: "active",
            },
          ],
          tasks: [],
        }),
      ),
    };
    const previewInput = {
      format: "obsidian" as const,
      filename: "project-probe.zip",
      payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
      targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      conflictPolicy: "overwrite" as const,
    };

    const preview = await server.instance.services.importHub.previewImport(scoped, previewInput);
    const conflictDiags = (preview.manifestDiagnostics ?? []).filter(
      (diag) => diag.code === "conflict_resolved",
    );
    expect(conflictDiags.some((diag) => diag.message.includes("hidden-project-slug"))).toBe(false);
    expect(conflictDiags.some((diag) => diag.message.includes("visible-project-slug"))).toBe(true);
    expect(
      conflictDiags.find((diag) => diag.message.includes("visible-project-slug"))?.message,
    ).toContain("overwritten in place");

    const skipPreview = await server.instance.services.importHub.previewImport(scoped, {
      ...previewInput,
      conflictPolicy: "skip",
    });
    const skipConflicts = (skipPreview.manifestDiagnostics ?? []).filter(
      (diag) => diag.code === "conflict_resolved",
    );
    expect(skipConflicts.some((diag) => diag.message.includes("hidden-project-slug"))).toBe(false);
    expect(
      skipConflicts.find((diag) => diag.message.includes("visible-project-slug"))?.message,
    ).toContain("skipped");
  });
});

describe("Import runtime rollback compensation", () => {
  test("Stage 8 crash rolls back created space, schema, doc, standalone object, object type, project, and task", async () => {
    const server = await startTestServer({ prefix: "inkade-import-stage8-rollback-" });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = server.instance;
    const customType = "custom:rollback_item" as const;

    const existingSpacesBefore = (
      await kernel.workspaceAuth.listSpaces(owner.workspaceId, { includeArchived: true })
    ).map((s) => s.id);
    const docsBefore = await listLiveDocuments(server.baseUrl);
    const projectsBefore = await kernel.work.listProjects(owner.workspaceId, {
      includeArchived: true,
    });
    const tasksBefore = (
      await kernel.work.listTasks(owner.workspaceId, {
        includeCompleted: true,
        includeTrashed: true,
        limit: 100,
      })
    ).tasks;

    const files = {
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([
          {
            id: "spc_rb_test",
            slugPath: "rollback-vault",
            name: "Rollback Vault",
            slug: "rollback-vault",
            archivedAt: "2026-01-02T00:00:00.000Z",
          },
        ]),
      ),
      "_inkade/document-schemas.json": encoder.encode(
        JSON.stringify({
          version: 1,
          schemas: [
            {
              scopeType: "space",
              spaceSlugPath: "rollback-vault",
              fields: [propertyField("rb_field")],
            },
          ],
        }),
      ),
      "rollback-vault/rb-doc.md": markdownFile("title: Rollback Doc\nkind: article", "doc body"),
      [INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH]: encoder.encode(
        JSON.stringify({
          version: 1,
          completeness: "complete",
          objectTypes: [
            {
              typeId: customType,
              name: "Rollback Item",
              pluralName: "Rollback Items",
              icon: null,
              description: "",
              capabilities: [],
              defaultLayout: "table",
              allowAgentWrite: true,
              fields: [propertyField("item_code")],
            },
          ],
          objects: [
            {
              objectId: "obj_rb_item_1",
              typeId: customType,
              spacePath: "rollback-vault",
              spaceId: "spc_rb_test",
              title: "Rollback Object",
              summary: "",
              icon: null,
              trustTier: "owner_authored",
              visibility: "user",
              data: { item_code: "RB-1" },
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
      "_inkade/tasks.json": encoder.encode(
        JSON.stringify({
          version: 1,
          projects: [
            {
              id: "prj_rb_1",
              spaceId: "spc_rb_test",
              name: "Rollback Project",
              slug: "rollback-project",
              keyPrefix: "RBP",
              status: "active",
            },
          ],
          tasks: [
            {
              id: "tsk_rb_1",
              spaceId: "spc_rb_test",
              projectId: "prj_rb_1",
              title: "Rollback Task",
              statusId: "todo",
            },
          ],
        }),
      ),
    };

    const spy = spyOn(kernel.workspaceAuth, "archiveSpace").mockRejectedValueOnce(
      new Error("injected stage-8 failure"),
    );
    try {
      let caught: unknown;
      try {
        await services.importHub.commitImport(owner, {
          format: "obsidian",
          filename: "rollback.zip",
          payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
          conflictPolicy: "rename",
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain("injected stage-8 failure");
    } finally {
      spy.mockRestore();
    }

    const spacesAfter = await kernel.workspaceAuth.listSpaces(owner.workspaceId, {
      includeArchived: true,
    });
    expect(spacesAfter.map((s) => s.id).sort()).toEqual(existingSpacesBefore.sort());
    expect(await listLiveDocuments(server.baseUrl)).toHaveLength(docsBefore.length);
    expect(
      (await kernel.work.listProjects(owner.workspaceId, { includeArchived: true })).map((p) => p.id),
    ).toEqual(projectsBefore.map((p) => p.id));
    expect(
      (
        await kernel.work.listTasks(owner.workspaceId, {
          includeCompleted: true,
          includeTrashed: true,
          limit: 100,
        })
      ).tasks.map((t) => t.id),
    ).toEqual(tasksBefore.map((t) => t.id));
    expect(
      (await kernel.object.listObjects(owner.workspaceId, { typeId: customType })).objects,
    ).toHaveLength(0);
    const createdType = await kernel.object.getObjectType(owner.workspaceId, customType);
    expect(createdType === null || createdType.deletedAt !== null).toBe(true);
    const typeSchema = await kernel.object.getPropertySchema(owner.workspaceId, {
      entityType: customType,
      scopeType: "workspace",
      scopeId: null,
    });
    expect(typeSchema?.fields ?? []).toHaveLength(0);
  });

  test("mixed overwrite + create + shared attachment crashing in Stage 8 preserves overwritten doc and keeps attachment download 200", async () => {
    const server = await startTestServer({ prefix: "inkade-import-overwrite-blob-keep-" });
    const owner = makeOwnerPrincipal();
    const { kernel, services } = server.instance;
    const targetSpaceId = asSpaceId(DEFAULT_SPACE_IDS.research);
    const existing = await services.document.createDocument(owner, {
      spaceId: targetSpaceId,
      kind: "article",
      title: "Surviving Overwrite Target",
      contentMarkdown: "original body\n",
    });

    const files = {
      "_inkade/spaces.json": encoder.encode(
        JSON.stringify([
          {
            id: "spc_ow_crash",
            slugPath: "ow-crash-space",
            name: "OW Crash Space",
            slug: "ow-crash-space",
            archivedAt: "2026-01-02T00:00:00.000Z",
          },
        ]),
      ),
      "existing.md": markdownFile(
        "title: Surviving Overwrite Target\nkind: article",
        "updated body with ![shared](shared.png)",
      ),
      "created.md": markdownFile(
        "title: Aborted Created Doc\nkind: article",
        "created body with ![shared](shared.png)",
      ),
      "shared.png": TINY_PNG_BYTES,
    };

    const spy = spyOn(kernel.workspaceAuth, "archiveSpace").mockRejectedValueOnce(
      new Error("injected stage-8 overwrite crash"),
    );
    try {
      let caught: unknown;
      try {
        await services.importHub.commitImport(owner, {
          format: "obsidian",
          filename: "mixed-overwrite.zip",
          payloadBase64: Buffer.from(zipSync(files)).toString("base64"),
          targetSpaceId,
          conflictPolicy: "overwrite",
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toContain("injected stage-8 overwrite crash");
    } finally {
      spy.mockRestore();
    }

    const docsAfter = await listLiveDocuments(server.baseUrl);
    expect(docsAfter.some((d) => d.title === "Aborted Created Doc")).toBe(false);
    const reloaded = await kernel.proseTree.getDocumentById(owner.workspaceId, existing.id);
    expect(reloaded).not.toBeNull();
    const match = reloaded!.contentMarkdown.match(/\/api\/v1\/attachments\/[^)\s]+/);
    expect(match).not.toBeNull();
    const downloadRes = await fetch(`${server.baseUrl}${match![0]}`);
    expect(downloadRes.status).toBe(200);
    expect(new Uint8Array(await downloadRes.arrayBuffer())).toEqual(TINY_PNG_BYTES);
  });
});
