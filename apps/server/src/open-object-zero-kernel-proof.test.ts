import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { TokenScope } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { InkadeAppInstance } from "./app.ts";
import {
  callMcpToolJson,
  connectMcpClient,
  type ConnectedMcpTestClient,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "./test/harness.ts";
import { contentAddressedStorageKey } from "./services/blob-workspace-lock.ts";

registerAutoCleanup();

const MEDIA_TYPE = "custom:media_asset";
const CATALOG_TYPE = "custom:catalog_asset";
const CANARY = "V32W5ACANARY";

type OwnerClient = ReturnType<typeof createInkadeClient>;

interface Clock {
  readonly now: () => number;
  readonly advanceMs: (ms: number) => void;
}

function makeClock(): Clock {
  const base = Date.now();
  let offset = 0;
  return {
    now: () => base + offset,
    advanceMs: (ms) => {
      offset += ms;
    },
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function countRows(
  instance: InkadeAppInstance,
  sql: string,
  params: readonly (string | number)[] = [],
): number {
  const row = instance.sqlite.query(sql).get(...params) as { readonly n: number } | undefined;
  return row?.n ?? 0;
}

function foreignKeyViolations(instance: InkadeAppInstance): number {
  return instance.sqlite.query("PRAGMA foreign_key_check").all().length;
}

async function issueToken(
  admin: OwnerClient,
  name: string,
  scope: TokenScope,
): Promise<string> {
  const created = await admin.tokens.create({ name, scope });
  return created.rawToken;
}

async function mcpJson(
  client: ConnectedMcpTestClient["client"],
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await callMcpToolJson(client, name, args);
  return { isError: result.isError, text: result.text };
}

const AGENT_WRITE_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: false,
  allowedEntityTypes: ["custom:*", "document", "entity_comment"],
};

async function registerMediaType(owner: OwnerClient, allowAgentWrite = true): Promise<void> {
  await owner.objectTypes.create({
    typeId: MEDIA_TYPE,
    name: "Media asset",
    pluralName: "Media assets",
    capabilities: [
      "scope",
      "tags",
      "links",
      "comments",
      "attachments",
      "customProperties",
      "trustTier",
      "search",
    ],
    allowAgentWrite,
  });
}

async function defineMediaFields(owner: OwnerClient): Promise<void> {
  await owner.propertySchemas.upsert({
    entityType: MEDIA_TYPE,
    scopeType: "workspace",
    fields: [
      { key: "width", label: "Width", type: "number" },
      {
        key: "format",
        label: "Format",
        type: "select",
        options: [{ value: "png", label: "PNG" }],
      },
      { key: "captured_on", label: "Captured", type: "date" },
      { key: "approved", label: "Approved", type: "checkbox" },
      { key: "note", label: "Note", type: "text" },
    ],
  });
}

function customDescriptor(text: string): {
  readonly fields: readonly unknown[];
  readonly jsonSchema: Record<string, unknown> | undefined;
} {
  const parsed = JSON.parse(text) as {
    readonly entityTypes?: readonly {
      readonly entityType?: string;
      readonly fields?: readonly unknown[];
      readonly jsonSchema?: Record<string, unknown>;
    }[];
    readonly customTypes?: readonly {
      readonly entityType?: string;
      readonly fields?: readonly unknown[];
      readonly jsonSchema?: Record<string, unknown>;
    }[];
  };
  const candidates = [...(parsed.entityTypes ?? []), ...(parsed.customTypes ?? [])];
  const descriptor = candidates.find((item) => item.entityType === MEDIA_TYPE);
  if (!descriptor) throw new Error(`Missing ${MEDIA_TYPE} descriptor in discover_schema output`);
  return { fields: descriptor.fields ?? [], jsonSchema: descriptor.jsonSchema };
}

describe("V3.2 zero-kernel-code open-object locality and red-team proof", () => {
  test("schema-only custom asset: governance, discovery, derivative, primary binding and polymorphic REST/MCP APIs", async () => {
    const harness = await startTestServer({ prefix: "v32-w5a-a1-" });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });

    const noGovernance = await issueToken(owner, "w5a-no-governance", {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    });
    await expectInkadeError(
      createInkadeClient({ baseUrl: harness.baseUrl, token: noGovernance }).objectTypes.create({
        typeId: MEDIA_TYPE,
        name: "Media asset",
        pluralName: "Media assets",
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    await registerMediaType(owner, false);
    await defineMediaFields(owner);

    const discovered = await owner.entities.discoverSchema({
      entityType: MEDIA_TYPE,
      includePropertySchemas: true,
    });
    const restDescriptor = customDescriptor(JSON.stringify(discovered));
    expect(restDescriptor.fields.length).toBe(5);
    expect(restDescriptor.jsonSchema).toBeDefined();
    expect(JSON.stringify(restDescriptor.jsonSchema)).toContain("approved");

    const mcpToken = await issueToken(owner, "w5a-agent", AGENT_WRITE_SCOPE);
    const mcp = await connectMcpClient(harness.baseUrl, { token: mcpToken });
    const rejectedAgentWrite = await mcpJson(mcp.client, "manage_object", {
      action: "create",
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Blocked agent asset",
    });
    expect(rejectedAgentWrite.isError).toBe(true);

    const agentRest = createInkadeClient({ baseUrl: harness.baseUrl, token: mcpToken });
    const builtInAgentWrite = await agentRest.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Built-in document unaffected",
      contentMarkdown: "document body",
    });
    expect(builtInAgentWrite.id).toBeTruthy();

    await owner.objectTypes.update(MEDIA_TYPE, { allowAgentWrite: true, expectedVersion: 1 });
    const mcpDiscovery = await mcpJson(mcp.client, "discover_schema", {
      entityType: MEDIA_TYPE,
    });
    expect(mcpDiscovery.isError).toBe(false);
    expect(mcpDiscovery.text).toContain(MEDIA_TYPE);
    expect(mcpDiscovery.text).toContain("jsonSchema");

    const uploaded = await owner.attachments.upload({
      filename: "hero.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const changelogBefore = countRows(
      harness.instance,
      "SELECT COUNT(*) AS n FROM sync_changelog",
    );
    const processing = await harness.instance.services.blobProcessors.processBlob({
      workspaceId: DEFAULT_WORKSPACE_ID,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
      principal: makeOwnerPrincipal(),
    });
    expect(processing.status).toBe("ready");
    expect(processing.errorCode).toBeNull();
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM blob_derivatives WHERE blob_id = ? AND kind = 'metadata'",
        [uploaded.attachment.id],
      ),
    ).toBe(1);
    expect(countRows(harness.instance, "SELECT COUNT(*) AS n FROM sync_changelog")).toBe(
      changelogBefore,
    );

    const asset = await owner.objects.create({
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: `${CANARY} hero image`,
      summary: `${CANARY} searchable summary`,
      data: { width: 1, format: "png", captured_on: "2026-01-01", approved: true, note: CANARY },
    });
    const binding = await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: MEDIA_TYPE,
      entityId: asset.id,
      role: "primary",
    });
    expect(binding.role).toBe("primary");

    const mcpCreated = await mcpJson(mcp.client, "manage_object", {
      action: "create",
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "MCP created asset",
      data: { note: "mcp" },
    });
    expect(mcpCreated.isError).toBe(false);
    expect(mcpCreated.text).toContain("obj_");

    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM documents WHERE id = ?",
        [asset.id],
      ),
    ).toBe(0);

    await owner.entityTags.attach({
      entityType: MEDIA_TYPE,
      entityId: asset.id,
      tagKey: "v32-media",
    });
    await owner.links.create({
      srcType: MEDIA_TYPE,
      srcId: asset.id,
      dstType: MEDIA_TYPE,
      dstId: asset.id,
      relationKind: "relates_to",
    });
    const comment = await owner.comments.create({
      targetType: MEDIA_TYPE,
      targetId: asset.id,
      anchorKind: "entity",
      bodyMarkdown: `inline reference ${uploaded.attachment.id}`,
    });
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM object_blobs WHERE source_ref_id = ?",
        [comment.id],
      ),
    ).toBe(1);
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM entity_comments WHERE target_type = ? AND target_id = ?",
        [MEDIA_TYPE, asset.id],
      ),
    ).toBe(1);

    const queried = await mcpJson(mcp.client, "query_entities", {
      entityTypes: [MEDIA_TYPE],
      q: CANARY,
    });
    expect(queried.isError).toBe(false);
    expect(queried.text).toContain(asset.id);

    await owner.search.reindex();
    const hits = await owner.search.query({ q: CANARY, entityType: MEDIA_TYPE });
    expect(hits.hits.some((hit) => hit.entityId === asset.id)).toBe(true);
  });

  test("trust-tier and cross-space blob theft are refused across list, FTS5, RAG, GET and PATCH", async () => {
    const harness = await startTestServer({ prefix: "v32-w5a-a2-" });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await registerMediaType(owner);

    const external = await owner.objects.create({
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: `${CANARY} external asset`,
      summary: CANARY,
      trustTier: "external_ingest",
      data: { note: CANARY },
    });
    const owned = await owner.objects.create({
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: `${CANARY} owner asset`,
      summary: CANARY,
      trustTier: "owner_authored",
      data: { note: CANARY },
    });
    const chunkNow = new Date().toISOString();
    for (const [chunkId, object] of [
      ["ech_probe_external", external],
      ["ech_probe_owned", owned],
    ] as const) {
      harness.instance.sqlite
        .query(
          `INSERT INTO entity_chunks (id, workspace_id, space_id, scope_root_type, scope_root_id,
            entity_type, entity_id, chunk_index, heading_path, token_count, snippet, content_text,
            content_hash, trust_tier, trashed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 3, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          chunkId,
          DEFAULT_WORKSPACE_ID,
          DEFAULT_SPACE_IDS.research,
          MEDIA_TYPE,
          object.id,
          MEDIA_TYPE,
          object.id,
          CANARY,
          CANARY,
          `${chunkId}-hash`,
          object.trustTier,
          chunkNow,
        );
      harness.instance.sqlite
        .query(
          "INSERT INTO chunk_embeddings (chunk_id, workspace_id, model_key, dimensions, vector_blob, updated_at) VALUES (?, ?, 'v32-proof', 2, ?, ?)",
        )
        .run(chunkId, DEFAULT_WORKSPACE_ID, new Uint8Array([1, 2]), chunkNow);
    }
    await owner.search.reindex();

    const restrictedToken = await issueToken(owner, "w5a-trust-restricted", {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: false,
      allowedEntityTypes: ["custom:*", "document"],
      allowedTrustTiers: ["owner_authored"],
    });
    const restricted = createInkadeClient({ baseUrl: harness.baseUrl, token: restrictedToken });

    const listed = await restricted.objects.list({ typeId: MEDIA_TYPE });
    expect(listed.objects.some((item) => item.id === external.id)).toBe(false);
    expect(listed.objects.some((item) => item.id === owned.id)).toBe(true);

    const searchHits = await restricted.search.query({ q: CANARY, entityType: MEDIA_TYPE });
    expect(searchHits.hits.some((hit) => hit.entityId === external.id)).toBe(false);
    expect(searchHits.hits.some((hit) => hit.entityId === owned.id)).toBe(true);

    const vectors = await harness.instance.kernel.searchRag.listEntityChunkVectors(
      DEFAULT_WORKSPACE_ID,
      {
        modelKey: "v32-proof",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        allowedTrustTiers: ["owner_authored"],
      },
    );
    expect(vectors.some((chunk) => chunk.entityId === external.id)).toBe(false);
    expect(vectors.some((chunk) => chunk.entityId === owned.id)).toBe(true);

    await expectInkadeError(restricted.objects.get(external.id), { status: 404 });
    await expectInkadeError(
      restricted.objects.update(external.id, { title: "overwrite", expectedVersion: 99 }),
      { status: 404 },
    );

    const theftToken = await issueToken(owner, "w5a-theft-restricted", {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: false,
      allowedEntityTypes: ["custom:*", "document", "entity_comment"],
      allowedTrustTiers: ["owner_authored", "agent_authored"],
    });
    const theftClient = createInkadeClient({ baseUrl: harness.baseUrl, token: theftToken });
    const victimDoc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Victim document",
      contentMarkdown: "victim body",
    });
    const victim = await owner.attachments.upload({
      filename: "victim.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    await owner.attachments.bindEntity(victim.attachment.id, {
      entityType: "document",
      entityId: victimDoc.id,
      role: "inline",
    });
    const before = await owner.attachments.get(victim.attachment.id);

    const attackerDoc = await theftClient.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Attacker document",
      contentMarkdown: `steal ${victim.attachment.id}`,
    });
    await theftClient.comments.create({
      targetType: "document",
      targetId: attackerDoc.id,
      anchorKind: "entity",
      bodyMarkdown: `steal ${victim.attachment.id}`,
    });

    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM object_blobs WHERE blob_id = ? AND source = 'inline_ref' AND object_id = ?",
        [victim.attachment.id, attackerDoc.id],
      ),
    ).toBe(0);
    const after = await owner.attachments.get(victim.attachment.id);
    expect(after.draftLeaseExpiresAt).toBe(before.draftLeaseExpiresAt);
    await expectInkadeError(theftClient.attachments.download(victim.attachment.id), {
      status: 404,
    });
    await expectInkadeError(
      theftClient.objects.create({
        typeId: MEDIA_TYPE,
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Cover thief",
        coverBlobId: victim.attachment.id,
      }),
      { status: 404 },
    );
  });

  test("trash survives repeated GC; hard delete clears all satellites; quarantine unlink reclaims bytes", async () => {
    const clock = makeClock();
    const harness = await startTestServer({
      prefix: "v32-w5a-a3-",
      now: clock.now,
    });
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await registerMediaType(owner);
    await defineMediaFields(owner);

    const uploaded = await owner.attachments.upload({
      filename: "survivor.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });
    const digest = sha256(TINY_PNG_BYTES);
    const physicalPath = join(
      harness.dataDir,
      "attachments",
      contentAddressedStorageKey(DEFAULT_WORKSPACE_ID, digest),
    );
    expect(existsSync(physicalPath)).toBe(true);

    await harness.instance.services.blobProcessors.processBlob({
      workspaceId: DEFAULT_WORKSPACE_ID,
      blobId: uploaded.attachment.id,
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
      principal: makeOwnerPrincipal(),
    });

    const asset = await owner.objects.create({
      typeId: MEDIA_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Trash survivor",
      summary: "trash gc proof",
      data: { width: 1, format: "png", captured_on: "2026-01-01", approved: true, note: "gc" },
    });
    await owner.attachments.bindEntity(uploaded.attachment.id, {
      entityType: MEDIA_TYPE,
      entityId: asset.id,
      role: "primary",
    });
    await owner.entityTags.attach({
      entityType: MEDIA_TYPE,
      entityId: asset.id,
      tagKey: "v32-gc",
    });
    await owner.links.create({
      srcType: MEDIA_TYPE,
      srcId: asset.id,
      dstType: MEDIA_TYPE,
      dstId: asset.id,
    });
    const comment = await owner.comments.create({
      targetType: MEDIA_TYPE,
      targetId: asset.id,
      anchorKind: "entity",
      bodyMarkdown: `inline ${uploaded.attachment.id}`,
    });
    const proofNow = new Date().toISOString();
    harness.instance.sqlite
      .query(
        `INSERT INTO entity_chunks (id, workspace_id, space_id, scope_root_type, scope_root_id,
          entity_type, entity_id, chunk_index, heading_path, token_count, snippet, content_text,
          content_hash, trust_tier, trashed_at, updated_at)
         VALUES ('ech_probe_gc', ?, ?, ?, ?, ?, ?, 0, NULL, 3, 'gc', 'gc', 'gc-hash', 'owner_authored', NULL, ?)`,
      )
      .run(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        MEDIA_TYPE,
        asset.id,
        MEDIA_TYPE,
        asset.id,
        proofNow,
      );
    harness.instance.sqlite
      .query(
        `INSERT INTO ade_thread_bindings (id, workspace_id, space_id, target_type, target_id,
          ade_kind, external_thread_id, title, status, last_synced_at, created_at)
         VALUES ('adb_probe_gc', ?, ?, ?, ?, 'codex', 'proof-thread', 'proof', 'queued', ?, ?)`,
      )
      .run(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        MEDIA_TYPE,
        asset.id,
        proofNow,
        proofNow,
      );
    harness.instance.sqlite
      .query(
        `INSERT INTO thread_wake_events (id, workspace_id, target_type, target_id, target_title,
          sender_name, summary, formatted_prompt_text, source_payload_json, created_at)
         VALUES ('wke_probe_gc', ?, ?, ?, 'proof', 'owner', 'proof', 'proof', '{}', ?)`,
      )
      .run(DEFAULT_WORKSPACE_ID, MEDIA_TYPE, asset.id, proofNow);
    await owner.search.reindex();

    const trashed = await owner.objects.trash(asset.id);
    expect(trashed.trashedAt).not.toBeNull();
    expect(trashed.deletedAt).toBeNull();
    clock.advanceMs(3 * 60 * 60 * 1000);
    for (let sweep = 0; sweep < 3; sweep += 1) {
      const candidates = await owner.attachments.list({ orphanOnly: true });
      await owner.attachments.cleanupOrphans(candidates.map((item) => item.id));
    }

    const restored = await owner.objects.restore(asset.id);
    expect(restored.trashedAt).toBeNull();
    const downloaded = await owner.attachments.download(uploaded.attachment.id);
    expect(sha256(downloaded)).toBe(digest);
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM object_blobs WHERE object_id = ? AND deleted_at IS NULL",
        [asset.id],
      ),
    ).toBeGreaterThan(0);

    expect(await owner.objects.hardDelete(asset.id)).toBe(true);
    const satellites: readonly [string, string][] = [
      ["entity_tags", "entity_id"],
      ["entity_links", "src_id"],
      ["entity_comments", "target_id"],
      ["object_blobs", "object_id"],
      ["entity_property_index", "entity_id"],
      ["entity_chunks", "entity_id"],
      ["ade_thread_bindings", "target_id"],
      ["thread_wake_events", "target_id"],
      ["search_index", "entity_id"],
    ];
    for (const [table, column] of satellites) {
      expect(
        countRows(
          harness.instance,
          `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`,
          [asset.id],
        ),
      ).toBe(0);
    }
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM search_fts WHERE entity_id = ?",
        [asset.id],
      ),
    ).toBe(0);
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM sync_entity_checksums WHERE entity_id = ?",
        [asset.id],
      ),
    ).toBe(0);
    const changelogOps = harness.instance.sqlite
      .query<{ op: string }, [string]>(
        "SELECT op FROM sync_changelog WHERE entity_id = ?",
      )
      .all(asset.id);
    expect(changelogOps).toEqual([{ op: "del" }]);
    expect(
      countRows(
        harness.instance,
        "SELECT COUNT(*) AS n FROM object_blobs WHERE source_ref_id = ?",
        [comment.id],
      ),
    ).toBe(0);
    expect(foreignKeyViolations(harness.instance)).toBe(0);

    clock.advanceMs(3 * 60 * 60 * 1000);
    const originalQuery = harness.instance.sqlite.query.bind(harness.instance.sqlite);
    let candidateStatements = 0;
    let proseStatements = 0;
    harness.instance.sqlite.query = ((sql: string) => {
      if (/^\s*select/i.test(sql)) {
        candidateStatements += 1;
        if (/\b(documents|outline_nodes|tasks|entity_comments)\b/i.test(sql)) {
          proseStatements += 1;
        }
      }
      return originalQuery(sql);
    });
    try {
      const candidates = await harness.instance.kernel.blob.findOrphanCandidates(
        DEFAULT_WORKSPACE_ID,
        new Date(clock.now()).toISOString(),
      );
      expect(candidates.some((item) => item.id === uploaded.attachment.id)).toBe(true);
      expect(proseStatements).toBe(0);
      expect(candidateStatements).toBeLessThanOrEqual(2);
    } finally {
      harness.instance.sqlite.query = originalQuery;
    }
    const reclaimable = await owner.attachments.list({ orphanOnly: true });
    expect(reclaimable.some((item) => item.id === uploaded.attachment.id)).toBe(true);
    const receipt = await owner.attachments.cleanupOrphans([uploaded.attachment.id]);
    expect(receipt.freedBytes).toBeGreaterThan(0);
    expect(existsSync(physicalPath)).toBe(false);
  });

  test("domain table on objects(id) ON DELETE CASCADE needs no document writer edits and blocks generic patch", async () => {
    const harness = await startTestServer({ prefix: "v32-w5a-b1-" });
    const instance = harness.instance;
    instance.sqlite.run(
      "CREATE TABLE media_asset_catalog (id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE, workspace_id TEXT NOT NULL, asset_code TEXT NOT NULL, UNIQUE(workspace_id, asset_code))",
    );
    const owner = createInkadeClient({ baseUrl: harness.baseUrl });
    await owner.objectTypes.create({
      typeId: CATALOG_TYPE,
      name: "Catalog asset",
      pluralName: "Catalog assets",
    });

    const asset = await owner.objects.create({
      typeId: CATALOG_TYPE,
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Catalog asset",
      data: { asset_code: "AST-001" },
    });
    instance.sqlite.run(
      "INSERT INTO media_asset_catalog (id, workspace_id, asset_code) VALUES (?, ?, ?)",
      [asset.id, DEFAULT_WORKSPACE_ID, "AST-001"],
    );
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM media_asset_catalog WHERE id = ?", [asset.id]),
    ).toBe(1);
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM documents WHERE id = ?", [asset.id]),
    ).toBe(0);

    expect(() =>
      instance.sqlite.run(
        "INSERT INTO media_asset_catalog (id, workspace_id, asset_code) VALUES (?, ?, ?)",
        ["cat_duplicate", DEFAULT_WORKSPACE_ID, "AST-001"],
      ),
    ).toThrow();

    const patched = await owner.objects.update(asset.id, {
      data: { asset_code: "AST-002" },
      expectedVersion: 1,
    });
    expect(patched.version).toBe(2);
    const catalogRow = instance.sqlite
      .query("SELECT asset_code FROM media_asset_catalog WHERE id = ?")
      .get(asset.id) as { readonly asset_code: string } | undefined;
    expect(catalogRow?.asset_code).toBe("AST-001");

    const document = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Built-in document",
      contentMarkdown: "body",
    });
    await expectInkadeError(owner.objects.update(document.id, { title: "hacked" }), {
      status: 400,
      code: "VALIDATION_ERROR",
    });
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM outline_nodes WHERE document_id = ?", [
        document.id,
      ]),
    ).toBe(0);
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM tasks WHERE id = ?", [asset.id]),
    ).toBe(0);

    const moved = await owner.objects.update(asset.id, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      expectedVersion: 2,
    });
    expect(moved.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM media_asset_catalog WHERE id = ?", [asset.id]),
    ).toBe(1);

    expect((await owner.objects.trash(asset.id)).trashedAt).not.toBeNull();
    expect((await owner.objects.restore(asset.id)).trashedAt).toBeNull();
    expect(await owner.objects.hardDelete(asset.id)).toBe(true);
    expect(
      countRows(instance, "SELECT COUNT(*) AS n FROM media_asset_catalog WHERE id = ?", [asset.id]),
    ).toBe(0);
    expect(foreignKeyViolations(instance)).toBe(0);
  });
});
