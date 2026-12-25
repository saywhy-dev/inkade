import { describe, expect, test } from "bun:test";
import {
  asAgentStepId,
  asApiTokenId,
  asApprovalId,
  asDocumentId,
  asSpaceId,
  asSteeringNoteId,
  asUserId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  computeRevisionDiff,
  encodeBoundCursor,
  InkadeError,
  patchMarkdownSection,
} from "@inkade/core";
import {
  DEFAULT_LOCAL_OWNER_ID,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
} from "./index.ts";
import {
  buildEntityScopeConditions,
  buildSqlEntityScopePushdown,
} from "./repositories/sqlite/scope-pushdown.ts";
import { isTagsAllowed } from "./repositories/sqlite/sync-hydrate-scope.ts";
import { withTestDb } from "./test-helpers/sqlite-harness.ts";

describe("Narrow SQLite Repositories", () => {
  test("enables WAL mode on disk database and enforces idempotent seeding", async () => {
    await withTestDb(
      async ({ sqlite, kernel }) => {
        const mode = sqlite.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get();
        expect(mode?.journal_mode.toLowerCase()).toBe("wal");

        const first = await seedDefaultWorkspace(kernel, { dailyDate: "2026-11-24" });
        expect(first.seeded).toBe(true);

        const second = await seedDefaultWorkspace(kernel, { dailyDate: "2026-11-24" });
        expect(second.seeded).toBe(false);

        const spaces = await kernel.workspaceAuth.listSpaces(first.workspace.id);
        expect(spaces.map((s) => s.id)).toEqual([
          DEFAULT_SPACE_IDS.daily,
          DEFAULT_SPACE_IDS.inbox,
          DEFAULT_SPACE_IDS.research,
          DEFAULT_SPACE_IDS.projects,
        ]);

        const daily = await kernel.proseTree.getOrCreateDailyOutline(
          first.workspace.id,
          DEFAULT_SPACE_IDS.daily,
          "2026-11-24",
        );
        expect(daily.created).toBe(false);

        const welcome = await kernel.proseTree.getDocumentBySlug(
          first.workspace.id,
          "welcome-to-inkade",
        );
        expect(welcome).not.toBeNull();
        expect(welcome?.pinned).toBe(true);
      },
      { fileBacked: true, skipSeed: true },
    );
  });

  test("rejects cycles when reparenting spaces and supports archiving", async () => {
    await withTestDb(
      async ({ kernel, workspace }) => {
      const child = await kernel.workspaceAuth.createSpace(workspace.id, {
        parentId: DEFAULT_SPACE_IDS.research,
        name: "AI Agents",
      });
      const grandChild = await kernel.workspaceAuth.createSpace(workspace.id, {
        parentId: child.id,
        name: "ADE Frameworks",
      });

      let cycleRejected = false;
      let cycleErr: unknown;
      try {
        await kernel.workspaceAuth.updateSpace(workspace.id, DEFAULT_SPACE_IDS.research, {
          parentId: grandChild.id,
        });
      } catch (err) {
        cycleRejected = true;
        cycleErr = err;
      }
      expect(cycleRejected).toBe(true);
      expect(cycleErr).toMatchObject({ code: "INVALID_PARENT_CYCLE" });

      const archived = await kernel.workspaceAuth.archiveSpace(workspace.id, grandChild.id);
      expect(archived.archivedAt).not.toBeNull();

      const activeSpaces = await kernel.workspaceAuth.listSpaces(workspace.id);
      expect(activeSpaces.some((s) => s.id === grandChild.id)).toBe(false);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("manages outline nodes, fractional ordering, cycle detection, soft-delete subtree, and preserves ADE bindings", async () => {
    await withTestDb(
      async ({ kernel, workspace }) => {
      const { document: daily } = await kernel.proseTree.getOrCreateDailyOutline(
        workspace.id,
        DEFAULT_SPACE_IDS.daily,
        "2026-11-24",
      );

      const n1 = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "Investigate Hono MCP streaming",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      const n2 = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "Review cosscom/ui Base UI components",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      const n1Child = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n1.id,
        contentMarkdown: "Check Streamable HTTP auth hook",
        checked: null,
        collapsed: false,
        authorType: "agent",
      });

      const resolvedDocId = await kernel.proseTree.findDocumentIdByNodeId(workspace.id, n1.id);
      expect(resolvedDocId).toBe(daily.id);

      const binding = await kernel.object.upsertThreadBinding(workspace.id, {
        target: { entityType: "outline_node", entityId: n1.id },
        spaceId: DEFAULT_SPACE_IDS.daily,
        adeKind: "bb",
        externalThreadId: "thr_hono_123",
        title: "Hono MCP streaming investigation",
        status: "running",
        unreadResult: false,
      });

      const moved = await kernel.proseTree.moveOutlineNode(workspace.id, daily.id, n1.id, {
        parentNodeId: n2.id,
      });
      expect(moved.id).toBe(n1.id);
      expect(moved.parentNodeId).toBe(n2.id);

      const bindingsForNode = await kernel.object.listThreadBindings(workspace.id, {
        targetType: "outline_node",
        targetId: n1.id,
      });
      expect(bindingsForNode).toHaveLength(1);
      expect(bindingsForNode[0]?.id).toBe(binding.id);

      let moveCycleRejected = false;
      let moveCycleErr: unknown;
      try {
        await kernel.proseTree.moveOutlineNode(workspace.id, daily.id, n2.id, {
          parentNodeId: n1Child.id,
        });
      } catch (err) {
        moveCycleRejected = true;
        moveCycleErr = err;
      }
      expect(moveCycleRejected).toBe(true);
      expect(moveCycleErr).toMatchObject({ code: "INVALID_PARENT_CYCLE" });

      const n2LastChild = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n2.id,
        contentMarkdown: "Last child",
        checked: null,
        collapsed: false,
        authorType: "human",
      });
      const n2MiddleChild = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n2.id,
        afterNodeId: n1.id,
        beforeNodeId: n2LastChild.id,
        contentMarkdown: "Middle child",
        checked: null,
        collapsed: false,
        authorType: "human",
      });

      const n2Children = (await kernel.proseTree.listOutlineNodes(daily.id)).filter(
        (node) => node.parentNodeId === n2.id,
      );
      expect(n2Children.map((node) => node.id)).toEqual([
        n1.id,
        n2MiddleChild.id,
        n2LastChild.id,
      ]);

      const deleted = await kernel.proseTree.softDeleteOutlineNode(workspace.id, daily.id, n2.id);
      expect(deleted.map((d) => d.id)).toContain(n1Child.id);
      expect(deleted.map((d) => d.id)).toContain(n2.id);

      const hitsAfterDelete = await kernel.searchRag.searchFts(workspace.id, "Streamable");
      expect(hitsAfterDelete).toHaveLength(0);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("enforces optimistic locking, stores revisions, resolves forward/backward wikilinks, and runs safe FTS5 search", async () => {
    await withTestDb(
      async ({ kernel, workspace }) => {
      const { document: daily } = await kernel.proseTree.getOrCreateDailyOutline(
        workspace.id,
        DEFAULT_SPACE_IDS.daily,
        "2026-11-24",
      );

      const refNode = await kernel.proseTree.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "See [[MCP Security Model]] for details on C++ / foo-bar parsing.",
        checked: null,
        collapsed: false,
        authorType: "human",
      });

      const article = await kernel.proseTree.createDocument(
        workspace.id,
        {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          title: "MCP Security Model",
          contentMarkdown: "# MCP Security Model\n\n## Overview\n\nInitial overview.\n",
          tags: ["security", "mcp"],
          pinned: false,
        },
        { actorType: "agent", actorId: "tok_agent_1", changeSummary: "Agent initial draft" },
      );

      expect(article.unreadAgentUpdate).toBe(true);
      expect(article.version).toBe(1);

      const backlinks = await kernel.object.listBacklinks(workspace.id, "document", article.id);
      expect(backlinks).toHaveLength(1);
      expect(backlinks[0]?.srcType).toBe("outline_node");
      expect(backlinks[0]?.srcId).toBe(refNode.id);

      const patchedMarkdown = patchMarkdownSection(
        article.contentMarkdown,
        "Overview",
        "append",
        "Server enforces token scopes for REST and /mcp.",
      );
      const updated = await kernel.proseTree.updateDocument(
        workspace.id,
        article.id,
        {
          contentMarkdown: patchedMarkdown,
          expectedVersion: 1,
          changeSummary: "Added enforcement guarantee",
        },
        { actorType: "agent", actorId: "tok_agent_1" },
      );
      expect(updated.version).toBe(2);

      let versionRejected = false;
      try {
        await kernel.proseTree.updateDocument(workspace.id, article.id, {
          contentMarkdown: "stale write",
          expectedVersion: 1,
        });
      } catch (err) {
        versionRejected = err instanceof InkadeError && err.code === "VERSION_CONFLICT";
      }
      expect(versionRejected).toBe(true);

      const revisions = await kernel.proseTree.listRevisions(article.id);
      expect(revisions.map((r) => r.version)).toEqual([2, 1]);
      const diff = computeRevisionDiff(
        revisions[1]?.contentMarkdown ?? "",
        revisions[0]?.contentMarkdown ?? "",
      );
      expect(diff.additions).toBeGreaterThan(0);

      const acked = await kernel.proseTree.markDocumentAgentUpdateRead(workspace.id, article.id);
      expect(acked.unreadAgentUpdate).toBe(false);

      const searchHits = await kernel.searchRag.searchFts(workspace.id, 'C++ "foo-bar"');
      expect(searchHits.some((h) => h.entityId === refNode.id)).toBe(true);

      const filteredHits = await kernel.searchRag.searchFts(workspace.id, "enforces", {
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        entityType: "document",
        entitySubtype: "article",
      });
      expect(filteredHits.some((h) => h.entityId === article.id)).toBe(true);

      await kernel.proseTree.trashDocument(workspace.id, article.id);
      expect(await kernel.searchRag.searchFts(workspace.id, "enforces")).toHaveLength(0);

      await kernel.proseTree.restoreDocument(workspace.id, article.id);
      expect((await kernel.searchRag.searchFts(workspace.id, "enforces")).length).toBeGreaterThan(
        0,
      );
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("supports API tokens, selection-anchored bindings, scope rules, audit logs, buckets, AI settings, and user preferences", async () => {
    await withTestDb(
      async ({ sqlite, kernel, workspace }) => {
      const ts = "2026-11-24T00:00:00.000Z";
      const article = await kernel.proseTree.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "UI Design Notes",
        contentMarkdown: "# UI Design Notes\n\nAdopt cosscom/ui Base UI components.\n",
        tags: ["ui"],
        pinned: false,
      });

      const createdToken = await kernel.workspaceAuth.createApiToken(workspace.id, {
        name: "BB Agent Token",
        tokenHash: "sha256_demo_hash",
        tokenPrefix: "ink_demo",
        scope: {
          permission: "read",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      expect(createdToken.scope.permission).toBe("read");

      const updatedToken = await kernel.workspaceAuth.updateApiToken(workspace.id, createdToken.id, {
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      expect(updatedToken.scope.permission).toBe("write");
      const foundByHash = await kernel.workspaceAuth.findApiTokenByHash("sha256_demo_hash");
      expect(foundByHash?.token.scope.permission).toBe("write");
      await kernel.workspaceAuth.touchApiTokenLastUsed(createdToken.id);
      await kernel.workspaceAuth.revokeApiToken(workspace.id, createdToken.id);
      expect((await kernel.workspaceAuth.getApiTokenById(workspace.id, createdToken.id))?.revokedAt).not.toBeNull();

      const binding = await kernel.object.upsertThreadBinding(workspace.id, {
        target: { entityType: "document", entityId: article.id },
        spaceId: DEFAULT_SPACE_IDS.research,
        anchor: {
          quote: "Adopt cosscom/ui Base UI components.",
          headingSlug: "ui-design-notes",
          startOffset: 18,
          endOffset: 54,
        },
        adeKind: "bb",
        externalThreadId: "thr_ui_design",
        title: "Verify cosscom/ui tokens",
        status: "waiting_input",
        lastSummary: "Waiting on palette confirmation",
        unreadResult: true,
        progressSteps: [
          { id: asAgentStepId("stp_1"), label: "Scan code", status: "completed", durationMs: 120 },
        ],
        pendingApproval: {
          id: asApprovalId("apr_1"),
          action: "Modify outline item",
          risk: "medium",
          diffPreview: { oldSnippet: "old", newSnippet: "new" },
        },
        steeringQueue: [
          { id: asSteeringNoteId("str_1"), text: "Preserve subtasks", mode: "queued", createdAt: ts, deliveredAt: null },
        ],
      });
      expect(binding.anchor?.quote).toBe("Adopt cosscom/ui Base UI components.");
      expect(binding.progressSteps).toHaveLength(1);
      expect(binding.pendingApproval?.action).toBe("Modify outline item");

      await kernel.workspaceAuth.createProjectScopeRule(workspace.id, {
        matchType: "repo_name",
        pattern: "inkade",
        writableSpaceIds: [DEFAULT_SPACE_IDS.projects],
        readonlySpaceIds: [DEFAULT_SPACE_IDS.research],
        priority: 10,
      });
      await kernel.workspaceAuth.createProjectScopeRule(workspace.id, {
        matchType: "path_glob",
        pattern: "**/personal/**",
        writableSpaceIds: [DEFAULT_SPACE_IDS.daily],
        readonlySpaceIds: [],
        priority: 50,
      });
      expect((await kernel.workspaceAuth.listProjectScopeRules(workspace.id)).map((r) => r.priority)).toEqual([50, 10]);

      const audit = await kernel.syncAudit.createAuditLog(workspace.id, {
        principalKind: "token",
        tokenId: asApiTokenId("tok_1"),
        tokenName: "agent",
        transport: "mcp",
        action: "update_outline_node",
        resource: "mcp:update_outline_node",
        spaceId: DEFAULT_SPACE_IDS.research,
        entityType: "document",
        entityId: article.id,
        decision: "allowed",
        diffPreview: { oldSnippet: "old", newSnippet: "new" },
        reversible: true,
      });
      expect((await kernel.syncAudit.getAuditLogById(workspace.id, audit.id))?.reversible).toBe(true);

      const clip = await kernel.proseTree.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Sample clip",
        contentMarkdown: "Clipped content body",
        tags: ["clip"],
        pinned: false,
      });
      const att = await kernel.blob.createAttachment(workspace.id, {
        filename: "img.png",
        mimeType: "image/png",
        byteSize: 2048,
        sha256: "abc",
        storageKey: "ws_default/att_1",
      });
      await kernel.blob.bindEntityAttachment(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        entityType: "document",
        entityId: clip.id,
        attachmentId: att.id,
        role: "inline",
      });
      const chunkRows = await kernel.searchRag.replaceEntityChunks(
        workspace.id,
        DEFAULT_SPACE_IDS.inbox,
        { entityType: "document", entityId: clip.id },
        [
          {
            entityType: "document",
            entityId: clip.id,
            scopeRootType: "document",
            scopeRootId: clip.id,
            trustTier: "owner_authored",
            chunkIndex: 0,
            headingPath: null,
            nodeId: null,
            tokenCount: 3,
            snippet: "Clipped content body",
            contentText: "Clipped content body",
            contentHash: "hash_1",
          },
        ],
      );
      await kernel.searchRag.upsertChunkEmbeddings(workspace.id, [
        {
          chunkId: chunkRows[0]!.id,
          modelKey: "local:local-ngram-128",
          dimensions: 4,
          vector: [0.5, 0.5, 0.5, 0.5],
        },
      ]);
      const buckets = await kernel.syncAudit.getStorageBuckets(workspace.id);
      expect(buckets.clipCount).toBe(1);
      expect(buckets.attachmentBytes).toBe(2048);

      const updatedAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        enabled: true,
        provider: "deepseek",
        apiKey: "sk-secret-value-9876",
        temperature: 0.5,
      });
      expect(updatedAi.apiKeyMasked).toBe("sk-...9876");
      expect(updatedAi.hasApiKey).toBe(true);
      expect(updatedAi.baseUrl).toBe("https://api.deepseek.com/v1");
      expect(updatedAi.model).toBe("deepseek-chat");

      // Whitespace-only API key preserves existing secret; whitespace model falls back to default; custom baseUrl persists.
      const unchangedKeyAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        apiKey: "   ",
        baseUrl: " https://custom-ai.example/v1 ",
        model: "   ",
        embeddingProvider: "openai",
        embeddingBaseUrl: " https://emb.example/v1 ",
        embeddingModel: "   ",
        embeddingApiKey: "sk-emb-secret-1111",
      });
      expect(unchangedKeyAi.hasApiKey).toBe(true);
      expect(unchangedKeyAi.apiKeyMasked).toBe("sk-...9876");
      expect(unchangedKeyAi.baseUrl).toBe("https://custom-ai.example/v1");
      expect(unchangedKeyAi.model).toBe("deepseek-chat");
      expect(unchangedKeyAi.embeddingProvider).toBe("openai");
      expect(unchangedKeyAi.embeddingBaseUrl).toBe("https://emb.example/v1");
      expect(unchangedKeyAi.embeddingModel).toBe("text-embedding-3-small");
      expect(unchangedKeyAi.hasEmbeddingApiKey).toBe(true);
      expect(unchangedKeyAi.embeddingApiKeyMasked).toBe("sk-...1111");

      // Switching to custom provider keeps existing baseUrl because custom defaultBaseUrl is empty.
      const customProviderAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        provider: "custom",
        embeddingApiKey: "   ",
      });
      expect(customProviderAi.baseUrl).toBe("https://custom-ai.example/v1");
      expect(customProviderAi.hasEmbeddingApiKey).toBe(true);

      // Switching embeddingProvider resets baseUrl & model to new preset defaults.
      const localEmbAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        embeddingProvider: "local",
      });
      expect(localEmbAi.embeddingBaseUrl).toBe("");
      expect(localEmbAi.embeddingModel).toBe("local-ngram-128");

      // Explicitly passing the *same* provider / embeddingProvider keeps custom baseUrl/model unchanged.
      const sameProviderAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        provider: "custom",
        embeddingProvider: "local",
        model: "my-custom-model",
        embeddingBaseUrl: "https://custom-emb.example/v1",
        embeddingModel: "my-emb-model",
      });
      expect(sameProviderAi.model).toBe("my-custom-model");
      const unchangedBothAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        provider: "custom",
        embeddingProvider: "local",
      });
      expect(unchangedBothAi.baseUrl).toBe("https://custom-ai.example/v1");
      expect(unchangedBothAi.model).toBe("my-custom-model");
      expect(unchangedBothAi.embeddingBaseUrl).toBe("https://custom-emb.example/v1");
      expect(unchangedBothAi.embeddingModel).toBe("my-emb-model");

      // Empty embedding_model column in SQL falls back to the preset default model on read.
      sqlite
        .query("UPDATE ai_settings SET embedding_model = '' WHERE workspace_id = ?")
        .run(workspace.id);
      const fallbackEmbModelAi = await kernel.workspaceAuth.getAiSettings(workspace.id);
      expect(fallbackEmbModelAi.embeddingModel).toBe("local-ngram-128");

      // Clear both secrets and verify secret reader reflects empty keys.
      const clearedAi = await kernel.workspaceAuth.upsertAiSettings(workspace.id, {
        clearApiKey: true,
        clearEmbeddingApiKey: true,
      });
      expect(clearedAi.hasApiKey).toBe(false);
      expect(clearedAi.hasEmbeddingApiKey).toBe(false);
      const fetchedAi = await kernel.workspaceAuth.getAiSettings(workspace.id);
      expect(fetchedAi.provider).toBe("custom");
      const rawSecret = await kernel.workspaceAuth.getAiSettingsSecret(workspace.id);
      expect(rawSecret.apiKey).toBe("");
      expect(rawSecret.embeddingApiKey).toBe("");

      // Blank workspace returns default AI settings safely.
      const freshWs = await kernel.workspaceAuth.createWorkspace({
        name: "Fresh AI",
        slug: "fresh-ai",
        ownerUserId: asUserId("usr_fresh_ai"),
      });
      const freshAi = await kernel.workspaceAuth.getAiSettings(freshWs.id);
      expect(freshAi.enabled).toBe(false);
      expect(freshAi.provider).toBe("openai");
      expect(freshAi.hasApiKey).toBe(false);
      expect(freshAi.hasEmbeddingApiKey).toBe(false);

      const missingPrefs = await kernel.workspaceAuth.getUserPreferences(workspace.id, "user:usr_never_set");
      expect(missingPrefs.updatedAt).toBeNull();
      expect(missingPrefs.preferences.tasks.viewMode).toBe("list");

      const prefs1 = await kernel.workspaceAuth.upsertUserPreferences(workspace.id, "user:usr_1", {
        tasks: { viewMode: "board", boardGroupBy: "priority" },
        layout: { workspaceCanvasWidth: "centered" },
      });
      expect(prefs1.preferences.tasks.viewMode).toBe("board");
      const prefs2 = await kernel.workspaceAuth.upsertUserPreferences(workspace.id, "user:usr_1", {
        tasks: { viewMode: "agenda" },
      });
      expect(prefs2.preferences.tasks.boardGroupBy).toBe("priority");
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("TransactionRunner rolls back failed async multi-repo tx, supports nested savepoints, and paginates >1,000 DocumentSummary rows in SQL", async () => {
    await withTestDb(
      async ({ sqlite, kernel, workspace }) => {

      // 1. Async multi-step tx rollback
      let rolledBack = false;
      try {
        await kernel.tx.runInTx(async () => {
          await kernel.workspaceAuth.createSpace(workspace.id, {
            parentId: null,
            name: "Ephemeral Tx Space",
          });
          throw new Error("boom inside tx");
        });
      } catch {
        rolledBack = true;
      }
      expect(rolledBack).toBe(true);
      const spacesAfter = await kernel.workspaceAuth.listSpaces(workspace.id);
      expect(spacesAfter.some((s) => s.name === "Ephemeral Tx Space")).toBe(false);

      // 2. Nested savepoint rollback leaves outer work committed
      await kernel.tx.runInTx(async () => {
        await kernel.workspaceAuth.createSpace(workspace.id, { parentId: null, name: "Outer Space" });
        try {
          await kernel.tx.runInTx(async () => {
            await kernel.workspaceAuth.createSpace(workspace.id, { parentId: null, name: "Inner Savepoint Space" });
            throw new Error("inner abort");
          });
        } catch {
          // caught inner failure
        }
      });
      const finalSpaces = await kernel.workspaceAuth.listSpaces(workspace.id);
      expect(finalSpaces.some((s) => s.name === "Outer Space")).toBe(true);
      expect(finalSpaces.some((s) => s.name === "Inner Savepoint Space")).toBe(false);

      // 3. >1,000 docs true SQL pagination + lightweight DocumentSummary projection + SQL scope pushdown
      const ts = "2026-11-24T12:00:00.000Z";
      await kernel.tx.runInTx(() => {
        const stmt = sqlite.query(
          `INSERT INTO documents (
            id, workspace_id, space_id, kind, title, slug, daily_date,
            content_markdown, content_text, excerpt,
            version, pinned, unread_agent_update, last_edited_by_type, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, 0, 0, 'human', ?, ?)`,
        );
        const rootStmt = sqlite.query(
          "INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, created_at, updated_at) VALUES (?, 'document', ?, ?, '', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        );
        const tagStmt = sqlite.query(
          "INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at) VALUES (?, ?, ?, 'document', ?, ?, ?)",
        );
        for (let i = 0; i < 1150; i++) {
          const id = asDocumentId(`doc_bulk_${i.toString().padStart(4, "0")}`);
          const spaceId = i % 2 === 0 ? DEFAULT_SPACE_IDS.research : DEFAULT_SPACE_IDS.projects;
          const kind = i % 3 === 0 ? "clip" : "article";
          rootStmt.run(id, workspace.id, spaceId);
          stmt.run(
            id,
            workspace.id,
            spaceId,
            kind,
            `Bulk Note ${i}`,
            `bulk-note-${i}`,
            `Huge secret markdown payload ${i}`,
            `Huge secret markdown payload ${i}`,
            `Excerpt ${i}`,
            `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
            ts,
          );
          tagStmt.run(`etg_bulk_${i}`, workspace.id, spaceId, id, i % 5 === 0 ? "priority-tag" : "general-tag", ts);
        }
        return Promise.resolve();
      });

      const page1 = await kernel.proseTree.listDocumentSummaries(workspace.id, {
        limit: 500,
      });
      expect(page1.length).toBe(500);
      const last1 = page1[page1.length - 1]!;
      const page2 = await kernel.proseTree.listDocumentSummaries(workspace.id, {
        limit: 500,
        cursor: encodeBoundCursor({
          domain: "documents",
          fingerprint: computeDocumentListFingerprint({
            scopeHash: computeBoundCursorScopeHash({ workspaceId: workspace.id }),
            sort: [
              { field: "pinned", dir: "desc" },
              { field: "updated_at", dir: "desc" },
              { field: "id", dir: "asc" },
            ],
          }),
          sort: [
            { field: "pinned", dir: "desc" },
            { field: "updated_at", dir: "desc" },
            { field: "id", dir: "asc" },
          ],
          key: [last1.pinned ? 1 : 0, last1.updatedAt, last1.id],
        }),
      });
      expect(page2.length).toBe(500);
      const last2 = page2[page2.length - 1]!;
      const pageLate = await kernel.proseTree.listDocumentSummaries(workspace.id, {
        limit: 100,
        cursor: encodeBoundCursor({
          domain: "documents",
          fingerprint: computeDocumentListFingerprint({
            scopeHash: computeBoundCursorScopeHash({ workspaceId: workspace.id }),
            sort: [
              { field: "pinned", dir: "desc" },
              { field: "updated_at", dir: "desc" },
              { field: "id", dir: "asc" },
            ],
          }),
          sort: [
            { field: "pinned", dir: "desc" },
            { field: "updated_at", dir: "desc" },
            { field: "id", dir: "asc" },
          ],
          key: [last2.pinned ? 1 : 0, last2.updatedAt, last2.id],
        }),
      });
      expect(pageLate.length).toBeGreaterThanOrEqual(100);
      expect(new Set([...page1, ...page2, ...pageLate].map((d) => d.id)).size).toBe(
        page1.length + page2.length + pageLate.length,
      );
      const sample = pageLate[0]!;
      expect("contentMarkdown" in sample).toBe(false);
      expect("contentText" in sample).toBe(false);

      const scopedAll = await kernel.proseTree.listDocumentSummaries(workspace.id, {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        kind: "article",
        tagAllowlist: ["priority-tag"],
        limit: null,
      });
      expect(scopedAll.length).toBeGreaterThan(30);
      for (const item of scopedAll) {
        expect(item.spaceId).toBe(DEFAULT_SPACE_IDS.research);
        expect(item.kind).toBe("article");
        expect(item.tags).toContain("priority-tag");
      }
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("claimWorkspaceOwnerIfUnset claims seeded usr_local_owner once and searchOutlineNodes enforces system isolation + tagAllowlist", async () => {
    await withTestDb(
      async ({ kernel, workspace }) => {
      expect(workspace.ownerUserId).toBe(DEFAULT_LOCAL_OWNER_ID);

      const claimed = await kernel.workspaceAuth.claimWorkspaceOwnerIfUnset(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_real_owner"),
      );
      expect(claimed.ownerUserId).toBe(asUserId("usr_real_owner"));

      const unclaimedSecond = await kernel.workspaceAuth.claimWorkspaceOwnerIfUnset(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_other_owner"),
      );
      expect(unclaimedSecond.ownerUserId).toBe(asUserId("usr_real_owner"));

      // System space and visibility != "user" outline docs must not leak in searchOutlineNodes
      await kernel.workspaceAuth.createSpace(
        DEFAULT_WORKSPACE_ID,
        {
          parentId: null,
          name: "System Internal",
          slug: "system",
        },
        { id: asSpaceId("_system") },
      );
      const sysSpaceDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: asSpaceId("_system"),
        kind: "outline",
        title: "Internal Context",
        contentMarkdown: "",
        tags: ["allowed-tag"],
        pinned: false,
      });
      await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: sysSpaceDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential system-space bullet",
        checked: null,
      });

      const hiddenFlagDoc = await kernel.proseTree.createDocument(
        DEFAULT_WORKSPACE_ID,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "outline",
          title: "Hidden Internal Flag Doc",
          contentMarkdown: "",
          tags: ["allowed-tag"],
          pinned: false,
        },
        { visibility: "system_hidden" },
      );
      await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: hiddenFlagDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential flagged bullet",
        checked: null,
      });

      const allowedDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Public Outline Doc",
        contentMarkdown: "",
        tags: ["allowed-tag"],
        pinned: false,
      });
      await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: allowedDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential public-tag bullet",
        checked: null,
      });

      const otherTagDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Other Tag Outline Doc",
        contentMarkdown: "",
        tags: ["other-tag"],
        pinned: false,
      });
      await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: otherTagDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential other-tag bullet",
        checked: null,
      });

      const hits = await kernel.proseTree.searchOutlineNodes(DEFAULT_WORKSPACE_ID, "Confidential", {
        tagAllowlist: ["allowed-tag"],
      });
      expect(hits.map((h) => h.documentId)).toEqual([allowedDoc.id]);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("P1-07 SQLite trust-tier pushdown covers node search, tags and workspace summary/task counts", async () => {
    await withTestDb(
      async ({ kernel, workspace }) => {
        const ownerDoc = await kernel.proseTree.createDocument(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "outline",
          title: "P107DB owner outline",
          contentMarkdown: "",
          tags: ["p107-db-owner"],
          pinned: false,
        });
        const clipDoc = await kernel.proseTree.createDocument(workspace.id, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "clip",
          title: "P107DB external clip",
          contentMarkdown: "",
          sourceUrl: "https://external.example.com/p107-db",
          tags: ["p107-db-clip"],
          pinned: false,
        }, { trustTier: "external_clip" });
        const ownerNode = await kernel.proseTree.createOutlineNode(workspace.id, {
          documentId: ownerDoc.id,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "P107DB trusted node",
          checked: null,
        });
        const clipNode = await kernel.proseTree.createOutlineNode(workspace.id, {
          documentId: clipDoc.id,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "P107DB untrusted node",
          checked: null,
        });

        const hits = await kernel.proseTree.searchOutlineNodes(workspace.id, "P107DB", {
          allowedTrustTiers: ["owner_authored"],
        });
        const hitNodeIds = hits.map((hit) => hit.node.id);
        expect(hitNodeIds).toContain(ownerNode.id);
        expect(hitNodeIds).not.toContain(clipNode.id);

        await kernel.object.attachTag(
          workspace.id,
          DEFAULT_SPACE_IDS.research,
          { entityType: "document", entityId: ownerDoc.id },
          "p107-db-shared",
        );
        await kernel.object.attachTag(
          workspace.id,
          DEFAULT_SPACE_IDS.research,
          { entityType: "document", entityId: clipDoc.id },
          "p107-db-shared",
        );

        const tagKeys = (
          await kernel.object.listTags(workspace.id, ["*"], {
            allowedTrustTiers: ["owner_authored"],
          })
        )
          .map((tag) => tag.tagKey)
          .filter((key) => key.startsWith("p107-db-"));
        expect(tagKeys).toContain("p107-db-owner");
        expect(tagKeys).toContain("p107-db-shared");
        expect(tagKeys).not.toContain("p107-db-clip");

        const entityTagRows = (
          await kernel.object.listEntityTags(workspace.id, {
            allowedTrustTiers: ["owner_authored"],
          })
        ).filter((row) => row.tagKey.startsWith("p107-db-"));
        expect(entityTagRows.some((row) => row.entityId === ownerDoc.id)).toBe(true);
        expect(entityTagRows.some((row) => row.entityId === clipDoc.id)).toBe(false);

        expect(
          await kernel.object.countOutOfScopeTaggedEntities(
            workspace.id,
            "p107-db-shared",
            ["document"],
            { allowedTrustTiers: ["owner_authored"] },
          ),
        ).toBe(1);

        await kernel.work.createTask(
          workspace.id,
          { spaceId: DEFAULT_SPACE_IDS.research, title: "P107DB owner task" },
          { trustTier: "owner_authored" },
        );
        await kernel.work.createTask(
          workspace.id,
          { spaceId: DEFAULT_SPACE_IDS.research, title: "P107DB ingest task" },
          { trustTier: "external_ingest" },
        );
        expect(
          await kernel.syncAudit.countOpenTasksByWorkspace(workspace.id, {
            allowedTrustTiers: ["owner_authored"],
          }),
        ).toBe(1);

        const summaryDocs = await kernel.syncAudit.getWorkspaceSummaryDocuments(workspace.id, {
          allowedTrustTiers: ["owner_authored"],
        });
        const summaryIds = summaryDocs.map((doc) => doc.id);
        expect(summaryIds).toContain(ownerDoc.id);
        expect(summaryIds).not.toContain(clipDoc.id);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("keeps outline checklist nodes strictly isolated from first-class tasks table", async () => {
    await withTestDb(
      async ({ sqlite, kernel }) => {
      const outlineDoc = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Pure Checklist Isolation Spec",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const nodeA = await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Local checklist Alpha",
        checked: false,
      });
      const nodeB = await kernel.proseTree.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Local checklist Beta",
        checked: false,
      });

      const tasksCountBefore = sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM tasks").get()?.cnt;
      expect(tasksCountBefore).toBe(0);

      const futureTs = "2099-01-01T00:00:00.000Z";
      const updated = await kernel.proseTree.updateOutlineNode(
        DEFAULT_WORKSPACE_ID,
        outlineDoc.id,
        nodeA.id,
        { contentMarkdown: "Local checklist Alpha Edited", checked: true },
        { timestamp: futureTs },
      );
      expect(updated.checked).toBe(true);
      expect(updated.updatedAt).toBe(futureTs);

      const tasksCountAfter = sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM tasks").get()?.cnt;
      expect(tasksCountAfter).toBe(0);
      const nodes = await kernel.proseTree.listOutlineNodes(outlineDoc.id);
      expect(nodes.find((n) => n.id === nodeB.id)?.contentMarkdown).toBe("Local checklist Beta");
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("findDocumentBySourceUrl performs indexed exact/normalized URL lookup with SQL scope pushdown", async () => {
    await withTestDb(
      async ({ kernel }) => {
      const clipResearch = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "Normalized URL Clip",
        contentMarkdown: "Body 1",
        sourceUrl: "https://Example.COM/articles/42/?utm_source=x&b=2&a=1#frag",
        tags: ["public"],
        pinned: false,
      });
      const clipInbox = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Scoped Secret Clip",
        contentMarkdown: "Body 2",
        sourceUrl: "https://example.com/secret",
        tags: ["private"],
        pinned: false,
      });

      const foundNormalized = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/articles/42?a=1&b=2",
        { kind: "clip", matchNormalized: true },
      );
      expect(foundNormalized?.id).toBe(clipResearch.id);

      const foundExact = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
      );
      expect(foundExact?.id).toBe(clipInbox.id);

      const deniedBySpace = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
        { spaceIds: [DEFAULT_SPACE_IDS.research], matchNormalized: true },
      );
      expect(deniedBySpace).toBeNull();

      const deniedByTag = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
        { tagAllowlist: ["public"], matchNormalized: true },
      );
      expect(deniedByTag).toBeNull();

      // Fragment clips (e.g. extension-region-picker) must not shadow full-page clips.
      const sharedUrl = "https://example.com/region-shadow-test";
      const fullClip = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "Full Page Clip",
        contentMarkdown: "Full page content.",
        sourceUrl: sharedUrl,
        sourceMeta: { extractor: "extension-defuddle-full" },
        tags: [],
        pinned: false,
      });
      await kernel.object.createComment(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        targetType: "document",
        targetId: fullClip.id,
        anchorKind: "text_quote",
        anchor: { quote: "Full page", prefixContext: "", suffixContext: "" },
        bodyMarkdown: "Highlight note",
        authorType: "human",
        authorName: "Owner",
      });
      const regionClip = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "Region Fragment",
        contentMarkdown: "Fragment only.",
        sourceUrl: sharedUrl,
        sourceMeta: { extractor: "extension-region-picker" },
        tags: [],
        pinned: false,
      });
      const preferred = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        sharedUrl,
        { kind: "clip", matchNormalized: true },
      );
      expect(preferred?.id).toBe(fullClip.id);
      expect(preferred?.id).not.toBe(regionClip.id);

      // When only fragment clips exist, fall back to the fragment clip.
      const fragmentOnlyUrl = "https://example.com/region-only-test";
      const onlyFragment = await kernel.proseTree.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "Only Region",
        contentMarkdown: "Solo fragment.",
        sourceUrl: fragmentOnlyUrl,
        sourceMeta: { extractor: "extension-region-picker" },
        tags: [],
        pinned: false,
      });
      const fallback = await kernel.proseTree.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        fragmentOnlyUrl,
        { kind: "clip", matchNormalized: true },
      );
      expect(fallback?.id).toBe(onlyFragment.id);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("B4 (R8) normalizes tagAllowlist case-insensitively and enforces exact equality (no prefix escalation)", () => {
    const conds = buildEntityScopeConditions(DEFAULT_WORKSPACE_ID, ["document"], {
      tagAllowlist: ["#Work"],
    });
    expect(conds).not.toBeNull();

    const rawClauses: string[] = [];
    const rawParams: Array<string | number> = [];
    expect(
      buildSqlEntityScopePushdown(
        rawClauses,
        rawParams,
        ["document"],
        { tagAllowlist: ["#Work"] },
        {
          workspaceIdExpr: "d.workspace_id",
          entityIdExpr: "d.id",
          spaceIdCol: "d.space_id",
          fixedEntityType: "document",
        },
      ),
    ).toBe(true);
    expect(rawClauses.join(" ")).toContain("LOWER(et.tag_key) IN (?)");
    expect(rawParams).toContain("work");

    expect(
      isTagsAllowed(["#WORK"], { allowedSpaceIds: "*", tagAllowlist: ["work"], principalKey: "k" }),
    ).toBe(true);
    expect(
      isTagsAllowed(["eng/secret"], {
        allowedSpaceIds: "*",
        tagAllowlist: ["eng"],
        principalKey: "k",
      }),
    ).toBe(false);
  });
});
