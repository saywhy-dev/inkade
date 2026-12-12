import { afterEach, describe, expect, test } from "bun:test";
import { createInkadeClient } from "@inkade/sdk";
import { computeScopeHash, createClientDeterministicId, ID_PREFIXES, type TokenScope } from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { cleanupAllTestServers, connectMcpClient, callMcpToolJson, startTestServer } from "../test/harness.ts";
import { isEventVisibleToScope } from "../realtime/scope-filter.ts";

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
  test("create/update reject unknown authorization keys and empty trust-tier allowlists with 400 VALIDATION_ERROR", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-p107-http-strict-" });
    const owner = createInkadeClient({ baseUrl });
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
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");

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
        minProtocolVersion: 2,
        maxProtocolVersion: 2,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        maxBytes: 16 * 1024,
      });
      const narrowPull = await restricted.sync.pull({
        clientId: "p107-narrow",
        minProtocolVersion: 2,
        maxProtocolVersion: 2,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        maxBytes: 16 * 1024,
      });
      expect(widePull.hasMore, "wide bootstrap must paginate to exercise the stale cursor").toBe(true);
      expect(widePull.nextCursor).toBeTruthy();
      expect(narrowPull.scopeHash).not.toBe(widePull.scopeHash);
      expect(narrowPull.scopeHash).toBe(computeScopeHash(narrowedWho.scope));
      const narrowIds = visibleIds(narrowPull.entries);
      expect(narrowIds).not.toContain(clipDoc.id);

      // Old wide-scope cursor + lastScopeHash must not carry the clip entity into the narrow scope.
      const staleCursorPull = await restricted.sync.pull({
        clientId: "p107-wide",
        minProtocolVersion: 2,
        maxProtocolVersion: 2,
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
              kind: "document.create",
              entityId: pushDocId,
              input: {
                spaceId: DEFAULT_SPACE_IDS.research,
                kind: "clip",
                title: "P107 Push Clip",
                sourceUrl: "https://external.example.com/p107-push",
                contentMarkdown: `${SCOPE_TOKEN} push`,
              },
            },
          },
        ],
      });
      expect(pushResult.results[0]?.status).not.toBe("applied");
      expect(
        await instance.repos.document.getDocumentById(DEFAULT_WORKSPACE_ID, pushDocId),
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
      const ftsOwner = await instance.repos.searchFts.searchFts(DEFAULT_WORKSPACE_ID, SCOPE_TOKEN, {
        allowedTrustTiers: ["owner_authored"],
        limit: 100,
      });
      const ftsClip = await instance.repos.searchFts.searchFts(DEFAULT_WORKSPACE_ID, SCOPE_TOKEN, {
        allowedTrustTiers: ["external_clip"],
        limit: 100,
      });
      expect(ftsOwner.map((h) => h.entityId)).toContain(ownerDoc.id);
      expect(ftsOwner.map((h) => h.entityId)).not.toContain(clipDoc.id);
      expect(ftsClip.map((h) => h.entityId)).toContain(clipDoc.id);
      expect(ftsClip.map((h) => h.entityId)).not.toContain(ownerDoc.id);

      // 6. entity_chunks vector retrieval SQL pushdown
      const ownerChunks = await instance.repos.ragIndex.replaceEntityChunks(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        { entityType: "document", entityId: ownerDoc.id },
        [{ entityType: "document", entityId: ownerDoc.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: ownerDoc.id, headingPath: null, tokenCount: 4, snippet: "owner", contentText: SCOPE_TOKEN, contentHash: "p107_owner", trustTier: "owner_authored" }],
      );
      const clipChunks = await instance.repos.ragIndex.replaceEntityChunks(
        DEFAULT_WORKSPACE_ID,
        DEFAULT_SPACE_IDS.research,
        { entityType: "document", entityId: clipDoc.id },
        [{ entityType: "document", entityId: clipDoc.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: clipDoc.id, headingPath: null, tokenCount: 4, snippet: "clip", contentText: SCOPE_TOKEN, contentHash: "p107_clip", trustTier: "external_clip" }],
      );
      await instance.repos.ragIndex.upsertChunkEmbeddings(DEFAULT_WORKSPACE_ID, [
        { chunkId: ownerChunks[0]!.id, modelKey: "p107-model", dimensions: 2, vector: [1, 0] },
        { chunkId: clipChunks[0]!.id, modelKey: "p107-model", dimensions: 2, vector: [0, 1] },
      ]);
      const vectors = await instance.repos.ragIndex.listEntityChunkVectors(DEFAULT_WORKSPACE_ID, {
        modelKey: "p107-model",
        allowedTrustTiers: narrowedWho.scope.allowedTrustTiers,
      });
      expect(vectors.map((v) => v.entityId)).toContain(ownerDoc.id);
      expect(vectors.map((v) => v.entityId)).not.toContain(clipDoc.id);
    } finally {
      await harness.cleanup();
    }
  }, 60_000);
});
