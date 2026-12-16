import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { zipSync } from "fflate";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { asSpaceId, asUserId, extractInlineTags, type InkadeEvent } from "@inkade/core";
import {
  DEFAULT_BULK_CHUNK_SIZE,
  type CommandPipeline,
} from "../../application/command-pipeline.ts";
import { ImportService } from "../import-service.ts";
import { makeOwnerPrincipal, registerAutoCleanup, startTestServer, TINY_PNG_BYTES } from "../../test/harness.ts";
import { planImportedOutline } from "./commit/commands.ts";

registerAutoCleanup();

const encoder = new TextEncoder();

/**
 * An imported outline whose disallowed inline `#tag` only exists in the node rows: Markdown reads
 * the fence as a `code` block (so the document-body guard sees no tag), while the line-based
 * outline reader materializes `#secret payload` as a real node and persists the tag verbatim.
 */
const LEAKY_OUTLINE_BODY = [
  "---",
  "title: Leaky Outline",
  "kind: outline",
  "tags: [allowed]",
  "---",
  "",
  "- Task one",
  "",
  "```",
  "- #secret payload",
  "```",
  "",
].join("\n");

const BENIGN_OUTLINE_BODY = [
  "---",
  "title: Leaky Outline",
  "kind: outline",
  "tags: [allowed]",
  "---",
  "",
  "- Task one",
  "",
].join("\n");

/** Synchronous read at publish time: a poke that lands before pass 2 would not see the link yet. */
function reboundVisibleInDatabase(db: Database, title: string, link: string): boolean {
  const row = db
    .query("SELECT content_markdown AS md FROM documents WHERE title = ?")
    .get(title) as { md?: string } | null;
  return row?.md?.includes(link) === true;
}

interface ImportEnvelope {
  readonly batchId?: string;
  readonly createdDocumentIds?: readonly string[];
  readonly updatedDocumentIds?: readonly string[];
  readonly error?: { readonly code?: string; readonly message?: string };
}

async function importPacket(input: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly targetSpaceId: string;
  readonly files: Record<string, string>;
  readonly conflictPolicy?: "rename" | "skip" | "overwrite";
}): Promise<{ readonly status: number; readonly body: ImportEnvelope }> {
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(input.files).map(([path, contents]) => [path, encoder.encode(contents)]),
    ),
  );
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
      payloadBase64: Buffer.from(zip).toString("base64"),
      targetSpaceId: input.targetSpaceId,
      ...(input.conflictPolicy ? { conflictPolicy: input.conflictPolicy } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as ImportEnvelope };
}

