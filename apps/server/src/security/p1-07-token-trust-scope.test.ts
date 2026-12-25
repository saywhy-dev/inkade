import { afterEach, describe, expect, test } from "bun:test";
import { createInkadeClient } from "@inkade/sdk";
import {
  asApiTokenId,
  asDocumentId,
  asUserId,
  computeScopeHash,
  createClientDeterministicId,
  ID_PREFIXES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentSummary,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import {
  assertPrincipalGovernanceAllowed,
  buildEntityScopePushdown,
  hasUnrestrictedEntityReadScope,
  iterateDocumentSummaryBatches,
  listAuthorizedSummaries,
  loadDocumentMapByIds,
} from "../services/scope-guard.ts";
import {
  cleanupAllTestServers,
  connectMcpClient,
  callMcpToolJson,
  startTestServer,
} from "../test/harness.ts";
import { isEventVisibleToScope } from "../realtime/scope-filter.ts";
import type { Principal } from "../types.ts";

afterEach(cleanupAllTestServers);

const SCOPE_TOKEN = "P107trustshieldcanary";
const OWNER_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

function visibleIds(hits: readonly { readonly entityId?: string; readonly documentId?: string | null }[]): string[] {
  return hits.map((h) => h.entityId ?? h.documentId ?? "").filter(Boolean);
}

function ownerTierPrincipal(): Principal {
  const tokenId = asApiTokenId("tok_p107_owner_tier");
  return {
    kind: "token",
    tokenId,
    tokenName: "p107-owner-tier",
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored"] },
    actorType: "agent",
    actorId: tokenId,
  };
}

function event(spaceId: string, trustTier: string) {
  return {
    seq: 1,
    eventId: "evt_p107",
    workspaceId: DEFAULT_WORKSPACE_ID,
    spaceId,
    entityType: "document",
    entityId: "doc_p107",
    documentId: "doc_p107",
    actorType: "human",
    timestamp: new Date().toISOString(),
    trustTier,
    type: "entity.changed",
    payload: { entity: "document", action: "updated", entityId: "doc_p107" },
  } as never;
}

describe("P1-07 — strict HTTP token mutation contract", () => {
  test("create/update reject unknown authorization keys with 400 VALIDATION_ERROR and enforce empty trust-tier allowlists fail-closed", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-p107-http-strict-" });
    const owner = createInkadeClient({ baseUrl });
    await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "P107 Deny-All Hidden Doc",
      contentMarkdown: "Must never be visible to empty allowedTrustTiers token.",
    });
    const gov = await owner.tokens.create({
      name: "p107-governance",
      scope: { ...OWNER_SCOPE, permission: "admin", allowGovernanceMutation: true },
    });
    const post = (body: unknown) =>
      fetch(`${baseUrl}/api/v1/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${gov.rawToken}` },
        body: JSON.stringify(body),
      });

    const unknown = await post({ name: "p107-unknown", scope: { ...OWNER_SCOPE, unknownScopeKey: true } });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");

    const empty = await post({ name: "p107-empty", scope: { ...OWNER_SCOPE, allowedTrustTiers: [] } });
    expect(empty.status).toBe(201);
    const emptyBody = (await empty.json()) as {
      rawToken: string;
      token: { scope: { allowedTrustTiers?: readonly string[] } };
    };
    expect(emptyBody.token.scope.allowedTrustTiers).toEqual([]);
    const denyAllClient = createInkadeClient({ baseUrl, token: emptyBody.rawToken });
    const denyAllDocs = await denyAllClient.documents.list();
    expect(denyAllDocs).toEqual([]);

    const valid = await post({
      name: "p107-valid",
      scope: { ...OWNER_SCOPE, allowedTrustTiers: ["external_clip"] },
    });
    expect(valid.status).toBe(201);
    const validBody = (await valid.json()) as {
      token: { id: string; scope: { allowedTrustTiers?: readonly string[] } };
    };
    expect(validBody.token.scope.allowedTrustTiers).toEqual(["external_clip"]);

    const patch = await fetch(`${baseUrl}/api/v1/tokens/${validBody.token.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${gov.rawToken}` },
      body: JSON.stringify({ scope: { ...OWNER_SCOPE, unknownScopeKey: true } }),
    });
    expect(patch.status).toBe(400);
    expect(((await patch.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  }, 30_000);
});

