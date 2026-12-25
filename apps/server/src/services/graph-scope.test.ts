import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

describe("graph edge evidence and scope projection", () => {
  test("document graph exposes directional quotes, authorized semantic edges, and never leaks hidden evidence", async () => {
    const { baseUrl, instance } = await startTestServer();
    const adminSdk = createInkadeClient({ baseUrl });
    const similarBody =
      "Distributed consensus raft state machine replication log entries safety proof pipeline.";

    const center = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Graph Center Evidence",
      contentMarkdown: `# Center\n\n${similarBody}`,
      tags: ["graph"],
    });
    const explicitTarget = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Explicit Target",
      contentMarkdown: `# Target\n\n${similarBody}`,
      tags: ["graph"],
    });
    const semanticPeer = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Semantic Peer",
      contentMarkdown: `# Peer\n\n${similarBody}`,
      tags: ["graph"],
    });
    const incomingSource = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Incoming Source",
      contentMarkdown: "# Source\n\nUnrelated short body.",
      tags: ["graph"],
    });
    const hiddenDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Hidden Inbox Secret",
      contentMarkdown: `# Hidden\n\n${similarBody}`,
      tags: ["secret"],
    });

    await adminSdk.links.create({
      srcType: "document",
      srcId: center.id,
      dstType: "document",
      dstId: explicitTarget.id,
      relationKind: "wikilink",
      anchor: { quote: "Quoted center evidence" },
    });
    await adminSdk.links.create({
      srcType: "document",
      srcId: incomingSource.id,
      dstType: "document",
      dstId: center.id,
      relationKind: "relates_to",
      anchor: { quote: "Quoted incoming evidence" },
    });
    await adminSdk.links.create({
      srcType: "document",
      srcId: hiddenDoc.id,
      dstType: "document",
      dstId: center.id,
      relationKind: "relates_to",
      anchor: { quote: "Hidden secret quote never leaks" },
    });

    for (const docId of [center.id, explicitTarget.id, semanticPeer.id, hiddenDoc.id]) {
      const full = await instance.kernel.proseTree.getDocumentById(DEFAULT_WORKSPACE_ID, docId);
      expect(full).not.toBeNull();
      if (full) await instance.services.semanticSearch.indexDocument(full);
    }

    const adminGraph = await adminSdk.documents.graph(center.id, 1);
    const linkOut = adminGraph.edges.find(
      (edge) =>
        edge.sourceDocumentId === center.id &&
        edge.targetDocumentId === explicitTarget.id &&
        edge.kind === "link",
    );
    expect(linkOut).toMatchObject({
      kind: "link",
      relationKind: "wikilink",
      direction: "out",
      evidenceQuote: "Quoted center evidence",
      anchorText: "Quoted center evidence",
    });
    const linkIn = adminGraph.edges.find(
      (edge) =>
        edge.sourceDocumentId === incomingSource.id &&
        edge.targetDocumentId === center.id &&
        edge.kind === "link",
    );
    expect(linkIn).toMatchObject({
      kind: "link",
      relationKind: "relates_to",
      direction: "in",
      evidenceQuote: "Quoted incoming evidence",
    });
    const semanticEdge = adminGraph.edges.find(
      (edge) =>
        edge.kind === "semantic" &&
        edge.sourceDocumentId === center.id &&
        edge.targetDocumentId === semanticPeer.id,
    );
    expect(semanticEdge).toBeDefined();
    expect(semanticEdge?.direction).toBe("out");
    expect(semanticEdge?.evidenceQuote).toBeNull();
    expect(semanticEdge?.kind === "semantic" ? semanticEdge.weight : 0).toBeGreaterThanOrEqual(0.3);
    expect(
      adminGraph.edges.some(
        (edge) => edge.kind === "semantic" && edge.targetDocumentId === explicitTarget.id,
      ),
    ).toBe(false);
    expect(adminGraph.nodes.some((node) => node.id === hiddenDoc.id)).toBe(true);

    // Workspace graph explicit edges also carry visible anchor/quote evidence.
    const workspaceGraph = await adminSdk.workspace.graph({
      includeSemantic: false,
      includeIsolated: true,
    });
    const workspaceLink = workspaceGraph.edges.find(
      (edge) =>
        edge.kind === "explicit" &&
        edge.source === center.id &&
        edge.target === explicitTarget.id,
    );
    expect(workspaceLink?.evidenceQuote).toBe("Quoted center evidence");
    expect(workspaceLink?.anchorText).toBe("Quoted center evidence");

    // Scoped research token must never see the hidden inbox doc, its explicit edge, or any quote.
    const scopedToken = await adminSdk.tokens.create({
      name: "graph-evidence-research-scope",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: scopedToken.rawToken });
    const scopedDocGraph = await scopedSdk.documents.graph(center.id, 1);
    expect(scopedDocGraph.nodes.some((node) => node.id === hiddenDoc.id)).toBe(false);
    expect(
      scopedDocGraph.edges.some(
        (edge) =>
          edge.sourceDocumentId === hiddenDoc.id || edge.targetDocumentId === hiddenDoc.id,
      ),
    ).toBe(false);
    const scopedDocGraphJson = JSON.stringify(scopedDocGraph);
    expect(scopedDocGraphJson).not.toContain("Hidden Inbox Secret");
    expect(scopedDocGraphJson).not.toContain("Hidden secret quote never leaks");

    const scopedWorkspaceGraph = await scopedSdk.workspace.graph({
      includeSemantic: false,
      includeIsolated: true,
    });
    const scopedWorkspaceJson = JSON.stringify(scopedWorkspaceGraph);
    expect(scopedWorkspaceGraph.nodes.some((node) => node.id === hiddenDoc.id)).toBe(false);
    expect(scopedWorkspaceJson).not.toContain("Hidden secret quote never leaks");
  });

  test("workspace graph result cache isolates distinct TokenScopes on the same workspace snapshot", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-graph-scope-cache-",
    });
    const owner = makeOwnerPrincipal();
    const researchDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Research Scoped Node",
      contentMarkdown: "# Research",
      tags: ["graph-cache-scope"],
    });
    const inboxDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Inbox Scoped Node",
      contentMarkdown: "# Inbox",
      tags: ["graph-cache-scope"],
    });
    const query = { includeSemantic: false, includeIsolated: true } as const;

    const researchScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["graph-cache-scope"],
      allowedEntityTypes: ["document"],
      allowedTrustTiers: ["owner_authored"],
    });
    const inboxScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      tagAllowlist: ["graph-cache-scope"],
      allowedEntityTypes: ["document"],
      allowedTrustTiers: ["owner_authored"],
    });

    const researchGraph = await instance.services.graph.getWorkspaceGraph(researchScope, query);
    const researchIds = researchGraph.nodes.map((node) => node.id);
    expect(researchIds).toContain(researchDoc.id);
    expect(researchIds).not.toContain(inboxDoc.id);

    const inboxGraph = await instance.services.graph.getWorkspaceGraph(inboxScope, query);
    const inboxIds = inboxGraph.nodes.map((node) => node.id);
    expect(inboxIds).toContain(inboxDoc.id);
    expect(inboxIds).not.toContain(researchDoc.id);

    // Same space/query but narrower tag / entity-type / trust-tier allowlists must not alias.
    const wrongTagScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["some-other-tag"],
      allowedEntityTypes: ["document"],
      allowedTrustTiers: ["owner_authored"],
    });
    const taskOnlyScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["graph-cache-scope"],
      allowedEntityTypes: ["task"],
      allowedTrustTiers: ["owner_authored"],
    });
    const wrongTrustScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["graph-cache-scope"],
      allowedEntityTypes: ["document"],
      allowedTrustTiers: ["agent_authored"],
    });

    const wrongTagGraph = await instance.services.graph.getWorkspaceGraph(wrongTagScope, query);
    expect(wrongTagGraph.nodes.some((node) => node.id === researchDoc.id)).toBe(false);
    const taskOnlyGraph = await instance.services.graph.getWorkspaceGraph(taskOnlyScope, query);
    expect(taskOnlyGraph.nodes.some((node) => node.id === researchDoc.id)).toBe(false);
    const wrongTrustGraph = await instance.services.graph.getWorkspaceGraph(wrongTrustScope, query);
    expect(wrongTrustGraph.nodes.some((node) => node.id === researchDoc.id)).toBe(false);

    // Re-reading the original scope must return its own graph, never another scope's cached result.
    const researchAgain = await instance.services.graph.getWorkspaceGraph(researchScope, query);
    expect(researchAgain.nodes.map((node) => node.id)).toEqual(researchIds);
  });

  test("workspace graph cache invalidates immediately after new documents and links are written", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-graph-write-visible-",
    });
    const owner = makeOwnerPrincipal();
    const docA = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Graph Write Source",
      contentMarkdown: "# Source",
    });
    const docB = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Graph Write Target",
      contentMarkdown: "# Target",
    });
    const query = { includeSemantic: false, includeIsolated: true } as const;

    const beforeLink = await instance.services.graph.getWorkspaceGraph(owner, query);
    expect(beforeLink.nodes.some((node) => node.id === docA.id)).toBe(true);
    expect(beforeLink.nodes.some((node) => node.id === docB.id)).toBe(true);
    expect(
      beforeLink.edges.some((edge) => edge.source === docA.id && edge.target === docB.id),
    ).toBe(false);

    await instance.services.entityLink.createLink(owner, {
      srcType: "document",
      srcId: docA.id,
      dstType: "document",
      dstId: docB.id,
      relationKind: "relates_to",
    });

    const afterLink = await instance.services.graph.getWorkspaceGraph(owner, query);
    expect(
      afterLink.edges.some(
        (edge) =>
          edge.kind === "explicit" && edge.source === docA.id && edge.target === docB.id,
      ),
    ).toBe(true);

    const newDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Graph Write New Node",
      contentMarkdown: "# New",
    });
    const afterDoc = await instance.services.graph.getWorkspaceGraph(owner, query);
    expect(afterDoc.nodes.some((node) => node.id === newDoc.id)).toBe(true);
  });

  test("workspace graph cache never returns phantom nodes from a rolled-back transaction", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-graph-rollback-",
    });
    const owner = makeOwnerPrincipal();
    const query = { includeSemantic: false, includeIsolated: true } as const;
    const baseline = await instance.services.graph.getWorkspaceGraph(owner, query);
    expect(baseline.nodes.some((node) => node.title === "Rolled Back Phantom")).toBe(false);

    let phantomId: string | null = null;
    let rollbackError: unknown = null;
    try {
      await instance.kernel.withTx(async () => {
        const phantom = await instance.kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Rolled Back Phantom",
          contentMarkdown: "# Phantom",
        });
        phantomId = phantom.id;
        const inTxGraph = await instance.services.graph.getWorkspaceGraph(owner, query);
        expect(inTxGraph.nodes.some((node) => node.id === phantom.id)).toBe(true);
        throw new Error("force rollback");
      });
    } catch (err) {
      rollbackError = err;
    }
    expect(phantomId).not.toBeNull();
    expect(rollbackError).toBeInstanceOf(Error);
    expect((rollbackError as Error).message).toContain("force rollback");

    const afterRollback = await instance.services.graph.getWorkspaceGraph(owner, query);
    expect(afterRollback.nodes.some((node) => node.id === phantomId)).toBe(false);
    expect(afterRollback.nodes.some((node) => node.title === "Rolled Back Phantom")).toBe(false);
  });

  test("merges duplicate explicit wikilink edges between the same pair into a single weighted edge (C-P1-33)", async () => {
    const { instance } = await createTestApp({
      inMemory: true,
      prefix: "inkade-graph-dup-wikilink-",
    });
    const owner = makeOwnerPrincipal();
    const target = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Dup Target",
      contentMarkdown: "# Dup Target",
    });
    const source = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Dup Source",
      contentMarkdown: "First [[Dup Target]] mention.\n\nSecond [[Dup Target]] mention.",
    });

    const graph = await instance.services.graph.getWorkspaceGraph(owner, {
      includeSemantic: false,
      includeIsolated: true,
    });
    const matchingEdges = graph.edges.filter(
      (edge) =>
        edge.kind === "explicit" &&
        edge.source === source.id &&
        edge.target === target.id &&
        edge.relationKind === "wikilink",
    );
    expect(matchingEdges).toHaveLength(1);
    expect(matchingEdges[0]!.weight).toBeGreaterThanOrEqual(2);
  });
});
