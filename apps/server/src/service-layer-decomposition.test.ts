import { afterEach, describe, expect, test } from "bun:test";
import { evaluateScopeAccess } from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
} from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  expectInkadeError,
  startTestServer,
} from "./test/harness.ts";

describe("Phase 2 refactor verification suite", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    await cleanupAllTestServers();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  const startTestApp = () =>
    startTestServer({
      prefix: "inkade-phase2-",
      localAutoAuth: true,
    });

  test("SQL scope pushdown + DocumentSummary matches evaluateScopeAccess across >1,000 docs and omits body fields", async () => {
    const { instance, baseUrl } = await startTestApp();
    const adminSdk = createInkadeClient({ baseUrl });

    const parentSpace = await adminSdk.spaces.create({
      name: "Parent Knowledge",
      slug: "parent-knowledge",
      defaultKind: "article",
    });
    const childSpace = await adminSdk.spaces.create({
      name: "Nested Child Space",
      slug: "nested-child-space",
      parentId: parentSpace.id,
      defaultKind: "article",
    });
    const excludedSpace = await adminSdk.spaces.create({
      name: "Excluded Vault",
      slug: "excluded-vault",
      defaultKind: "article",
    });

    // Seed 1,080 documents in a single transaction:
    // - 1,030 articles inside parentSpace/childSpace with tag "target"
    // - 25 tasks inside childSpace with tag "target" (must be excluded by allowedEntityTypes)
    // - 25 articles inside parentSpace without "target" tag (must be excluded by tagAllowlist)
    // - 20 articles inside excludedSpace with tag "target" (must be excluded by spaceIds)
    await instance.kernel.tx.runInTx(async () => {
      for (let i = 0; i < 1030; i++) {
        const targetSpaceId = i % 2 === 0 ? parentSpace.id : childSpace.id;
        await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: targetSpaceId,
          kind: "article",
          title: `Scoped Article ${String(i).padStart(4, "0")}`,
          contentMarkdown: `# Scoped Article ${i}\n\nSecret body text ${i}`,
          tags: ["target"],
          pinned: false,
        });
      }
      for (let i = 0; i < 25; i++) {
        await instance.kernel.work.createTask(DEFAULT_WORKSPACE_ID, {
          spaceId: childSpace.id,
          title: `Wrong Entity Type Task ${i}`,
          tags: ["target"],
          parseQuickSyntax: false,
        });
        await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: parentSpace.id,
          kind: "article",
          title: `Wrong Tag Article ${i}`,
          contentMarkdown: "Untagged body",
          tags: ["other"],
          pinned: false,
        });
      }
      for (let i = 0; i < 20; i++) {
        await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: excludedSpace.id,
          kind: "article",
          title: `Excluded Space Article ${i}`,
          contentMarkdown: "Outside space",
          tags: ["target"],
          pinned: false,
        });
      }
    });

    const { rawToken } = await adminSdk.tokens.create({
      name: "pushdown-reader",
      scope: {
        permission: "read",
        spaceIds: [parentSpace.id],
        includeDescendants: true,
        allowedEntityTypes: ["document"],
        tagAllowlist: ["target"],
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });

    // Raw REST check to assert DocumentSummary strips contentMarkdown / contentText
    const rawRes = await fetch(`${baseUrl}/api/v1/documents?limit=25`, {
      headers: { Authorization: `Bearer ${rawToken}` },
    });
    expect(rawRes.status).toBe(200);
    const rawJson = (await rawRes.json()) as {
      readonly documents: ReadonlyArray<Record<string, unknown>>;
    };
    expect(rawJson.documents.length).toBe(25);
    const firstRaw = rawJson.documents[0]!;
    expect("contentMarkdown" in firstRaw).toBe(false);
    expect("contentText" in firstRaw).toBe(false);
    expect(typeof firstRaw.excerpt).toBe("string");

    // True SQL keyset cursor pagination beyond 1,000 docs (500 + 500 + 30 = 1,030 matching docs)
    const page1 = await scopedSdk.documents.listPage({ limit: 500 });
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe("string");
    const page2 = await scopedSdk.documents.listPage({
      limit: 500,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.hasMore).toBe(true);
    expect(typeof page2.nextCursor).toBe("string");
    const page3 = await scopedSdk.documents.listPage({
      limit: 500,
      cursor: page2.nextCursor ?? undefined,
    });
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();
    expect(page1.documents.length).toBe(500);
    expect(page2.documents.length).toBe(500);
    expect(page3.documents.length).toBe(30);

    const fetchedIds = [...page1.documents, ...page2.documents, ...page3.documents].map((d) => d.id);
    const uniqueFetchedIds = new Set(fetchedIds);
    expect(uniqueFetchedIds.size).toBe(1030);

    // Brute-force equivalence check against core evaluateScopeAccess
    const allDocs = await instance.kernel.proseTree.listDocumentSummaries(DEFAULT_WORKSPACE_ID, {
      includeTrashed: false,
      limit: null,
    });
    const allSpaces = await instance.kernel.workspaceAuth.listSpaces(DEFAULT_WORKSPACE_ID, {
      includeArchived: true,
    });
    const expectedIds = new Set(
      allDocs
        .filter(
          (d) =>
            evaluateScopeAccess(
              {
                permission: "read",
                spaceIds: [parentSpace.id],
                includeDescendants: true,
                allowedEntityTypes: ["document"],
                tagAllowlist: ["target"],
                denyHardDelete: true,
              },
              "read",
              { entityType: "document", spaceId: d.spaceId, tags: d.tags },
              allSpaces,
            ).allowed,
        )
        .map((d) => d.id),
    );
    expect(uniqueFetchedIds).toEqual(expectedIds);
  });

  test("OutlineService & DocumentService transactional workflows rollback atomically and preserve idempotent rollover & syncBacklinks", async () => {
    const { instance, baseUrl } = await startTestApp();
    const sdk = createInkadeClient({ baseUrl });

    const target = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Original Concept",
      contentMarkdown: "# Original Concept\n\nBody.",
      tags: [],
    });
    const articleSource = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Linking Article",
      contentMarkdown: "See [[Original Concept]] for details.",
      tags: [],
    });
    const outlineDoc = await sdk.documents.getDaily("2026-11-22");
    const outlineNext = await sdk.documents.getDaily("2026-11-23");

    const openTask = await sdk.outlineNodes.create({
      documentId: outlineDoc.document.id,
      contentMarkdown: "Follow up [[Original Concept]]",
      checked: false,
    });
    const doneTask = await sdk.outlineNodes.create({
      documentId: outlineDoc.document.id,
      contentMarkdown: "Finished item",
      checked: true,
    });
    expect(doneTask.checked).toBe(true);

    // syncBacklinks rewrites both article source & outline node inside single tx
    const renamed = await sdk.documents.update(target.id, {
      title: "Renamed Concept",
      syncBacklinks: true,
    });
    expect(renamed.title).toBe("Renamed Concept");

    const refreshedArticle = await sdk.documents.get(articleSource.id);
    expect(refreshedArticle.contentMarkdown).toContain("[[Renamed Concept]]");
    const refreshedNodes = await sdk.outlineNodes.list(outlineDoc.document.id);
    const updatedOutlineTask = refreshedNodes.find((n) => n.id === openTask.id);
    expect(updatedOutlineTask?.contentMarkdown).toContain("[[Renamed Concept]]");

    // Idempotent rollover
    const rolled1 = await sdk.outlineNodes.rollover(outlineDoc.document.id, outlineNext.document.id);
    expect(rolled1.length).toBe(1);
    expect(rolled1[0]?.contentMarkdown).toContain("[[Renamed Concept]]");
    const rolled2 = await sdk.outlineNodes.rollover(outlineDoc.document.id, outlineNext.document.id);
    expect(rolled2.length).toBe(0);

    // Atomic tx rollback on batchMutate failure (step 2 deletes missing node after step 1 creates)
    const beforeCount = (await sdk.outlineNodes.list(outlineDoc.document.id)).length;
    await expectInkadeError(
      sdk.outlineNodes.batch({
        documentId: outlineDoc.document.id,
        operations: [
          { op: "create", contentMarkdown: "Should roll back [[Ghost Target]]", checked: false },
          { op: "delete", nodeId: "nod_nonexistent" as never },
        ],
      }),
      { status: 404, code: "NOT_FOUND" },
    );

    const afterCount = (await sdk.outlineNodes.list(outlineDoc.document.id)).length;
    expect(afterCount).toBe(beforeCount);

    // Restore outline revision snapshot works cleanly via OutlineService
    const revList = await sdk.documents.listRevisions(outlineDoc.document.id);
    expect(revList.length).toBeGreaterThanOrEqual(2);
    const oldestVersion = revList[revList.length - 1]!.version;
    await sdk.documents.restoreRevision(outlineDoc.document.id, oldestVersion);
    const nodesAfterRestore = await sdk.outlineNodes.list(outlineDoc.document.id);
    expect(nodesAfterRestore.length).toBe(0);

    // Clean FTS check confirms no orphaned "Should roll back" entries remain
    const ftsHits = await instance.kernel.searchRag.searchFts(
      DEFAULT_WORKSPACE_ID,
      "Ghost Target",
    );
    expect(ftsHits.length).toBe(0);
  });

  test("token scope hot-reload & revocation take effect immediately on mutations", async () => {
    const { baseUrl } = await startTestApp();
    const adminSdk = createInkadeClient({ baseUrl });

    // Live server token hot-reload + revocation invalidation (must take effect immediately)
    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cache Hot Reload Doc",
      contentMarkdown: "Hello",
      tags: [],
    });

    const { token, rawToken } = await adminSdk.tokens.create({
      name: "hot-reload-token",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
      },
    });
    const tokenSdk = createInkadeClient({ baseUrl, token: rawToken });

    // Verify fresh token scope DB lookup rejects forbidden access right away
    await expectInkadeError(tokenSdk.documents.get(doc.id), {
      status: 404,
      code: "NOT_FOUND",
    });

    // Expand token scope to Research -> immediate invalidation allows access right away
    await adminSdk.tokens.update(token.id, {
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
      },
    });
    const fetched = await tokenSdk.documents.get(doc.id);
    expect(fetched.id).toBe(doc.id);

    // Revoke token -> immediate invalidation rejects right away with 401
    await adminSdk.tokens.revoke(token.id);
    await expectInkadeError(tokenSdk.documents.get(doc.id), {
      status: 401,
    });
  });

  test("blocks control-plane property and frontmatter tampering on visibility and trustTier", async () => {
    const { instance, baseUrl } = await startTestApp();
    const adminSdk = createInkadeClient({ baseUrl });

    const { rawToken } = await adminSdk.tokens.create({
      name: "control-plane-agent-token",
      scope: {
        permission: "write",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const agentSdk = createInkadeClient({ baseUrl, token: rawToken });

    const created = await agentSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Untrusted Agent Note",
      contentMarkdown:
        "---\nvisibility: system_hidden\ntrustTier: owner_authored\nsystemRole: daily\ntopic: design\n---\nBody text",
      tags: [],
      properties: {
        systemRole: "daily",
        visibility: "system_hidden",
        trustTier: "owner_authored",
        trust_tier: "owner_authored",
        topic: "design",
      },
    });

    const dbCreated = await instance.kernel.proseTree.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      created.id,
    );
    expect(dbCreated?.visibility).toBe("user");
    expect(dbCreated?.trustTier).toBe("agent_authored");
    expect(dbCreated?.properties).toEqual({ topic: "design" });

    await agentSdk.documents.update(created.id, {
      contentMarkdown: "---\nvisibility: system_hidden\ntrust_tier: owner_authored\n---\nUpdated",
      properties: {
        systemRole: "system_hidden",
        visibility: "system_hidden",
        trustTier: "owner_authored",
        trust_tier: "owner_authored",
        custom: "ok",
      },
    });

    const dbUpdated = await instance.kernel.proseTree.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      created.id,
    );
    expect(dbUpdated?.visibility).toBe("user");
    expect(dbUpdated?.trustTier).toBe("agent_authored");
    expect(dbUpdated?.properties).toEqual({ custom: "ok" });

    const clipDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Clipped Spec",
      contentMarkdown: "Clipped content",
      sourceUrl: "https://example.com/spec",
      tags: [],
      properties: {
        visibility: "system_hidden",
        trustTier: "owner_authored",
      },
    });

    const dbClip = await instance.kernel.proseTree.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      clipDoc.id,
    );
    expect(dbClip?.visibility).toBe("user");
    expect(dbClip?.trustTier).toBe("external_clip");
    expect(dbClip?.properties).toBeNull();
  });

  test("GraphService.getWorkspaceGraph produces semantic edges strictly from chunk_embeddings", async () => {
    const { instance, baseUrl } = await startTestApp();
    const adminSdk = createInkadeClient({ baseUrl });

    const docA = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Raft Consensus Log",
      contentMarkdown: "Distributed consensus raft state machine replication log entries.",
      tags: [],
    });
    const docB = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Raft Consensus Safety",
      contentMarkdown: "Distributed consensus raft state machine replication safety proof.",
      tags: [],
    });

    const [fullA, fullB] = await Promise.all([
      instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, docA.id),
      instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, docB.id),
    ]);
    expect(fullA).not.toBeNull();
    expect(fullB).not.toBeNull();

    await instance.services.semanticSearch.indexDocument(fullA!);
    await instance.services.semanticSearch.indexDocument(fullB!);

    const chunkVectors = await instance.kernel.searchRag.listEntityChunkVectors(
      DEFAULT_WORKSPACE_ID,
      { entityTypes: ["document"], entityIds: [docA.id, docB.id] },
    );
    expect(new Set(chunkVectors.map((v) => v.entityId))).toEqual(new Set([docA.id, docB.id]));

    const graph = await adminSdk.workspace.graph({
      includeSemantic: true,
      semanticThreshold: 0.2,
    });
    expect(
      graph.edges.some(
        (e) =>
          e.kind === "semantic" &&
          ((e.source === docA.id && e.target === docB.id) ||
            (e.source === docB.id && e.target === docA.id)),
      ),
    ).toBe(true);
  });
});
