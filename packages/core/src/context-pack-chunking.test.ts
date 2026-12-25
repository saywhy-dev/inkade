import { describe, expect, test } from "bun:test";
import {
  ASK_CONTEXT_MODES,
  askCitationSchema,
  askContextScopeSchema,
  askRequestInputSchema,
} from "./ai.ts";
import {
  chunkDocumentContent,
  chunkEntityContent,
} from "./chunking.ts";
import { countBpeTokens } from "./token-counting.ts";
import {
  CONNECT_PRESET_TEMPLATES,
  contextPackRulesSchema,
  contextPackSlugSchema,
  createContextPackInputSchema,
  DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS,
  formatContextPackEntityKey,
  isContextPackTrustAllowed,
  slugifyContextPackName,
  type ContextPackBreakdownItem,
  type ContextPackItem,
} from "./context-packs.ts";
import {
  buildHostConnectConfig,
  CONNECT_HOST_KINDS,
  connectHostToHarnessName,
} from "./host-connect.ts";
import {
  asDocumentId,
  asEntityChunkId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
} from "./ids.ts";
import type { OutlineNode } from "./types/index.ts";

describe("Enterprise Kernel V2 — Chunking, Multi-Entity Ask, Context Packs & Connect Helpers", () => {
  test("chunkDocumentContent splits long Markdown sections under H1-H3 headings with BPE bounds and ~15% overlap", () => {
    const repeatedParagraph = Array.from(
      { length: 24 },
      (_, idx) =>
        `Segment ${idx}: Inkade stores normalized chunk embeddings inside SQLite Float32 BLOB rows and synchronizes Orama hybrid BM25 + dense vector indices cleanly.`,
    ).join("\n\n");

    const markdown = [
      "# System Architecture",
      "",
      "High-level overview paragraph introducing the unified dual engine.",
      "",
      "## Storage & Indexing",
      "",
      "### Chunk Pipeline",
      "",
      repeatedParagraph,
      "",
      "## Retrieval Strategy",
      "",
      "Hybrid fusion combines keyword lexical signals and cosine similarity cleanly.",
    ].join("\n");

    const chunks = chunkDocumentContent(
      {
        docId: asDocumentId("doc_arch_1"),
        title: "Architecture Spec",
        kind: "article",
        contentMarkdown: markdown,
        tags: ["rag", "architecture"],
      },
      { minTokens: 400, maxTokens: 560, overlapRatio: 0.15 },
    );

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.some((c) => c.headingPath?.includes("Chunk Pipeline"))).toBe(true);
    expect(chunks.some((c) => c.headingPath?.includes("Retrieval Strategy"))).toBe(true);

    for (const chunk of chunks) {
      expect(chunk.entityType).toBe("document");
      expect(chunk.entityId).toBe("doc_arch_1");
      expect(chunk.scopeRootType).toBe("document");
      expect(chunk.scopeRootId).toBe("doc_arch_1");
      expect(chunk.trustTier).toBe("owner_authored");
      expect(chunk.tokenCount).toBe(countBpeTokens(chunk.contentText));
      expect(chunk.tokenCount).toBeLessThanOrEqual(680);
      expect(chunk.contentHash.length).toBeGreaterThan(8);
    }

    const pipelineChunks = chunks.filter((c) => c.headingPath?.includes("Chunk Pipeline"));
    expect(pipelineChunks.length).toBeGreaterThanOrEqual(2);
    const firstTailWords = pipelineChunks[0]!.contentText.slice(-120).trim();
    const hasOverlapToken = firstTailWords
      .split(/\s+/)
      .filter((w) => w.length > 5)
      .some((w) => pipelineChunks[1]!.contentText.includes(w));
    expect(hasOverlapToken).toBe(true);
  });

  test("chunkDocumentContent splits Outline documents along first-level subtrees without legacy task columns", () => {
    const docId = asDocumentId("doc_daily_1");
    const rootA = asOutlineNodeId("nod_root_a");
    const childA = asOutlineNodeId("nod_child_a");
    const rootB = asOutlineNodeId("nod_root_b");

    const nodes: OutlineNode[] = [
      {
        id: rootA,
        documentId: docId,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Design Orama hybrid index #engineering",
        contentText: "Design Orama hybrid index #engineering",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-25T08:00:00.000Z",
        updatedAt: "2026-11-25T08:00:00.000Z",
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: childA,
        documentId: docId,
        parentNodeId: rootA,
        orderKey: "a0",
        contentMarkdown: "Benchmark CJK bigram tokenization latency.",
        contentText: "Benchmark CJK bigram tokenization latency.",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-25T08:01:00.000Z",
        updatedAt: "2026-11-25T08:01:00.000Z",
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: rootB,
        documentId: docId,
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "Prepare weekly release notes #release",
        contentText: "Prepare weekly release notes #release",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-25T09:00:00.000Z",
        updatedAt: "2026-11-25T09:00:00.000Z",
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
    ];

    const chunks = chunkDocumentContent(
      {
        docId,
        title: "2026-11-25",
        kind: "outline",
        contentMarkdown: "",
        outlineNodes: nodes,
      },
      { minTokens: 120, maxTokens: 520 },
    );

    expect(chunks.some((c) => c.nodeId === rootA && c.contentText.includes("Benchmark CJK"))).toBe(
      true,
    );
    expect(chunks.some((c) => c.nodeId === rootB && c.contentText.includes("weekly release"))).toBe(
      true,
    );
  });

  test("chunkEntityContent generalizes chunking to task/comment entities with scopeRoot and trustTier", () => {
    const commentChunks = chunkEntityContent({
      entityType: "entity_comment",
      entityId: "cmt_1",
      scopeRootType: "task",
      scopeRootId: "tsk_1",
      trustTier: "collaborator_input",
      title: "Review feedback",
      contentMarkdown: "Ensure `entity_roots` composite FK cascades cleanly.",
      tags: ["review"],
    });
    expect(commentChunks).toHaveLength(1);
    expect(commentChunks[0]?.entityType).toBe("entity_comment");
    expect(commentChunks[0]?.entityId).toBe("cmt_1");
    expect(commentChunks[0]?.scopeRootType).toBe("task");
    expect(commentChunks[0]?.scopeRootId).toBe("tsk_1");
    expect(commentChunks[0]?.trustTier).toBe("collaborator_input");
  });

  test("Ask V2 modes, EntityRef scope, and dual text/record AskCitation union validate cleanly", () => {
    expect(ASK_CONTEXT_MODES.values).toEqual([
      "all",
      "space",
      "project",
      "entities",
      "savedView",
      "tag",
    ]);

    const scope = askContextScopeSchema.parse({
      mode: "entities",
      projectId: asProjectId("prj_1"),
      entities: [
        { entityType: "task", entityId: "tsk_1" },
        { entityType: "document", entityId: "doc_1" },
      ],
    });
    expect(scope.mode).toBe("entities");
    expect(scope.entities).toHaveLength(2);
    expect(
      askRequestInputSchema.parse({ question: "Status of INK-1?", context: scope }).context?.mode,
    ).toBe("entities");

    const textCitation = askCitationSchema.parse({
      kind: "text",
      index: 1,
      target: { entityType: "document", entityId: "doc_1" },
      chunkId: asEntityChunkId("chk_1"),
      title: "Kernel Spec",
      spaceId: asSpaceId("spc_1"),
      trustTier: "owner_authored",
      docKind: "article",
      headingPath: "Storage",
      nodeId: null,
      excerpt: "Shadow entity_roots table...",
      score: 0.92,
      hop: 0,
    });
    expect(textCitation.kind).toBe("text");

    const recordCitation = askCitationSchema.parse({
      kind: "record",
      index: 2,
      target: { entityType: "task", entityId: "tsk_1" },
      title: "INK-1 Ship Sync V2",
      spaceId: asSpaceId("spc_1"),
      trustTier: "agent_authored",
      fieldKeys: ["statusId", "priority", "dueDate"],
      summary: "status=started, priority=p1, dueDate=2026-12-15",
      score: 0.88,
      hop: 1,
      viaLinkId: asLinkId("lnk_1"),
    });
    expect(recordCitation.kind).toBe("record");
    if (recordCitation.kind === "record") {
      expect(recordCitation.fieldKeys).toEqual(["statusId", "priority", "dueDate"]);
      expect(recordCitation.hop).toBe(1);
    }
  });

  test("ContextPack V2 rules default allowedTrustTiers and support multi-entity, 1-hop, and trust/scope breakdowns", () => {
    expect(DEFAULT_CONTEXT_PACK_ALLOWED_TRUST_TIERS).toEqual(["owner_authored", "agent_authored"]);
    const parsedPack = createContextPackInputSchema.parse({ name: "Kernel Sprint" });
    expect(parsedPack.rules.allowedTrustTiers).toEqual(["owner_authored", "agent_authored"]);
    expect(parsedPack.rules.includeLinkHops).toBe(0);
    expect(parsedPack.rules.includeOpenTasks).toBe(false);
    expect(parsedPack.rules.includeRecentComments).toBe(false);

    const rules = contextPackRulesSchema.parse({
      entityTypes: ["document", "task"],
      projectIds: [asProjectId("prj_1")],
      pinnedEntities: [{ entityType: "task", entityId: asTaskId("tsk_1") }],
      summaryOnlyEntities: [{ entityType: "document", entityId: asDocumentId("doc_ref") }],
      excludedEntities: [{ entityType: "document", entityId: asDocumentId("doc_secret") }],
      includeLinkHops: 1,
      includeOpenTasks: true,
      includeRecentComments: true,
    });
    expect(rules.includeLinkHops).toBe(1);
    expect(isContextPackTrustAllowed("owner_authored", rules)).toBe(true);
    expect(isContextPackTrustAllowed("agent_authored", rules)).toBe(true);
    expect(isContextPackTrustAllowed("external_clip", rules)).toBe(false);
    expect(isContextPackTrustAllowed("collaborator_input", rules)).toBe(false);
    expect(formatContextPackEntityKey({ entityType: "task", entityId: "tsk_1" })).toBe("task:tsk_1");

    const item: ContextPackItem = {
      target: { entityType: "task", entityId: "tsk_1" },
      title: "INK-1",
      spaceId: asSpaceId("spc_1"),
      updatedAt: "2026-12-11T10:00:00.000Z",
      pinned: true,
      truncated: false,
      tokens: 42,
      content: "Task body",
      trustTier: "owner_authored",
      hop: 1,
      viaLinkId: asLinkId("lnk_1"),
    };
    const breakdownTrust: ContextPackBreakdownItem = {
      target: { entityType: "document", entityId: "doc_clip" },
      title: "Untrusted Clip",
      spaceId: asSpaceId("spc_1"),
      tokens: 0,
      trustTier: "external_clip",
      hop: 1,
      viaLinkId: asLinkId("lnk_2"),
      inclusionReason: "excluded_by_trust",
      status: "excluded_by_trust",
    };
    const breakdownScope: ContextPackBreakdownItem = {
      target: { entityType: "task", entityId: "tsk_foreign" },
      title: "Out-of-scope Task",
      spaceId: asSpaceId("spc_other"),
      tokens: 0,
      trustTier: "owner_authored",
      hop: 1,
      viaLinkId: null,
      inclusionReason: "excluded_by_scope",
      status: "excluded_by_scope",
    };
    expect(item.hop).toBe(1);
    expect(breakdownTrust.status).toBe("excluded_by_trust");
    expect(breakdownScope.status).toBe("excluded_by_scope");

    for (const preset of CONNECT_PRESET_TEMPLATES) {
      expect(["allowed", "Kinds"].join("") in preset.scopeTemplate).toBe(false);
    }
  });

  test("buildHostConnectConfig formats Claude Code, Cursor, Codex, OpenCode, BB/Paseo, and HTTP URL", () => {
    const token = "ink_test_token_123";
    const baseUrl = "https://inkade.example.com/";

    const claude = buildHostConnectConfig({ host: "claude_code", baseUrl, token });
    expect(claude).toContain("claude mcp add --transport http inkade https://inkade.example.com/mcp");
    expect(claude).toContain(`Authorization: Bearer ${token}`);

    const cursor = JSON.parse(buildHostConnectConfig({ host: "cursor", baseUrl, token })) as {
      mcpServers: { inkade: { url: string; headers: { Authorization: string } } };
    };
    expect(cursor.mcpServers.inkade.url).toBe("https://inkade.example.com/mcp");
    expect(cursor.mcpServers.inkade.headers.Authorization).toBe(`Bearer ${token}`);

    const codex = buildHostConnectConfig({ host: "codex", baseUrl, token });
    expect(codex).toContain("[mcp_servers.inkade]");
    expect(codex).toContain('url = "https://inkade.example.com/mcp"');
    expect(codex).toContain(`Authorization = "Bearer ${token}"`);

    const opencode = JSON.parse(buildHostConnectConfig({ host: "opencode", baseUrl, token })) as {
      mcp: { inkade: { type: string; url: string; oauth: boolean; headers: { Authorization: string } } };
    };
    expect(opencode.mcp.inkade.type).toBe("remote");
    expect(opencode.mcp.inkade.url).toBe("https://inkade.example.com/mcp");
    expect(opencode.mcp.inkade.oauth).toBe(false);
    expect(opencode.mcp.inkade.headers.Authorization).toBe(`Bearer ${token}`);

    const bb = JSON.parse(buildHostConnectConfig({ host: "bb_paseo", baseUrl, token })) as {
      mcpServers: { inkade: { type: string; url: string } };
    };
    expect(bb.mcpServers.inkade.type).toBe("http");

    expect(buildHostConnectConfig({ host: "http_url", baseUrl, token })).toBe(
      "https://inkade.example.com/mcp",
    );

    expect(CONNECT_HOST_KINDS.values).toContain("antigravity");
    expect(CONNECT_HOST_KINDS.values).toContain("copilot");
    expect(CONNECT_HOST_KINDS.values).toContain("pi");
    expect(connectHostToHarnessName("claude_code")).toBe("claude-code");
    expect(connectHostToHarnessName("pi")).toBe("pi");
    expect(connectHostToHarnessName("bb_paseo")).toBe("any");
  });

  test("chunkDocumentContent keeps table cells space-separated and excludes titles, #tags, and inkade-view blocks from chunk snippets", () => {
    const markdown = [
      "# Execution Metrics",
      "",
      "| Metric | Q3 Target | Owner |",
      "| :--- | :--- | :--- |",
      "| Latency | 42ms | Core |",
      "",
      "```inkade-view",
      "mode: table",
      "space: spc_research",
      "```",
      "",
      "Final rollout stays within SLA targets.",
    ].join("\n");

    const chunks = chunkDocumentContent({
      docId: asDocumentId("doc_ops"),
      title: "Quarterly Ops Spec",
      kind: "article",
      contentMarkdown: markdown,
      tags: ["ops", "benchmark"],
    });

    expect(chunks.length).toBeGreaterThanOrEqual(1);
    const snippet = chunks.map((c) => c.snippet ?? "").join(" ");
    expect(snippet).toContain("Metric Q3 Target Owner");
    expect(snippet).toContain("Latency 42ms Core");
    expect(snippet).not.toContain("MetricQ3");
    expect(snippet).not.toContain("mode: table");
    expect(snippet).not.toContain("Quarterly Ops Spec");
    expect(snippet).not.toContain("#ops");

    const emptyChunks = chunkDocumentContent({
      docId: asDocumentId("doc_empty"),
      title: "Empty Note Title",
      kind: "article",
      contentMarkdown: "",
      tags: ["empty"],
    });
    expect(emptyChunks.every((c) => (c.snippet ?? "") === "")).toBe(true);
  });

  test("slugifyContextPackName is 100% deterministic for CJK, symbol-only, and ASCII inputs without clock coupling", () => {
    expect(slugifyContextPackName("Architecture Spec v2")).toBe("architecture-spec-v2");
    expect(slugifyContextPackName("A".repeat(120)).length).toBeLessThanOrEqual(80);

    const zhFirst = slugifyContextPackName("核心架构知识包");
    const zhSecond = slugifyContextPackName("核心架构知识包");
    const zhOther = slugifyContextPackName("产品季度路线图");
    const symbolOnly = slugifyContextPackName("!!!@@@###");
    const emptyName = slugifyContextPackName("   ");

    expect(zhFirst).toBe(zhSecond);
    expect(zhFirst).toMatch(/^pack-[0-9a-f]{8}$/);
    expect(zhFirst).not.toBe(zhOther);
    expect(symbolOnly).toBe(slugifyContextPackName("!!!@@@###"));
    expect(symbolOnly).not.toBe(zhFirst);
    expect(emptyName).toBe(slugifyContextPackName(""));

    for (const slug of [zhFirst, zhOther, symbolOnly, emptyName, slugifyContextPackName("x")]) {
      expect(contextPackSlugSchema.safeParse(slug).success).toBe(true);
    }
  });
});