describe("P1-07 — real restricted identity across all six scope mouths", () => {
  test("owner-authored-only token never observes external_clip content via REST, MCP, SSE, Sync V2 checksums/pull, FTS5 or entity_chunks", async () => {
    const harness = await startTestServer({
      prefix: "inkade-p107-six-mouths-",
    });
    const { baseUrl, instance } = harness;
    try {
      const owner = createInkadeClient({ baseUrl });
      const ownerDoc = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "P107 Owner Note",
        contentMarkdown: `# P107 Owner Note\n\n${SCOPE_TOKEN} owner trusted content.`,
      });
      const clipDoc = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "P107 External Clip",
        sourceUrl: "https://external.example.com/p107",
        sourceMeta: { domain: "external.example.com" },
        contentMarkdown: `# P107 External Clip\n\n${SCOPE_TOKEN} untrusted content.`,
      });
      expect(ownerDoc.trustTier).toBe("owner_authored");
      expect(clipDoc.trustTier).toBe("external_clip");
      // Force Sync V2 bootstrap pagination so the stale-cursor case is genuinely exercised.
      for (let i = 0; i < 24; i += 1) {
        await owner.documents.create({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: `P107 Pagination Filler ${i}`,
          contentMarkdown: `# P107 Filler ${i}\n\n${"filler ".repeat(180)}`,
        });
      }

      const created = await owner.tokens.create({
        name: "p107-owner-tier-only",
        scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored"] },
      });
      // Contract proof: the previously stripped field must survive create/readback.
      expect(created.token.scope.allowedTrustTiers).toEqual(["owner_authored"]);
      const listed = await owner.tokens.list();
      expect(listed.find((t) => t.id === created.token.id)?.scope.allowedTrustTiers).toEqual([
        "owner_authored",
      ]);
      const updated = await owner.tokens.update(created.token.id, {
        scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored", "agent_authored"] },
      });
      expect(updated.scope.allowedTrustTiers).toEqual(["owner_authored", "agent_authored"]);

      const restricted = createInkadeClient({ baseUrl, token: created.rawToken });
      const who = await restricted.auth.whoami();
      expect(who.scope.allowedTrustTiers).toEqual(["owner_authored", "agent_authored"]);
      expect(who.effectiveSummary.allowedTrustTiers).toEqual([
        "owner_authored",
        "agent_authored",
      ]);

      // Re-narrow for the six-mouth matrix.
      await owner.tokens.update(created.token.id, {
        scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored"] },
      });
      const narrowedWho = await restricted.auth.whoami();
      expect(narrowedWho.scope.allowedTrustTiers).toEqual(["owner_authored"]);

      // 1. REST
      const restDocs = await restricted.documents.list({ spaceId: DEFAULT_SPACE_IDS.research });
      const restIds = restDocs.map((d) => d.id);
      expect(restIds).toContain(ownerDoc.id);
      expect(restIds).not.toContain(clipDoc.id);
      let restDenied = false;
      try {
        await restricted.documents.get(clipDoc.id);
      } catch {
        restDenied = true;
      }
      expect(restDenied).toBe(true);

      // 1b. Explicit query trustTier narrows the REST list to that tier only.
      const clipOnly = await restricted.documents.list({
        spaceId: DEFAULT_SPACE_IDS.research,
        trustTier: "external_clip",
      });
      expect(clipOnly).toEqual([]);
      const wideTokenForQuery = await owner.tokens.create({
        name: "p107-all-tiers-query",
        scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored", "external_clip"] },
      });
      const wideClientForQuery = createInkadeClient({ baseUrl, token: wideTokenForQuery.rawToken });
      const clipTierList = await wideClientForQuery.documents.list({
        spaceId: DEFAULT_SPACE_IDS.research,
        trustTier: "external_clip",
      });
      expect(clipTierList.map((d) => d.id)).toEqual([clipDoc.id]);
      const ownerTierList = await wideClientForQuery.documents.list({
        spaceId: DEFAULT_SPACE_IDS.research,
        trustTier: "owner_authored",
      });
      expect(ownerTierList.map((d) => d.id)).toContain(ownerDoc.id);
      expect(ownerTierList.map((d) => d.id)).not.toContain(clipDoc.id);

      // Disjoint allowedTrustTiers + trustTier must intersect to empty rather than union.
      const disjointList = await instance.services.document.listDocuments(
        {
          kind: "user",
          userId: asUserId("usr_local_owner"),
          workspaceId: DEFAULT_WORKSPACE_ID,
          workspaceRole: "owner",
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          actorType: "human",
          actorId: asUserId("usr_local_owner"),
        },
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          allowedTrustTiers: ["owner_authored"],
          trustTier: "external_clip",
        },
      );
      expect(disjointList).toEqual([]);

      // 2. MCP (tool retrieval, get-by-id and search)
      const mcp = await connectMcpClient(baseUrl, { token: created.rawToken });
      try {
        const mcpList = await callMcpToolJson<{ documents: Array<{ id: string }> }>(
          mcp.client,
          "list_documents",
          { limit: 100 },
        );
        expect(mcpList.json.documents.map((d) => d.id)).toContain(ownerDoc.id);
        expect(mcpList.json.documents.map((d) => d.id)).not.toContain(clipDoc.id);

        const mcpGet = await callMcpToolJson(mcp.client, "get_document", {
          documentId: clipDoc.id,
        });
        expect(mcpGet.isError).toBe(true);

        for (const mode of ["keyword", "hybrid"] as const) {
          const search = await callMcpToolJson<{ hits: Array<{ documentId?: string; entityId?: string }> }>(
            mcp.client,
            "search_documents",
            { q: SCOPE_TOKEN, mode, limit: 50 },
          );
          const ids = visibleIds(search.json.hits);
          expect(ids).toContain(ownerDoc.id);
          expect(ids, `${mode} mode leaked a trust tier`).not.toContain(clipDoc.id);
          const widened = await callMcpToolJson<{ hits: Array<{ documentId?: string; entityId?: string }> }>(
            mcp.client,
            "search_documents",
            { q: SCOPE_TOKEN, mode, limit: 50, allowedTrustTiers: ["external_clip"] },
          );
          expect(visibleIds(widened.json.hits)).toEqual([]);
        }
      } finally {
        await mcp.close();
      }

      // 3. SSE scope filter (envelope carries the entity trust tier).
      const spaces = [{ id: DEFAULT_SPACE_IDS.research, parentId: null }];
      expect(isEventVisibleToScope(event(DEFAULT_SPACE_IDS.research, "owner_authored"), narrowedWho.scope, spaces)).toBe(true);
      expect(isEventVisibleToScope(event(DEFAULT_SPACE_IDS.research, "external_clip"), narrowedWho.scope, spaces)).toBe(false);

      // 4. Sync V2 pull + checksums: restricted identity cannot pull the clip entity.
      const wideToken = await owner.tokens.create({
        name: "p107-all-tiers",
        scope: { ...OWNER_SCOPE, allowedTrustTiers: ["owner_authored", "external_clip"] },
      });
      const wide = createInkadeClient({ baseUrl, token: wideToken.rawToken });
      const widePull = await wide.sync.pull({
        clientId: "p107-wide",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        maxBytes: 16 * 1024,
      });
      const narrowPull = await restricted.sync.pull({
        clientId: "p107-narrow",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        maxBytes: 16 * 1024,
      });
      expect(widePull.hasMore, "wide bootstrap must paginate to exercise the stale cursor").toBe(true);
      expect(widePull.nextCursor).toBeTruthy();
      expect(narrowPull.scopeHash).not.toBe(widePull.scopeHash);
      expect(narrowPull.scopeHash).toBe(`nr:${computeScopeHash(narrowedWho.scope)}`);
      const narrowIds = visibleIds(narrowPull.entries);
      expect(narrowIds).not.toContain(clipDoc.id);

      // Old wide-scope cursor + lastScopeHash must not carry the clip entity into the narrow scope.
      const staleCursorPull = await restricted.sync.pull({
        clientId: "p107-wide",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        lastScopeHash: widePull.scopeHash,
        ...(widePull.nextCursor ? { cursor: widePull.nextCursor } : {}),
        maxBytes: 16 * 1024,
      });
      expect(visibleIds(staleCursorPull.entries)).not.toContain(clipDoc.id);

      // Sync V2 push cannot mint a trust tier outside the token scope.
      const pushDocId = createClientDeterministicId(ID_PREFIXES.document);
      const pushResult = await restricted.sync.push({
        clientId: "p107-push",
        mutations: [
          {
            mutationId: "p107_push_clip",
            clientId: "p107-push",
            clientSeq: 1,
            partitionKey: `doc:${pushDocId}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.upsert",
              entityType: "document",
              entityId: pushDocId,
              payload: {
                spaceId: DEFAULT_SPACE_IDS.research,
                kind: "clip",
                title: "P107 Push Clip",
                sourceUrl: "https://external.example.com/p107-push",
                contentMarkdown: `${SCOPE_TOKEN} push`,
                tags: [],
                pinned: false,
              },
            },
          },
        ],
      });
      expect(pushResult.results[0]?.status).not.toBe("applied");
      expect(
        await instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, pushDocId),
      ).toBeNull();

      const wideChecksums = await wide.sync.checksums({
        clientId: "p107-wide",
        clientSyncSeq: widePull.serverCurrentSeq,
        syncEpoch: widePull.syncEpoch,
        entityTypes: ["document"],
      });
      const narrowChecksums = await restricted.sync.checksums({
        clientId: "p107-narrow",
        clientSyncSeq: narrowPull.serverCurrentSeq,
        syncEpoch: narrowPull.syncEpoch,
        entityTypes: ["document"],
      });
      const documentCount = (buckets: readonly { readonly entityType: string; readonly count: number }[]) =>
        buckets.filter((b) => b.entityType === "document").reduce((sum, b) => sum + b.count, 0);
      expect(documentCount(narrowChecksums.buckets)).toBeLessThan(documentCount(wideChecksums.buckets));

      // 5. FTS5 SQL pushdown
      const ftsOwner = await instance.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, SCOPE_TOKEN, {
        allowedTrustTiers: ["owner_authored"],
        limit: 100,
      });
      const ftsClip = await instance.kernel.searchRag.searchFts(DEFAULT_WORKSPACE_ID, SCOPE_TOKEN, {
        allowedTrustTiers: ["external_clip"],
        limit: 100,
      });
      expect(ftsOwner.map((h) => h.entityId)).toContain(ownerDoc.id);
      expect(ftsOwner.map((h) => h.entityId)).not.toContain(clipDoc.id);
      expect(ftsClip.map((h) => h.entityId)).toContain(clipDoc.id);
      expect(ftsClip.map((h) => h.entityId)).not.toContain(ownerDoc.id);

      // 6. entity_chunks vector retrieval SQL pushdown
      const ownerChunks = await instance.kernel.searchRag.replaceEntityChunks(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        { entityType: "document", entityId: ownerDoc.id },
        [{ entityType: "document", entityId: ownerDoc.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: ownerDoc.id, headingPath: null, tokenCount: 4, snippet: "owner", contentText: SCOPE_TOKEN, contentHash: "p107_owner", trustTier: "owner_authored" }],
      );
      const clipChunks = await instance.kernel.searchRag.replaceEntityChunks(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        { entityType: "document", entityId: clipDoc.id },
        [{ entityType: "document", entityId: clipDoc.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: clipDoc.id, headingPath: null, tokenCount: 4, snippet: "clip", contentText: SCOPE_TOKEN, contentHash: "p107_clip", trustTier: "external_clip" }],
      );
      await instance.kernel.searchRag.upsertChunkEmbeddings(DEFAULT_WORKSPACE_ID, [
        { chunkId: ownerChunks[0]!.id, modelKey: "p107-model", dimensions: 2, vector: [1, 0] },
        { chunkId: clipChunks[0]!.id, modelKey: "p107-model", dimensions: 2, vector: [0, 1] },
      ]);
      const vectors = await instance.kernel.searchRag.listEntityChunkVectors(DEFAULT_WORKSPACE_ID, {
        modelKey: "p107-model",
        allowedTrustTiers: narrowedWho.scope.allowedTrustTiers,
      });
      expect(vectors.map((v) => v.entityId)).toContain(ownerDoc.id);
      expect(vectors.map((v) => v.entityId)).not.toContain(clipDoc.id);
    } finally {
      await harness.cleanup();
    }
  }, 60_000);

  test("remaining P1-07 read mouths enforce owner_authored tier for node search, tags and workspace stats", async () => {
    const harness = await startTestServer({ prefix: "inkade-p107-read-gaps-" });
    try {
      const { baseUrl, instance } = harness;
      const owner = createInkadeClient({ baseUrl });
      const ownerDoc = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "P107GAP Owner Outline",
        contentMarkdown: "",
      });
      const clipDoc = await instance.kernel.proseTree.createDocument(
        DEFAULT_WORKSPACE_ID,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "outline",
          title: "P107GAP External Clip",
          sourceUrl: "https://external.example.com/p107-gap",
          contentMarkdown: "",
        },
        { trustTier: "external_clip" },
      );
      const ownerNode = await owner.outlineNodes.create({
        documentId: ownerDoc.id,
        contentMarkdown: "P107GAP owner node",
      });
      const clipNode = await owner.outlineNodes.create({
        documentId: clipDoc.id,
        contentMarkdown: "P107GAP clip node",
      });

      const project = await instance.kernel.work.createProject(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        slug: "p107-gap-project",
        keyPrefix: "P107GAP",
        name: "P107GAP Project",
      });
      await owner.entityTags.attach({
        entityType: "document",
        entityId: ownerDoc.id,
        tagKey: "p107-gap-owner",
      });
      await owner.entityTags.attach({
        entityType: "document",
        entityId: clipDoc.id,
        tagKey: "p107-gap-clip",
      });
      await owner.entityTags.attach({
        entityType: "project",
        entityId: project.id,
        tagKey: "p107-gap-project",
      });
      await owner.entityTags.attach({
        entityType: "document",
        entityId: ownerDoc.id,
        tagKey: "p107-gap-shared",
      });
      await owner.entityTags.attach({
        entityType: "document",
        entityId: clipDoc.id,
        tagKey: "p107-gap-shared",
      });
      await instance.kernel.work.createTask(
        DEFAULT_WORKSPACE_ID,
        { spaceId: DEFAULT_SPACE_IDS.research, title: "P107GAP owner task" },
        { trustTier: "owner_authored" },
      );
      await instance.kernel.work.createTask(
        DEFAULT_WORKSPACE_ID,
        { spaceId: DEFAULT_SPACE_IDS.research, title: "P107GAP ingest task" },
        { trustTier: "external_ingest" },
      );

      const token = await owner.tokens.create({
        name: "p107-read-gaps",
        scope: ownerTierPrincipal().scope,
      });
      const restricted = createInkadeClient({ baseUrl, token: token.rawToken });
      const nodeHits = await restricted.outlineNodes.search("P107GAP", 50);
      const hitNodeIds = nodeHits.map((hit) => hit.node.id);
      expect(hitNodeIds).toContain(ownerNode.id);
      expect(hitNodeIds).not.toContain(clipNode.id);

      const tagRows = await instance.services.tag.listTags(ownerTierPrincipal());
      const scopedKeys = tagRows
        .map((tag) => tag.tagKey)
        .filter((key) => key.startsWith("p107-gap-"));
      expect(scopedKeys).toContain("p107-gap-owner");
      expect(scopedKeys).toContain("p107-gap-project");
      expect(scopedKeys).not.toContain("p107-gap-clip");

      const entityTagRows = await instance.services.tag.listEntityTags(ownerTierPrincipal());
      const gapEntityTagRows = entityTagRows.filter((row) => row.tagKey.startsWith("p107-gap-"));
      expect(gapEntityTagRows.some((row) => row.entityId === ownerDoc.id)).toBe(true);
      expect(gapEntityTagRows.some((row) => row.entityId === project.id)).toBe(true);
      expect(gapEntityTagRows.some((row) => row.entityId === clipDoc.id)).toBe(false);

      expect(
        await instance.kernel.object.countOutOfScopeTaggedEntities(
          DEFAULT_WORKSPACE_ID,
          "p107-gap-shared",
          ["document", "task", "project"],
          { allowedTrustTiers: ["owner_authored"] },
        ),
      ).toBe(1);

      const summary = await instance.services.workspaceStats.getSummary(ownerTierPrincipal());
      expect(summary.openTaskCount).toBe(1);
    } finally {
      await harness.cleanup();
    }
  }, 60_000);

  test("restricted delta immediately tombstones a trust-tier downgrade without an existence oracle", async () => {
    const harness = await startTestServer({ prefix: "inkade-p107-trust-delta-" });
    try {
      const { baseUrl, instance } = harness;
      const owner = createInkadeClient({ baseUrl });
      const downgraded = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "P107DELTA Downgrade",
        contentMarkdown: "P107DELTA body",
      });
      const externalOnly = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "P107DELTA External Only",
        sourceUrl: "https://external.example.com/p107-delta",
        contentMarkdown: "P107DELTA clip body",
      });
      const token = await owner.tokens.create({
        name: "p107-trust-delta",
        scope: ownerTierPrincipal().scope,
      });
      const restricted = createInkadeClient({ baseUrl, token: token.rawToken });
      const baseline = await restricted.sync.pull({
        clientId: "p107-trust-delta",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
      });
      expect(baseline.rebootstrapRequired).not.toBe(true);

      await instance.kernel.proseTree.updateDocument(
        DEFAULT_WORKSPACE_ID,
        downgraded.id,
        {},
        { trustTier: "external_clip" },
      );
      await instance.kernel.proseTree.updateDocument(DEFAULT_WORKSPACE_ID, externalOnly.id, {
        title: "P107DELTA External Only updated",
      });

      const delta = await restricted.sync.pull({
        clientId: "p107-trust-delta",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: baseline.serverCurrentSeq,
        lastSyncEpoch: baseline.syncEpoch,
        lastScopeHash: baseline.scopeHash,
      });
      expect(delta.rebootstrapRequired).not.toBe(true);
      expect(
        delta.entries.some(
          (entry) => entry.entityId === downgraded.id && entry.op === "del",
        ),
      ).toBe(true);
      expect(
        delta.entries.some(
          (entry) => entry.entityId === externalOnly.id && entry.op === "del",
        ),
      ).toBe(false);
    } finally {
      await harness.cleanup();
    }
  }, 60_000);

  test("trust-tier delta fails closed on historical rows without prevTrustTiers", async () => {
    const harness = await startTestServer({ prefix: "inkade-p107-trust-failclosed-" });
    try {
      const { baseUrl, instance } = harness;
      const owner = createInkadeClient({ baseUrl });
      const legacy = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "P107LEGACY Trust Row",
        contentMarkdown: "P107LEGACY body",
      });
      const token = await owner.tokens.create({
        name: "p107-trust-failclosed",
        scope: ownerTierPrincipal().scope,
      });
      const restricted = createInkadeClient({ baseUrl, token: token.rawToken });
      const baseline = await restricted.sync.pull({
        clientId: "p107-trust-failclosed",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
      });
      expect(baseline.rebootstrapRequired).not.toBe(true);

      await instance.kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, legacy.id);
      instance.sqlite
        .query(
          `UPDATE sync_changelog SET prev_trust_tiers_json = NULL WHERE entity_type = 'document' AND entity_id = ?`,
        )
        .run(legacy.id);

      const delta = await restricted.sync.pull({
        clientId: "p107-trust-failclosed",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: baseline.serverCurrentSeq,
        lastSyncEpoch: baseline.syncEpoch,
        lastScopeHash: baseline.scopeHash,
      });
      expect(delta.rebootstrapRequired).toBe(true);
      expect(delta.rebootstrapReason).toBe("seq_pruned");
    } finally {
      await harness.cleanup();
    }
  }, 60_000);

  test("scope-guard enforces unrestricted read check, non-trust pushdown, governance role rank, and bounded summary scans", async () => {
    const unrestrictedToken: Extract<Principal, { kind: "token" }> = {
      kind: "token",
      tokenId: asApiTokenId("tok_unrestricted_read"),
      tokenName: "unrestricted",
      workspaceId: DEFAULT_WORKSPACE_ID,
      actorType: "agent",
      actorId: asApiTokenId("tok_unrestricted_read"),
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    };
    const tagRestrictedToken: Principal = {
      ...unrestrictedToken,
      scope: { ...unrestrictedToken.scope, tagAllowlist: ["work"] },
    };
    expect(hasUnrestrictedEntityReadScope(unrestrictedToken)).toBe(true);
    expect(hasUnrestrictedEntityReadScope(tagRestrictedToken)).toBe(false);

    const spacePushdown = buildEntityScopePushdown(ownerTierPrincipal(), [], "space");
    expect(spacePushdown.filter.allowedTrustTiers).toBeUndefined();
    const docPushdown = buildEntityScopePushdown(ownerTierPrincipal(), [], "document");
    expect(docPushdown.filter.allowedTrustTiers).toEqual(["owner_authored"]);
    const customWildcardPushdown = buildEntityScopePushdown(
      ownerTierPrincipal(),
      [],
      "custom:*",
    );
    expect(customWildcardPushdown.isEmpty).toBe(false);
    expect(customWildcardPushdown.filter.allowedTrustTiers).toEqual(["owner_authored"]);
    const customWildcardToken: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_p107_custom_wildcard"),
      tokenName: "p107-custom-wildcard",
      workspaceId: DEFAULT_WORKSPACE_ID,
      scope: { ...OWNER_SCOPE, allowedEntityTypes: ["custom:*"] },
      actorType: "agent",
      actorId: asApiTokenId("tok_p107_custom_wildcard"),
    };
    expect(buildEntityScopePushdown(customWildcardToken, [], "custom:*").isEmpty).toBe(false);
    expect(buildEntityScopePushdown(customWildcardToken, [], "document").isEmpty).toBe(true);

    let getByIdCalls = 0;
    const emptyMap = await loadDocumentMapByIds(
      {
        getDocumentById: () => {
          getByIdCalls += 1;
          return Promise.resolve(null);
        },
      },
      DEFAULT_WORKSPACE_ID,
      [],
    );
    expect(emptyMap.size).toBe(0);
    expect(getByIdCalls).toBe(0);

    const adminUser: Extract<Principal, { kind: "user" }> = {
      kind: "user",
      userId: asUserId("usr_admin_gov"),
      workspaceId: DEFAULT_WORKSPACE_ID,
      workspaceRole: "admin",
      actorType: "human",
      actorId: asUserId("usr_admin_gov"),
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    };
    const editorUser: Principal = { ...adminUser, workspaceRole: "editor" };
    expect(() => assertPrincipalGovernanceAllowed(adminUser, "manage_tokens")).not.toThrow();
    expect(() => assertPrincipalGovernanceAllowed(editorUser, "manage_tokens")).toThrow(
      /cannot perform governance mutation/,
    );

    const makeSummary = (id: string, overrides?: Partial<DocumentSummary>): DocumentSummary => ({
      id: asDocumentId(id),
      workspaceId: DEFAULT_WORKSPACE_ID,
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: id,
      slug: id,
      icon: null,
      docStatus: null,
      excerpt: "",
      tags: [],
      trustTier: "owner_authored",
      visibility: "user",
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      dailyDate: null,
      version: 1,
      trashedAt: null,
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      triage: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
      ...overrides,
    });
    const fakeDocs: readonly DocumentSummary[] = [
      makeSummary("doc_sg_1"),
      makeSummary("doc_sg_2", { trashedAt: "2026-01-02T00:00:00.000Z" }),
      makeSummary("doc_sg_3", { visibility: "system_hidden" }),
      makeSummary("doc_sg_4"),
    ];
    let truncatedExact = false;
    const fakeListSummaries = (
      _ws: string,
      opts?: { readonly limit?: number | null; readonly cursor?: string },
    ) => {
      let start = 0;
      if (opts?.cursor) {
        const raw = JSON.parse(Buffer.from(opts.cursor, "base64url").toString("utf8")) as {
          readonly key: readonly unknown[];
        };
        const lastId = raw.key[raw.key.length - 1];
        const idx = fakeDocs.findIndex((d) => d.id === lastId);
        start = idx >= 0 ? idx + 1 : fakeDocs.length;
      }
      return Promise.resolve(fakeDocs.slice(start, start + (opts?.limit ?? 10)));
    };
    for await (const _batch of iterateDocumentSummaryBatches(
      { listDocumentSummaries: fakeListSummaries },
      DEFAULT_WORKSPACE_ID,
      {
        batchSize: 2,
        maxDocuments: 4,
        onTruncated: () => {
          truncatedExact = true;
        },
      },
    )) {
      // consume all
    }
    expect(truncatedExact).toBe(false);

    let truncatedShort = false;
    for await (const _batch of iterateDocumentSummaryBatches(
      { listDocumentSummaries: fakeListSummaries },
      DEFAULT_WORKSPACE_ID,
      {
        batchSize: 2,
        maxDocuments: 2,
        onTruncated: () => {
          truncatedShort = true;
        },
      },
    )) {
      // consume bounded
    }
    expect(truncatedShort).toBe(true);

    const harness = await startTestServer({ prefix: "inkade-sg-summaries-" });
    try {
      const { baseUrl, instance } = harness;
      const owner = createInkadeClient({ baseUrl });
      const activeA = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "SG Active A",
        contentMarkdown: "body a",
        tags: ["sg-bound-tag"],
      });
      const activeB = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "SG Active B",
        contentMarkdown: "body b",
        tags: ["sg-bound-tag"],
      });
      const trashed = await owner.documents.create({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "SG Trashed",
        contentMarkdown: "body trashed",
        tags: ["sg-bound-tag"],
      });
      await instance.kernel.proseTree.trashDocument(DEFAULT_WORKSPACE_ID, trashed.id);

      const bounded = await listAuthorizedSummaries(instance.kernel, adminUser, {
        spaceId: DEFAULT_SPACE_IDS.research,
        tag: "sg-bound-tag",
        includeTrashed: false,
        includeSystem: false,
        limit: 1,
      });
      expect(bounded.documents).toHaveLength(1);
      expect([activeA.id, activeB.id]).toContain(bounded.documents[0]!.id);
      const allActive = await listAuthorizedSummaries(instance.kernel, adminUser, {
        spaceId: DEFAULT_SPACE_IDS.research,
        tag: "sg-bound-tag",
        includeTrashed: false,
        includeSystem: false,
      });
      expect(allActive.documents.map((d) => d.id).sort()).toEqual([activeA.id, activeB.id].sort());
      expect(allActive.documents.map((d) => d.id)).not.toContain(trashed.id);
    } finally {
      await harness.cleanup();
    }
  });
});