/** Creates a token whose tag allowlist only admits `allowed`, then returns its raw secret. */
async function createTagScopedToken(baseUrl: string, spaceId: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    body: JSON.stringify({
      name: "tag-scoped importer",
      scope: {
        permission: "write",
        spaceIds: [spaceId],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        // The import must be able to write its folder Spaces, so only the tag allowlist can deny it.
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

async function createSpace(baseUrl: string, name: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/spaces`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    body: JSON.stringify({ parentId: null, name }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { space: { id: string } }).space.id;
}

function countRows(dbPath: string, sql: string, ...params: string[]): number {
  const db = new Database(dbPath);
  try {
    const row = db.query(sql).get(...params) as { n?: number } | null;
    return row?.n ?? 0;
  } finally {
    db.close();
  }
}

function countOutlineNodes(dbPath: string): number {
  return countRows(dbPath, "SELECT COUNT(*) AS n FROM outline_nodes");
}

/** Live (non-retired) nodes of one outline document. */
function countLiveOutlineNodes(dbPath: string, documentId: string): number {
  return countRows(
    dbPath,
    "SELECT COUNT(*) AS n FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL",
    documentId,
  );
}

interface AuditRow {
  readonly action: string;
  readonly batch_id: string | null;
  readonly execution_mode: string;
  readonly reversible: number;
  readonly before_revision_id: string | null;
  readonly after_revision_id: string | null;
}

function readImportAuditRows(dbPath: string): readonly AuditRow[] {
  const db = new Database(dbPath);
  try {
    return db
      .query(
        `SELECT action, batch_id, execution_mode, reversible, before_revision_id,
                after_revision_id
           FROM audit_logs
          WHERE action LIKE 'import.%'
          ORDER BY action`,
      )
      .all() as AuditRow[];
  } finally {
    db.close();
  }
}

function readDocumentMarkdown(dbPath: string, documentId: string): string {
  const db = new Database(dbPath);
  try {
    const row = db
      .query("SELECT content_markdown AS md FROM documents WHERE id = ?")
      .get(documentId) as { md?: string } | null;
    return row?.md ?? "";
  } finally {
    db.close();
  }
}

describe("Imported outline inline #tag guard", () => {
  test("the document body alone cannot see the tag the outline reader persists", () => {
    // Markdown reads the fenced block as `code` and reports no inline tag at all...
    expect(extractInlineTags(LEAKY_OUTLINE_BODY)).toEqual([]);
    // ...while the line-based outline reader materializes `#secret payload` as a real node.
    const nodes = planImportedOutline("- #secret payload", "human", asUserId("usr_tag_probe"));
    expect(nodes.map((node) => extractInlineTags(node.contentMarkdown ?? ""))).toEqual([
      ["secret"],
    ]);
  });
});

describe("Import Hub runs on the command pipeline", () => {
  test("an outline whose node rows carry a disallowed inline #tag fails closed on create", async () => {
    const server = await startTestServer({ prefix: "inkade-import-outline-tag-create-" });
    const vaultId = await createSpace(server.baseUrl, "Vault");
    const token = await createTagScopedToken(server.baseUrl, vaultId);
    const outlineNodesBefore = countOutlineNodes(server.dbPath);

    const denied = await importPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: vaultId,
      files: { "Leaky Outline.md": LEAKY_OUTLINE_BODY },
    });

    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe("FORBIDDEN");
    expect(denied.body.error?.message).toContain("tag allowlist");
    // Zero document rows and zero outline node rows: the guard runs before the first write.
    expect(
      countRows(
        server.dbPath,
        "SELECT COUNT(*) AS n FROM documents WHERE title = ?",
        "Leaky Outline",
      ),
    ).toBe(0);
    expect(countOutlineNodes(server.dbPath)).toBe(outlineNodesBefore);
  });

  test("an outline whose node rows carry a disallowed inline #tag fails closed on overwrite", async () => {
    const server = await startTestServer({ prefix: "inkade-import-outline-tag-overwrite-" });
    const vaultId = await createSpace(server.baseUrl, "Vault");
    const token = await createTagScopedToken(server.baseUrl, vaultId);

    const seeded = await importPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: vaultId,
      files: { "Leaky Outline.md": BENIGN_OUTLINE_BODY },
    });
    expect(seeded.status).toBe(201);
    const documentId = seeded.body.createdDocumentIds?.[0];
    if (!documentId) throw new Error("Expected the seeded import to create one document");
    expect(countLiveOutlineNodes(server.dbPath, documentId)).toBe(1);

    // The audit ledger is unchanged by the pipeline cutover: one batch-scoped, reversible
    // `import.document.create` row and no generic pipeline row on top of it.
    const [createAudit, ...extraAudits] = readImportAuditRows(server.dbPath);
    expect(extraAudits).toEqual([]);
    expect(createAudit?.action).toBe("import.document.create");
    expect(createAudit?.batch_id).toBe(seeded.body.batchId ?? null);
    expect(createAudit?.execution_mode).toBe("autonomous");
    expect(createAudit?.reversible).toBe(1);
    expect(createAudit?.before_revision_id).toBeNull();
    expect(createAudit?.after_revision_id).toMatch(/^rev_/);

    // Overwrite of an unchanged body keeps working: same node tree, audited revision pair.
    const overwritten = await importPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: vaultId,
      conflictPolicy: "overwrite",
      files: { "Leaky Outline.md": BENIGN_OUTLINE_BODY },
    });
    expect(overwritten.status).toBe(201);
    expect(overwritten.body.createdDocumentIds).toEqual([]);
    expect(overwritten.body.updatedDocumentIds).toEqual([documentId]);
    expect(countLiveOutlineNodes(server.dbPath, documentId)).toBe(1);
    expect(readDocumentMarkdown(server.dbPath, documentId)).toContain("- Task one");
    const overwriteAudit = readImportAuditRows(server.dbPath).find(
      (row) => row.action === "import.document.update",
    );
    expect(overwriteAudit?.batch_id).toBe(overwritten.body.batchId ?? null);
    expect(overwriteAudit?.execution_mode).toBe("autonomous");
    expect(overwriteAudit?.before_revision_id).toMatch(/^rev_/);
    expect(overwriteAudit?.after_revision_id).toMatch(/^rev_/);

    const markdownBefore = readDocumentMarkdown(server.dbPath, documentId);

    const denied = await importPacket({
      baseUrl: server.baseUrl,
      token,
      targetSpaceId: vaultId,
      conflictPolicy: "overwrite",
      files: { "Leaky Outline.md": LEAKY_OUTLINE_BODY },
    });

    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe("FORBIDDEN");
    expect(denied.body.error?.message).toContain("tag allowlist");
    // The pre-existing document and its node rows are untouched, not re-materialized.
    expect(
      countRows(
        server.dbPath,
        "SELECT COUNT(*) AS n FROM documents WHERE title = ?",
        "Leaky Outline",
      ),
    ).toBe(1);
    expect(countLiveOutlineNodes(server.dbPath, documentId)).toBe(1);
    expect(readDocumentMarkdown(server.dbPath, documentId)).toBe(markdownBefore);
  });

  test("bulk import runs both passes chunked and pokes once, after the rebind committed", async () => {
    const server = await startTestServer({ prefix: "inkade-import-pipeline-poke-" });
    const bulkCalls: BulkRunCall[] = [];
    let rebindFinished = false;
    const spy = spyOnBulkRuns(server.instance.services.commandPipeline, bulkCalls, () => {
      rebindFinished = true;
    });
    const importHub = new ImportService({
      kernel: server.instance.kernel,
      documentService: server.instance.services.document,
      attachmentService: server.instance.services.attachment,
      auditService: server.instance.services.audit,
      sseHub: server.instance.sseHub,
      commandPipeline: spy,
    });

    const files: Record<string, string> = {
      "Bulk/Hub.md": "# Hub\n\nLinks to [[Bulk/Target Note]].\n",
      "Bulk/Target Note.md": "# Target Note\n\nBody.\n",
    };
    for (let index = 0; index < 58; index += 1) {
      files[`Bulk/Doc ${String(index).padStart(3, "0")}.md`] = `# Doc ${index}\n\nParagraph.\n`;
    }

    const publishedEvents: InkadeEvent[] = [];
    const pokes: Array<{ readonly reason: string | undefined; readonly reboundVisible: boolean }> = [];
    const unsubscribe = server.instance.sseHub.onPublish((event) => {
      publishedEvents.push(event);
      if (event.type !== "sync.poke") return;
      pokes.push({
        reason: (event.payload as { reason?: string }).reason,
        reboundVisible: reboundVisibleInDatabase(
          server.instance.sqlite,
          "Hub",
          "[[Target Note]]",
        ),
      });
    });

    try {
      const result = await importHub.commitImport(
        makeOwnerPrincipal(),
        {
          format: "obsidian",
          filename: "bulk.zip",
          payloadBase64: Buffer.from(
            zipSync(
              Object.fromEntries(
                Object.entries(files).map(([path, text]) => [path, encoder.encode(text)]),
              ),
            ),
          ).toString("base64"),
          targetSpaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        },
        undefined,
      );

      expect(result.createdDocumentIds).toHaveLength(60);
      expect(result.wikilinksReboundCount).toBeGreaterThanOrEqual(1);
      // Exactly one bulk run per pass, both on the pipeline's 50-document chunk size.
      expect(bulkCalls).toEqual([
        { kind: "import.document.write", items: 60, chunkSize: DEFAULT_BULK_CHUNK_SIZE },
        { kind: "import.document.rebind", items: 60, chunkSize: DEFAULT_BULK_CHUNK_SIZE },
      ]);
      expect(rebindFinished).toBe(true);
      // One coalesced import poke, published only after pass 2 made the wikilinks durable.
      expect(pokes).toEqual([{ reason: "import.committed", reboundVisible: true }]);
      expect(
        publishedEvents.filter((event) => event.type === "import.committed"),
      ).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  test("P1-5: import overwrite clearing an inline image retires the previous inline_ref binding", async () => {
    const server = await startTestServer({ prefix: "inkade-import-p15-overwrite-" });
    const owner = makeOwnerPrincipal();
    const uploaded = await server.instance.services.attachment.uploadAttachment(owner, {
      filename: "import-inline.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const first = await importPacket({
      baseUrl: server.baseUrl,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      files: {
        "Inline Note.md": `---\ntitle: Inline Note\n---\n\n![img](/api/v1/attachments/${uploaded.attachment.id}/download)\n`,
      },
    });
    expect(first.status).toBe(201);
    const docId = first.body.createdDocumentIds?.[0];
    expect(docId).toBeTruthy();
    expect(
      (
        await server.instance.kernel.blob.listObjectBlobs(
          DEFAULT_WORKSPACE_ID,
          "document",
          docId ?? "",
        )
      ).some((b) => b.blobId === uploaded.attachment.id && b.source === "inline_ref" && b.deletedAt === null),
    ).toBe(true);

    const overwrite = await importPacket({
      baseUrl: server.baseUrl,
      targetSpaceId: DEFAULT_SPACE_IDS.research,
      conflictPolicy: "overwrite",
      files: {
        "Inline Note.md": "---\ntitle: Inline Note\n---\n\nAll images removed.\n",
      },
    });
    expect(overwrite.status).toBe(201);
    expect(
      (
        await server.instance.kernel.blob.listObjectBlobs(
          DEFAULT_WORKSPACE_ID,
          "document",
          docId ?? "",
        )
      ).some((b) => b.blobId === uploaded.attachment.id && b.source === "inline_ref" && b.deletedAt === null),
    ).toBe(false);
  });
});

interface BulkRunCall {
  readonly kind: string;
  readonly items: number;
  readonly chunkSize: number | undefined;
}

/** Counts the pipeline's bulk runs (one per import pass) without changing their behavior. */
function spyOnBulkRuns(
  pipeline: CommandPipeline,
  calls: BulkRunCall[],
  onRebindFinished: () => void,
): CommandPipeline {
  return {
    run: (command, principal, input, execCtx, options) =>
      pipeline.run(command, principal, input, execCtx, options),
    runGroup: (members, principal, execCtx, options) =>
      pipeline.runGroup(members, principal, execCtx, options),
    groupEntry: (command, input) => pipeline.groupEntry(command, input),
    runBulkChunked: async (command, principal, inputs, execCtx, options) => {
      calls.push({ kind: command.kind, items: inputs.length, chunkSize: options?.chunkSize });
      const outputs = await pipeline.runBulkChunked(command, principal, inputs, execCtx, options);
      if (command.kind === "import.document.rebind") onRebindFinished();
      return outputs;
    },
  };
}
