import { describe, expect, test } from "bun:test";
import {
  asAgentStepId,
  asApiTokenId,
  asApprovalId,
  asDocumentId,
  asSpaceId,
  asSteeringNoteId,
  asUserId,
  computeRevisionDiff,
  InkadeError,
  patchMarkdownSection,
} from "@inkade/core";
import {
  DEFAULT_LOCAL_OWNER_ID,
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
} from "./index.ts";
import { withTestDb } from "./test-helpers/sqlite-harness.ts";

describe("Narrow SQLite Repositories", () => {
  test("enables WAL mode on disk database and enforces idempotent seeding", async () => {
    await withTestDb(
      async ({ sqlite, repos }) => {
        const mode = sqlite.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get();
        expect(mode?.journal_mode.toLowerCase()).toBe("wal");

        const first = await seedDefaultWorkspace(repos, { dailyDate: "2026-11-24" });
        expect(first.seeded).toBe(true);

        const second = await seedDefaultWorkspace(repos, { dailyDate: "2026-11-24" });
        expect(second.seeded).toBe(false);

        const spaces = await repos.space.listSpaces(first.workspace.id);
        expect(spaces.map((s) => s.id)).toEqual([
          DEFAULT_SPACE_IDS.daily,
          DEFAULT_SPACE_IDS.inbox,
          DEFAULT_SPACE_IDS.research,
          DEFAULT_SPACE_IDS.projects,
        ]);

        const daily = await repos.document.getOrCreateDailyOutline(
          first.workspace.id,
          DEFAULT_SPACE_IDS.daily,
          "2026-11-24",
        );
        expect(daily.created).toBe(false);

        const welcome = await repos.document.getDocumentBySlug(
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
      async ({ repos, workspace }) => {
      const child = await repos.space.createSpace(workspace.id, {
        parentId: DEFAULT_SPACE_IDS.research,
        name: "AI Agents",
      });
      const grandChild = await repos.space.createSpace(workspace.id, {
        parentId: child.id,
        name: "ADE Frameworks",
      });

      let cycleRejected = false;
      let cycleErr: unknown;
      try {
        await repos.space.updateSpace(workspace.id, DEFAULT_SPACE_IDS.research, {
          parentId: grandChild.id,
        });
      } catch (err) {
        cycleRejected = true;
        cycleErr = err;
      }
      expect(cycleRejected).toBe(true);
      expect(cycleErr).toMatchObject({ code: "INVALID_PARENT_CYCLE" });

      const archived = await repos.space.archiveSpace(workspace.id, grandChild.id);
      expect(archived.archivedAt).not.toBeNull();

      const activeSpaces = await repos.space.listSpaces(workspace.id);
      expect(activeSpaces.some((s) => s.id === grandChild.id)).toBe(false);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("manages outline nodes, fractional ordering, cycle detection, soft-delete subtree, and preserves ADE bindings", async () => {
    await withTestDb(
      async ({ repos, workspace }) => {
      const { document: daily } = await repos.document.getOrCreateDailyOutline(
        workspace.id,
        DEFAULT_SPACE_IDS.daily,
        "2026-11-24",
      );

      const n1 = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "Investigate Hono MCP streaming",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      const n2 = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "Review cosscom/ui Base UI components",
        checked: false,
        collapsed: false,
        authorType: "human",
      });
      const n1Child = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n1.id,
        contentMarkdown: "Check Streamable HTTP auth hook",
        checked: null,
        collapsed: false,
        authorType: "agent",
      });

      const resolvedDocId = await repos.outline.findDocumentIdByNodeId(workspace.id, n1.id);
      expect(resolvedDocId).toBe(daily.id);

      const binding = await repos.threadBinding.upsertThreadBinding(workspace.id, {
        target: { entityType: "outline_node", entityId: n1.id },
        spaceId: DEFAULT_SPACE_IDS.daily,
        adeKind: "bb",
        externalThreadId: "thr_hono_123",
        title: "Hono MCP streaming investigation",
        status: "running",
        unreadResult: false,
      });

      const moved = await repos.outline.moveOutlineNode(workspace.id, daily.id, n1.id, {
        parentNodeId: n2.id,
      });
      expect(moved.id).toBe(n1.id);
      expect(moved.parentNodeId).toBe(n2.id);

      const bindingsForNode = await repos.threadBinding.listThreadBindings(workspace.id, {
        targetType: "outline_node",
        targetId: n1.id,
      });
      expect(bindingsForNode).toHaveLength(1);
      expect(bindingsForNode[0]?.id).toBe(binding.id);

      let moveCycleRejected = false;
      let moveCycleErr: unknown;
      try {
        await repos.outline.moveOutlineNode(workspace.id, daily.id, n2.id, {
          parentNodeId: n1Child.id,
        });
      } catch (err) {
        moveCycleRejected = true;
        moveCycleErr = err;
      }
      expect(moveCycleRejected).toBe(true);
      expect(moveCycleErr).toMatchObject({ code: "INVALID_PARENT_CYCLE" });

      const n2LastChild = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n2.id,
        contentMarkdown: "Last child",
        checked: null,
        collapsed: false,
        authorType: "human",
      });
      const n2MiddleChild = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: n2.id,
        afterNodeId: n1.id,
        beforeNodeId: n2LastChild.id,
        contentMarkdown: "Middle child",
        checked: null,
        collapsed: false,
        authorType: "human",
      });

      const n2Children = (await repos.outline.listOutlineNodes(daily.id)).filter(
        (node) => node.parentNodeId === n2.id,
      );
      expect(n2Children.map((node) => node.id)).toEqual([
        n1.id,
        n2MiddleChild.id,
        n2LastChild.id,
      ]);

      const deleted = await repos.outline.softDeleteOutlineNode(workspace.id, daily.id, n2.id);
      expect(deleted.map((d) => d.id)).toContain(n1Child.id);
      expect(deleted.map((d) => d.id)).toContain(n2.id);

      const hitsAfterDelete = await repos.searchFts.searchFts(workspace.id, "Streamable");
      expect(hitsAfterDelete).toHaveLength(0);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("enforces optimistic locking, stores revisions, resolves forward/backward wikilinks, and runs safe FTS5 search", async () => {
    await withTestDb(
      async ({ repos, workspace }) => {
      const { document: daily } = await repos.document.getOrCreateDailyOutline(
        workspace.id,
        DEFAULT_SPACE_IDS.daily,
        "2026-11-24",
      );

      const refNode = await repos.outline.createOutlineNode(workspace.id, {
        documentId: daily.id,
        parentNodeId: null,
        contentMarkdown: "See [[MCP Security Model]] for details on C++ / foo-bar parsing.",
        checked: null,
        collapsed: false,
        authorType: "human",
      });

      const article = await repos.document.createDocument(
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

      const backlinks = await repos.entityLink.listBacklinks(workspace.id, "document", article.id);
      expect(backlinks).toHaveLength(1);
      expect(backlinks[0]?.srcType).toBe("outline_node");
      expect(backlinks[0]?.srcId).toBe(refNode.id);

      const patchedMarkdown = patchMarkdownSection(
        article.contentMarkdown,
        "Overview",
        "append",
        "Server enforces token scopes for REST and /mcp.",
      );
      const updated = await repos.document.updateDocument(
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
        await repos.document.updateDocument(workspace.id, article.id, {
          contentMarkdown: "stale write",
          expectedVersion: 1,
        });
      } catch (err) {
        versionRejected = err instanceof InkadeError && err.code === "VERSION_CONFLICT";
      }
      expect(versionRejected).toBe(true);

      const revisions = await repos.revision.listRevisions(article.id);
      expect(revisions.map((r) => r.version)).toEqual([2, 1]);
      const diff = computeRevisionDiff(
        revisions[1]?.contentMarkdown ?? "",
        revisions[0]?.contentMarkdown ?? "",
      );
      expect(diff.additions).toBeGreaterThan(0);

      const acked = await repos.document.markDocumentAgentUpdateRead(workspace.id, article.id);
      expect(acked.unreadAgentUpdate).toBe(false);

      const searchHits = await repos.searchFts.searchFts(workspace.id, 'C++ "foo-bar"');
      expect(searchHits.some((h) => h.entityId === refNode.id)).toBe(true);

      const filteredHits = await repos.searchFts.searchFts(workspace.id, "enforces", {
        spaceIds: [DEFAULT_SPACE_IDS.daily],
        entityType: "document",
        entitySubtype: "article",
      });
      expect(filteredHits.some((h) => h.entityId === article.id)).toBe(true);

      await repos.document.trashDocument(workspace.id, article.id);
      expect(await repos.searchFts.searchFts(workspace.id, "enforces")).toHaveLength(0);

      await repos.document.restoreDocument(workspace.id, article.id);
      expect((await repos.searchFts.searchFts(workspace.id, "enforces")).length).toBeGreaterThan(
        0,
      );
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("supports API tokens, selection-anchored bindings, scope rules, audit logs, buckets, AI settings, and user preferences", async () => {
    await withTestDb(
      async ({ repos, workspace }) => {
      const ts = "2026-11-24T00:00:00.000Z";
      const article = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "UI Design Notes",
        contentMarkdown: "# UI Design Notes\n\nAdopt cosscom/ui Base UI components.\n",
        tags: ["ui"],
        pinned: false,
      });

      const createdToken = await repos.tokenRule.createApiToken(workspace.id, {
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

      const updatedToken = await repos.tokenRule.updateApiToken(workspace.id, createdToken.id, {
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.daily],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      expect(updatedToken.scope.permission).toBe("write");
      const foundByHash = await repos.tokenRule.findApiTokenByHash("sha256_demo_hash");
      expect(foundByHash?.token.scope.permission).toBe("write");
      await repos.tokenRule.touchApiTokenLastUsed(createdToken.id);
      await repos.tokenRule.revokeApiToken(workspace.id, createdToken.id);
      expect((await repos.tokenRule.getApiTokenById(workspace.id, createdToken.id))?.revokedAt).not.toBeNull();

      const binding = await repos.threadBinding.upsertThreadBinding(workspace.id, {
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

      await repos.tokenRule.createProjectScopeRule(workspace.id, {
        matchType: "repo_name",
        pattern: "inkade",
        writableSpaceIds: [DEFAULT_SPACE_IDS.projects],
        readonlySpaceIds: [DEFAULT_SPACE_IDS.research],
        priority: 10,
      });
      await repos.tokenRule.createProjectScopeRule(workspace.id, {
        matchType: "path_glob",
        pattern: "**/personal/**",
        writableSpaceIds: [DEFAULT_SPACE_IDS.daily],
        readonlySpaceIds: [],
        priority: 50,
      });
      expect((await repos.tokenRule.listProjectScopeRules(workspace.id)).map((r) => r.priority)).toEqual([50, 10]);

      const audit = await repos.audit.createAuditLog(workspace.id, {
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
      expect((await repos.audit.getAuditLogById(workspace.id, audit.id))?.reversible).toBe(true);

      const clip = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Sample clip",
        contentMarkdown: "Clipped content body",
        tags: ["clip"],
        pinned: false,
      });
      const att = await repos.attachment.createAttachment(workspace.id, {
        filename: "img.png",
        mimeType: "image/png",
        byteSize: 2048,
        sha256: "abc",
        storageKey: "ws_default/att_1",
      });
      await repos.entityAttachment.bindEntityAttachment(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        entityType: "document",
        entityId: clip.id,
        attachmentId: att.id,
        role: "inline",
      });
      const chunkRows = await repos.ragIndex.replaceEntityChunks(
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
      await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
        {
          chunkId: chunkRows[0]!.id,
          modelKey: "local:local-ngram-128",
          dimensions: 4,
          vector: [0.5, 0.5, 0.5, 0.5],
        },
      ]);
      const buckets = await repos.storageStats.getStorageBuckets(workspace.id);
      expect(buckets.clipCount).toBe(1);
      expect(buckets.attachmentBytes).toBe(2048);

      const updatedAi = await repos.aiConfig.upsertAiSettings(workspace.id, {
        enabled: true,
        provider: "deepseek",
        apiKey: "sk-secret-value-9876",
        temperature: 0.5,
      });
      expect(updatedAi.apiKeyMasked).toBe("sk-...9876");
      const clearedAi = await repos.aiConfig.upsertAiSettings(workspace.id, {
        clearApiKey: true,
      });
      expect(clearedAi.hasApiKey).toBe(false);

      const prefs1 = await repos.preferences.upsertUserPreferences(workspace.id, "user:usr_1", {
        tasks: { viewMode: "board", boardGroupBy: "priority" },
        layout: { workspaceCanvasWidth: "centered" },
      });
      expect(prefs1.preferences.tasks.viewMode).toBe("board");
      const prefs2 = await repos.preferences.upsertUserPreferences(workspace.id, "user:usr_1", {
        tasks: { viewMode: "agenda" },
      });
      expect(prefs2.preferences.tasks.boardGroupBy).toBe("priority");
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("TransactionRunner rolls back failed async multi-repo tx, supports nested savepoints, and paginates >1,000 DocumentSummary rows in SQL", async () => {
    await withTestDb(
      async ({ sqlite, repos, workspace }) => {

      // 1. Async multi-step tx rollback
      let rolledBack = false;
      try {
        await repos.tx.runInTx(async () => {
          await repos.space.createSpace(workspace.id, {
            parentId: null,
            name: "Ephemeral Tx Space",
          });
          throw new Error("boom inside tx");
        });
      } catch {
        rolledBack = true;
      }
      expect(rolledBack).toBe(true);
      const spacesAfter = await repos.space.listSpaces(workspace.id);
      expect(spacesAfter.some((s) => s.name === "Ephemeral Tx Space")).toBe(false);

      // 2. Nested savepoint rollback leaves outer work committed
      await repos.tx.runInTx(async () => {
        await repos.space.createSpace(workspace.id, { parentId: null, name: "Outer Space" });
        try {
          await repos.tx.runInTx(async () => {
            await repos.space.createSpace(workspace.id, { parentId: null, name: "Inner Savepoint Space" });
            throw new Error("inner abort");
          });
        } catch {
          // caught inner failure
        }
      });
      const finalSpaces = await repos.space.listSpaces(workspace.id);
      expect(finalSpaces.some((s) => s.name === "Outer Space")).toBe(true);
      expect(finalSpaces.some((s) => s.name === "Inner Savepoint Space")).toBe(false);

      // 3. >1,000 docs true SQL pagination + lightweight DocumentSummary projection + SQL scope pushdown
      const ts = "2026-11-24T12:00:00.000Z";
      await repos.tx.runInTx(() => {
        const stmt = sqlite.query(
          `INSERT INTO documents (
            id, workspace_id, space_id, kind, title, slug, daily_date,
            content_markdown, content_text, excerpt,
            version, pinned, unread_agent_update, last_edited_by_type, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, 0, 0, 'human', ?, ?)`,
        );
        const rootStmt = sqlite.query(
          "INSERT INTO entity_roots (entity_type, entity_id, workspace_id, space_id) VALUES ('document', ?, ?, ?)",
        );
        const tagStmt = sqlite.query(
          "INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at) VALUES (?, ?, ?, 'document', ?, ?, ?)",
        );
        for (let i = 0; i < 1150; i++) {
          const id = asDocumentId(`doc_bulk_${i.toString().padStart(4, "0")}`);
          const spaceId = i % 2 === 0 ? DEFAULT_SPACE_IDS.research : DEFAULT_SPACE_IDS.projects;
          const kind = i % 3 === 0 ? "clip" : "article";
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
          rootStmt.run(id, workspace.id, spaceId);
          tagStmt.run(`etg_bulk_${i}`, workspace.id, spaceId, id, i % 5 === 0 ? "priority-tag" : "general-tag", ts);
        }
        return Promise.resolve();
      });

      const pageLate = await repos.document.listDocumentSummaries(workspace.id, {
        limit: 100,
        offset: 1050,
      });
      expect(pageLate.length).toBeGreaterThanOrEqual(100);
      const sample = pageLate[0]!;
      expect("contentMarkdown" in sample).toBe(false);
      expect("contentText" in sample).toBe(false);

      const scopedAll = await repos.document.listDocumentSummaries(workspace.id, {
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
      async ({ repos, workspace }) => {
      expect(workspace.ownerUserId).toBe(DEFAULT_LOCAL_OWNER_ID);

      const claimed = await repos.workspace.claimWorkspaceOwnerIfUnset(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_real_owner"),
      );
      expect(claimed.ownerUserId).toBe(asUserId("usr_real_owner"));

      const unclaimedSecond = await repos.workspace.claimWorkspaceOwnerIfUnset(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_other_owner"),
      );
      expect(unclaimedSecond.ownerUserId).toBe(asUserId("usr_real_owner"));

      // System space and visibility != "user" outline docs must not leak in searchOutlineNodes
      await repos.space.createSpace(
        DEFAULT_WORKSPACE_ID,
        {
          parentId: null,
          name: "System Internal",
          slug: "system",
        },
        { id: asSpaceId("_system") },
      );
      const sysSpaceDoc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: asSpaceId("_system"),
        kind: "outline",
        title: "Internal Context",
        contentMarkdown: "",
        tags: ["allowed-tag"],
        pinned: false,
      });
      await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: sysSpaceDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential system-space bullet",
        checked: null,
      });

      const hiddenFlagDoc = await repos.document.createDocument(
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
      await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: hiddenFlagDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential flagged bullet",
        checked: null,
      });

      const allowedDoc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Public Outline Doc",
        contentMarkdown: "",
        tags: ["allowed-tag"],
        pinned: false,
      });
      await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: allowedDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential public-tag bullet",
        checked: null,
      });

      const otherTagDoc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Other Tag Outline Doc",
        contentMarkdown: "",
        tags: ["other-tag"],
        pinned: false,
      });
      await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: otherTagDoc.id,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Confidential other-tag bullet",
        checked: null,
      });

      const hits = await repos.outline.searchOutlineNodes(DEFAULT_WORKSPACE_ID, "Confidential", {
        tagAllowlist: ["allowed-tag"],
      });
      expect(hits.map((h) => h.documentId)).toEqual([allowedDoc.id]);
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("keeps outline checklist nodes strictly isolated from first-class tasks table", async () => {
    await withTestDb(
      async ({ sqlite, repos }) => {
      const outlineDoc = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Pure Checklist Isolation Spec",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const nodeA = await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Local checklist Alpha",
        checked: false,
      });
      const nodeB = await repos.outline.createOutlineNode(DEFAULT_WORKSPACE_ID, {
        documentId: outlineDoc.id,
        parentNodeId: null,
        contentMarkdown: "Local checklist Beta",
        checked: false,
      });

      const tasksCountBefore = sqlite.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM tasks").get()?.cnt;
      expect(tasksCountBefore).toBe(0);

      const futureTs = "2099-01-01T00:00:00.000Z";
      const updated = await repos.outline.updateOutlineNode(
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
      const nodes = await repos.outline.listOutlineNodes(outlineDoc.id);
      expect(nodes.find((n) => n.id === nodeB.id)?.contentMarkdown).toBe("Local checklist Beta");
      },
      { dailyDate: "2026-11-24" },
    );
  });

  test("findDocumentBySourceUrl performs indexed exact/normalized URL lookup with SQL scope pushdown", async () => {
    await withTestDb(
      async ({ repos }) => {
      const clipResearch = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "clip",
        title: "Normalized URL Clip",
        contentMarkdown: "Body 1",
        sourceUrl: "https://Example.COM/articles/42/?utm_source=x&b=2&a=1#frag",
        tags: ["public"],
        pinned: false,
      });
      const clipInbox = await repos.document.createDocument(DEFAULT_WORKSPACE_ID, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "clip",
        title: "Scoped Secret Clip",
        contentMarkdown: "Body 2",
        sourceUrl: "https://example.com/secret",
        tags: ["private"],
        pinned: false,
      });

      const foundNormalized = await repos.document.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/articles/42?a=1&b=2",
        { kind: "clip", matchNormalized: true },
      );
      expect(foundNormalized?.id).toBe(clipResearch.id);

      const foundExact = await repos.document.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
      );
      expect(foundExact?.id).toBe(clipInbox.id);

      const deniedBySpace = await repos.document.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
        { spaceIds: [DEFAULT_SPACE_IDS.research], matchNormalized: true },
      );
      expect(deniedBySpace).toBeNull();

      const deniedByTag = await repos.document.findDocumentBySourceUrl(
        DEFAULT_WORKSPACE_ID,
        "https://example.com/secret",
        { tagAllowlist: ["public"], matchNormalized: true },
      );
      expect(deniedByTag).toBeNull();
      },
      { dailyDate: "2026-11-24" },
    );
  });
});
