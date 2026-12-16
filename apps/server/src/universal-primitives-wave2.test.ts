import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, InkadeApiError } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("Wave 2 — G2B Global EntityComments Feed, G4 Contextual Related & G5A Transparent ContextPack", () => {
  test("G2B: GET /api/v1/comments filters by space/tag/color/status/query and enforces SQL Scope Pushdown", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-wave2-g2b-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const researchDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "SQLite Storage Notes",
      contentMarkdown: "# Storage\n\nWAL checkpoint tuning prevents write stalls.\n",
      tags: ["sqlite", "perf"],
    });
    const inboxDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Private Inbox Clip",
      contentMarkdown: "# Private\n\nSecret inbox highlight quote.\n",
      tags: ["private"],
    });
    const trashedDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Old Draft",
      contentMarkdown: "# Old\n\nObsolete highlight.\n",
    });

    const cmtResearch = await sdk.comments.create({
      targetType: "document",
      targetId: researchDoc.id,
      anchorKind: "text_quote",
      anchor: { quote: "WAL checkpoint tuning prevents write stalls." },
      color: "emerald",
      bodyMarkdown: "Benchmark under 1000 concurrent ops",
    });
    await sdk.comments.create({
      targetType: "document",
      targetId: inboxDoc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Secret inbox comment quote." },
      color: "rose",
      bodyMarkdown: "Confidential",
    });
    await sdk.comments.create({
      targetType: "document",
      targetId: trashedDoc.id,
      anchorKind: "text_quote",
      anchor: { quote: "Obsolete comment." },
      color: "amber",
      bodyMarkdown: "Trashed quote",
    });
    await sdk.documents.trash(trashedDoc.id);

    // Owner sees non-trashed comments across spaces, excludes trashed doc comments
    const allFeed = await sdk.comments.listPage({});
    expect(allFeed.total).toBe(2);
    expect(allFeed.comments.some((c) => c.targetId === trashedDoc.id)).toBe(false);

    // Filter by color + tag + query
    const filtered = await sdk.comments.listPage({
      color: "emerald",
      tag: "sqlite",
      query: "checkpoint",
    });
    expect(filtered.total).toBe(1);
    expect(filtered.comments[0]?.id).toBe(cmtResearch.id);
    expect(filtered.comments[0]?.targetId).toBe(researchDoc.id);
    expect(filtered.comments[0]?.targetTitle).toBe("SQLite Storage Notes");

    // Scoped token restricted to research space never sees inbox comment & fails closed on inbox spaceId
    const tokenRes = await sdk.tokens.create({
      name: "research-only",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: tokenRes.rawToken });
    const scopedFeed = await scopedSdk.comments.listPage({});
    expect(scopedFeed.total).toBe(1);
    expect(scopedFeed.comments[0]?.id).toBe(cmtResearch.id);

    let forbiddenErr: unknown = null;
    try {
      await scopedSdk.comments.listPage({ spaceId: DEFAULT_SPACE_IDS.inbox });
    } catch (err) {
      forbiddenErr = err;
    }
    expect(forbiddenErr).toBeInstanceOf(InkadeApiError);
    expect((forbiddenErr as InkadeApiError).status).toBe(404);
  });

  test("G4: POST /api/v1/search/contextual-related returns <=3 grounded hits excluding current/linked docs and out-of-scope spaces", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-wave2-g4-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const docCurrent = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Current Draft",
      contentMarkdown: "# Draft\n\nEvaluating distributed consensus latency.\n",
    });
    const docLinked = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Already Linked Consensus Note",
      contentMarkdown: "# Raft\n\nDistributed consensus quorum latency analysis.\n",
    });
    const docRelated = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Paxos Latency Benchmark",
      contentMarkdown: "# Paxos\n\nDistributed consensus round-trip latency benchmarks across regions.\n",
    });
    await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Private Consensus Memo",
      contentMarkdown: "# Private\n\nDistributed consensus secret latency numbers.\n",
    });

    await sdk.search.reindex();

    const res = await sdk.search.contextualRelated({
      text: "Writing about distributed consensus latency benchmarks across regions.",
      excludeDocumentId: docCurrent.id,
      excludeLinkedIds: [docLinked.id],
      limit: 3,
      minScore: 0.01,
    });
    expect(res.hits.length).toBeGreaterThanOrEqual(1);
    expect(res.hits.length).toBeLessThanOrEqual(3);
    expect(res.hits.some((h) => h.documentId === docCurrent.id)).toBe(false);
    expect(res.hits.some((h) => h.documentId === docLinked.id)).toBe(false);
    expect(res.hits.some((h) => h.documentId === docRelated.id)).toBe(true);

    // Token restricted to research space never receives Private Inbox memo
    const tokenRes = await sdk.tokens.create({
      name: "research-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: tokenRes.rawToken });
    const scopedRes = await scopedSdk.search.contextualRelated({
      text: "Distributed consensus secret latency numbers",
      excludeDocumentId: docCurrent.id,
      minScore: 0.01,
    });
    expect(scopedRes.hits.every((h) => h.spaceId === DEFAULT_SPACE_IDS.research)).toBe(true);
  });

  test("G5A: ContextPack renders transparent per-doc breakdown with summaryOnlyDocIds, excludedDocIds, and budget truncation", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-wave2-g5a-",
      localAutoAuth: true,
    });
    const sdk = createInkadeClient({ baseUrl });

    const docFull = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Full Core Spec",
      contentMarkdown: "# Core Spec\n\nAlways include full architectural spec.\n",
    });
    const docSummary = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Long Reference Paper",
      contentMarkdown: `# Paper\n\nShort abstract.\n\n${"Very verbose appendix paragraph. ".repeat(120)}\n`,
    });
    const docExcluded = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Scratchpad Noise",
      contentMarkdown: "# Noise\n\nShould never appear in rendered pack.\n",
    });

    await sdk.comments.create({
      targetType: "document",
      targetId: docSummary.id,
      anchorKind: "text_quote",
      anchor: { quote: "Short abstract." },
      bodyMarkdown: "Keep this core takeaway",
    });

    const pack = await sdk.contextPacks.create({
      name: "Transparent Pack",
      slug: "transparent-pack",
      maxTokens: 2000,
      rules: {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        pinnedEntities: [{ entityType: "document", entityId: docFull.id }],
        summaryOnlyEntities: [{ entityType: "document", entityId: docSummary.id }],
        excludedEntities: [{ entityType: "document", entityId: docExcluded.id }],
        excludeSystem: true,
      },
    });

    expect(pack.rules.summaryOnlyEntities).toEqual([{ entityType: "document", entityId: docSummary.id }]);
    expect(pack.rules.excludedEntities).toEqual([{ entityType: "document", entityId: docExcluded.id }]);

    const rendered = await sdk.contextPacks.getBySlug("transparent-pack");
    expect(rendered.renderedMarkdown).toContain("Always include full architectural spec.");
    expect(rendered.renderedMarkdown).toContain("Keep this core takeaway");
    expect(rendered.renderedMarkdown).not.toContain("Should never appear in rendered pack.");

    const byId = new Map(rendered.breakdown.map((b) => [b.target.entityId, b]));
    expect(byId.get(docFull.id)?.status).toBe("included");
    expect(byId.get(docSummary.id)?.status).toBe("summary_only");
    expect(byId.get(docExcluded.id)?.status).toBe("excluded");
    expect(byId.get(docExcluded.id)?.tokens).toBe(0);
  });
});
