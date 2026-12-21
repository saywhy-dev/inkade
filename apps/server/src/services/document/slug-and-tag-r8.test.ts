import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  compileObjectQueryToSql,
  computeScopeHash,
  createClientDeterministicId,
  createDocumentInputSchema,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  intersectTokenScopes,
  normalizeQueryTags,
  tokenScopeSchema,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type Space,
  type TokenScope,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  DEFAULT_WORKSPACE_ID,
} from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  connectMcpClient,
  makeOwnerPrincipal,
  startTestServer,
} from "../../test/harness.ts";
import { isChangelogDeleteVisible } from "../sync/pull/scope.ts";
import { handleEntityKernelSyncOp } from "../sync/sync-push-entity-kernel.ts";
import { handleWorkspaceTagUpsert } from "../sync/sync-push-workspace-entities.ts";
import type { Principal } from "../../types.ts";

afterEach(cleanupAllTestServers);

const SANITIZED_SLUG_CONFLICT = "Document slug is already in use in this space";

function makeTokenPrincipal(scope: TokenScope, tokenId = "tok_r8_restricted"): Principal {
  const id = asApiTokenId(tokenId);
  return {
    kind: "token",
    tokenId: id,
    tokenName: "r8-restricted",
    workspaceId: DEFAULT_WORKSPACE_ID,
    scope,
    actorType: "agent",
    actorId: id,
  };
}

function assertNoLeakInConflict(
  err: unknown,
  forbiddenValues: readonly string[],
): void {
  expect(err).toBeInstanceOf(InkadeError);
  const inkErr = err as InkadeError;
  expect(inkErr.code).toBe("CONFLICT");
  expect(inkErr.message).toBe(SANITIZED_SLUG_CONFLICT);
  expect(inkErr.message).not.toMatch(/-\d+\b/);
  const serialized = JSON.stringify({
    message: inkErr.message,
    details: inkErr.details ?? null,
  });
  for (const secret of forbiddenValues) {
    expect(serialized).not.toContain(secret);
  }
}

describe("B4 (#8) — slug normalization, strict conflict, >500 MCP upsert, retry & zero leak", () => {
  test("explicit slug normalizes, rejects invalid '///' with 400, rejects duplicates with sanitized 409 (no -2), and omitted slug uses non-sequential suffix", async () => {
    expect(
      createDocumentInputSchema.safeParse({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Invalid Slug",
        slug: "///",
      }).success,
    ).toBe(false);

    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-b4-slug-" });
    const owner = makeOwnerPrincipal();
    const ownerSdk = createInkadeClient({ baseUrl });

    // REST rejects "///" with 400 VALIDATION_ERROR
    const invalidRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Bad Slug",
        slug: "///",
      }),
    });
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { error?: { code?: string } };
    expect(invalidBody.error?.code).toBe("VALIDATION_ERROR");

    // Explicit slug normalizes "  My RoadMap!! " -> "my-roadmap"
    const first = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Secret Roadmap Title",
      slug: "  My RoadMap!! ",
      contentMarkdown: "Initial body",
      tags: ["internal-tag"],
    });
    expect(first.slug).toBe("my-roadmap");

    // Repeating with exact or uppercase equivalent fails 409 with sanitized message, no -2 suffix
    for (const dupSlug of ["my-roadmap", "MY ROADMAP"]) {
      const dupRes = await fetch(`${baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Duplicate attempt",
          slug: dupSlug,
        }),
      });
      expect(dupRes.status).toBe(409);
      const dupBody = (await dupRes.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      expect(dupBody.error?.code).toBe("CONFLICT");
      expect(dupBody.error?.message).toBe(SANITIZED_SLUG_CONFLICT);
      expect(JSON.stringify(dupBody)).not.toContain(first.id);
      expect(JSON.stringify(dupBody)).not.toContain("Secret Roadmap Title");
      expect(JSON.stringify(dupBody)).not.toContain("internal-tag");
    }

    // Cross-space D1 Option A: same slug in another space succeeds independently
    const otherSpaceDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Projects Roadmap",
      slug: "my-roadmap",
      contentMarkdown: "Space B body",
    });
    expect(otherSpaceDoc.slug).toBe("my-roadmap");
    expect(otherSpaceDoc.spaceId).toBe(DEFAULT_SPACE_IDS.projects);

    // Trash semantics: trashed doc does not occupy active slug; restoring colliding doc returns 409
    await instance.services.document.trashDocument(owner, first.id);
    const replacement = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Replacement Roadmap",
      slug: "my-roadmap",
      contentMarkdown: "Replacement body",
    });
    expect(replacement.slug).toBe("my-roadmap");
    expect(replacement.id).not.toBe(first.id);

    let restoreErr: unknown;
    try {
      await instance.services.document.restoreDocument(owner, first.id);
    } catch (err) {
      restoreErr = err;
    }
    assertNoLeakInConflict(restoreErr, [replacement.id, "Replacement Roadmap"]);

    // Omitted slug collision uses non-sequential short docId suffix (never -2 / -3)
    const auto1 = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Auto Note",
      contentMarkdown: "first",
    });
    const auto2 = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Auto Note",
      contentMarkdown: "second",
    });
    expect(auto1.slug).toBe("auto-note");
    expect(auto2.slug).toBe(`auto-note-${auto2.id.slice(-6).toLowerCase()}`);
    expect(auto2.slug).not.toBe("auto-note-2");
  });

  test("MCP upsert_document and resolveDocumentRefForMcp handle >500 docs and concurrent race with 1 bounded retry", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-b4-mcp500-" });

    const beforeCount =
      instance.sqlite
        .query<{ c: number }, [string, string]>(
          "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL",
        )
        .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research)?.c ?? 0;

    // Seed 520 filler docs directly via SQL inside the single space so target is past offset 500
    const tsOld = "2025-01-01T00:00:00.000Z";
    const tsNew = "2026-01-01T00:00:00.000Z";
    await instance.kernel.tx.runInTx(() => {
      const insertObj = instance.sqlite.query(
        `INSERT INTO objects (id, type_id, workspace_id, space_id, title, summary, trust_tier, visibility, data_json, created_at, updated_at)
         VALUES (?, 'document', ?, ?, ?, '', 'owner_authored', 'user', '{}', ?, ?)`,
      );
      const insertDoc = instance.sqlite.query(
        `INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, visibility, trust_tier, content_markdown, content_text, excerpt, version, pinned, unread_agent_update, last_edited_by_type, created_at, updated_at)
         VALUES (?, ?, ?, 'article', ?, ?, 'user', 'owner_authored', 'filler', 'filler', 'filler', 1, 0, 0, 'human', ?, ?)`,
      );
      for (let i = 0; i < 520; i += 1) {
        const id = asDocumentId(`doc_fill_${String(i).padStart(4, "0")}`);
        insertObj.run(id, DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research, `Filler ${i}`, tsNew, tsNew);
        insertDoc.run(id, DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research, `Filler ${i}`, `filler-${i}`, tsNew, tsNew);
      }
      // Target doc has older updated_at so listDocuments(limit:500) ordered by updated_at DESC misses it
      insertObj.run("doc_deep_target", DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research, "Deep Target", tsOld, tsOld);
      insertDoc.run("doc_deep_target", DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research, "Deep Target", "deep-target", tsOld, tsOld);
      return Promise.resolve();
    });

    const mcp = await connectMcpClient(baseUrl);
    const mcpRace = await connectMcpClient(baseUrl);
    try {
      const gotRef = await mcp.client.callTool({
        name: "get_document",
        arguments: { documentId: "research/deep-target" },
      });
      expect(gotRef.isError).toBeFalsy();
      expect((gotRef.structuredContent as { document: { id: string } }).document.id).toBe(
        "doc_deep_target",
      );

      const upserted = await mcp.client.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "Deep Target",
          title: "Deep Target Updated",
          contentMarkdown: "Updated past 500",
        },
      });
      expect(upserted.isError).toBeFalsy();
      const payload = upserted.structuredContent as {
        action: string;
        document: { id: string; version: number; slug: string };
      };
      expect(payload.action).toBe("updated");
      expect(payload.document.id).toBe("doc_deep_target");
      expect(payload.document.version).toBe(2);
      expect(payload.document.slug).toBe("deep-target");

      // Concurrent race across two MCP clients targeting the same new explicit slug
      const [race1, race2] = await Promise.all([
        mcp.client.callTool({
          name: "upsert_document",
          arguments: {
            spaceId: DEFAULT_SPACE_IDS.projects,
            slug: "race-slug",
            title: "Race Winner A",
            contentMarkdown: "v1-a",
          },
        }),
        mcpRace.client.callTool({
          name: "upsert_document",
          arguments: {
            spaceId: DEFAULT_SPACE_IDS.projects,
            slug: "race-slug",
            title: "Race Winner B",
            contentMarkdown: "v1-b",
          },
        }),
      ]);
      expect(race1.isError).toBeFalsy();
      expect(race2.isError).toBeFalsy();
      const p1 = race1.structuredContent as { action: string; document: { id: string } };
      const p2 = race2.structuredContent as { action: string; document: { id: string } };
      expect(p1.document.id).toBe(p2.document.id);
      expect([p1.action, p2.action].sort()).toEqual(["created", "updated"]);
      const raceCount = instance.sqlite
        .query<{ c: number }, [string, string]>(
          "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = 'race-slug'",
        )
        .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.projects);
      expect(raceCount?.c).toBe(1);
    } finally {
      await Promise.all([mcp.close(), mcpRace.close()]);
    }

    // Verify total count in research increased by exactly 521 (no duplicate doc created)
    const countRow = instance.sqlite
      .query<{ c: number }, [string, string]>(
        "SELECT COUNT(*) AS c FROM documents WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL",
      )
      .get(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research);
    expect(countRow?.c).toBe(beforeCount + 521);
  });

  test("hidden or out-of-scope slug conflict leaks nothing and resolveDocumentRefForMcp ignores invisible duplicate", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-b4-leak-" });
    const owner = makeOwnerPrincipal();
    const ownerSdk = createInkadeClient({ baseUrl });

    // 1. system_hidden doc occupies "hidden-slug" in research
    const hiddenDoc = await instance.kernel.proseTree.createDocument(
      DEFAULT_WORKSPACE_ID,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "TOP_SECRET_SYSTEM_TITLE",
        slug: "hidden-slug",
        contentMarkdown: "hidden",
        tags: ["SECRET_TAG_INTERNAL"],
      },
      { visibility: "system_hidden" },
    );

    // 2. Tag-restricted doc occupies "shared-ref-slug" in projects, visible doc in research
    const secretProjectDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "TOP_SECRET_PROJ_TITLE",
      slug: "shared-ref-slug",
      contentMarkdown: "secret",
      tags: ["private-only"],
    });
    const visibleResearchDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Visible Work Doc",
      slug: "shared-ref-slug",
      contentMarkdown: "visible",
      tags: ["work"],
    });

    const restrictedTok = await ownerSdk.tokens.create({
      name: "r8-restricted-mcp",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.projects],
        includeDescendants: true,
        tagAllowlist: ["work"],
        denyHardDelete: true,
      },
    });
    const mcp = await connectMcpClient(baseUrl, { token: restrictedTok.rawToken });
    try {
      const hiddenRes = await mcp.client.callTool({
        name: "upsert_document",
        arguments: {
          spaceId: DEFAULT_SPACE_IDS.research,
          slug: "hidden-slug",
          title: "Attempt",
          tags: ["work"],
        },
      });
      expect(hiddenRes.isError).toBe(true);
      const hiddenText = JSON.stringify(hiddenRes);
      expect(hiddenText).toContain("CONFLICT");
      expect(hiddenText).toContain(SANITIZED_SLUG_CONFLICT);
      for (const secret of [
        hiddenDoc.id,
        "TOP_SECRET_SYSTEM_TITLE",
        "SECRET_TAG_INTERNAL",
        DEFAULT_SPACE_IDS.research,
        "system_hidden",
      ]) {
        expect(hiddenText).not.toContain(secret);
      }

      // Resolving "shared-ref-slug" across both spaces must return the single visible doc, NOT Ambiguous
      const resolved = await mcp.client.callTool({
        name: "get_document",
        arguments: { documentId: "shared-ref-slug" },
      });
      expect(resolved.isError).toBeFalsy();
      const gotId = (resolved.structuredContent as { document: { id: string } }).document.id;
      expect(gotId).toBe(visibleResearchDoc.id);
      expect(gotId).not.toBe(secretProjectDoc.id);
    } finally {
      await mcp.close();
    }
  });
});

describe("B4 (R8) — tag normalization, D4 fail-closed tagAllowlist, rename collision & scopeHash", () => {
  test("scopeHash, tokenScopeSchema, query compiler & tagAllowlist normalize consistently and enforce D4 Option 1 (no prefix escalation)", async () => {
    const baseScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    };

    // scopeHash normalization for tags & entity types
    expect(computeScopeHash({ ...baseScope, tagAllowlist: ["#Work", "work"] })).toBe(
      computeScopeHash({ ...baseScope, tagAllowlist: ["work"] }),
    );
    expect(
      computeScopeHash({ ...baseScope, allowedEntityTypes: ["custom:*", "custom:invoice"] }),
    ).toBe(computeScopeHash({ ...baseScope, allowedEntityTypes: ["custom:*"] }));

    // tokenScopeSchema normalizes and deduplicates, rejects blank / bare "#"
    const parsedScope = tokenScopeSchema.parse({ ...baseScope, tagAllowlist: [" #Work ", "WORK"] });
    expect(parsedScope.tagAllowlist).toEqual(["work"]);
    expect(tokenScopeSchema.safeParse({ ...baseScope, tagAllowlist: ["   "] }).success).toBe(false);
    expect(tokenScopeSchema.safeParse({ ...baseScope, tagAllowlist: ["#"] }).success).toBe(false);

    // normalizeQueryTags lowercases & strips "#"
    expect(normalizeQueryTags(["#Work", "WORK", " #Eng/Core "])).toEqual(["work", "eng/core"]);

    // D4 Option 1: evaluateScopeAccess & intersectTokenScopes exact normalized equality (no eng -> eng/secret escalation)
    const spaces: readonly Pick<Space, "id" | "parentId">[] = [
      { id: DEFAULT_SPACE_IDS.research, parentId: null },
    ];
    const engScope: TokenScope = { ...baseScope, tagAllowlist: ["eng"] };
    expect(
      evaluateScopeAccess(
        engScope,
        "read",
        { entityType: "document", spaceId: DEFAULT_SPACE_IDS.research, tags: ["#ENG"] },
        spaces,
      ).allowed,
    ).toBe(true);
    expect(
      evaluateScopeAccess(
        engScope,
        "read",
        { entityType: "document", spaceId: DEFAULT_SPACE_IDS.research, tags: ["eng/secret"] },
        spaces,
      ).allowed,
    ).toBe(false);
    expect(
      intersectTokenScopes(
        { ...baseScope, tagAllowlist: ["#Work", "Ops"] },
        { ...baseScope, tagAllowlist: ["work"] },
        spaces,
      ).tagAllowlist,
    ).toEqual(["work"]);
    expect(
      intersectTokenScopes(
        { ...baseScope, tagAllowlist: ["eng"] },
        { ...baseScope, tagAllowlist: ["eng/secret"] },
        spaces,
      ).tagAllowlist,
    ).toEqual([]);

    // query compiler uses LOWER(et.tag_key) IN (...)
    const compiled = compileObjectQueryToSql(
      { entityTypes: ["document"], tags: ["#Work"], limit: 10 },
      { workspaceId: DEFAULT_WORKSPACE_ID, tagAllowlist: ["#WORK"] },
      "server",
    );
    expect(compiled.sql).toContain("LOWER(et.tag_key) IN (?)");
    expect(compiled.params).toContain("work");

    // pull/scope changelog visibility: D4 Option 1 exact normalized equality
    expect(
      isChangelogDeleteVisible(
        {
          workspaceId: DEFAULT_WORKSPACE_ID,
          syncSeq: 1,
          entityType: "workspace_tag",
          entityId: "eng/secret",
          op: "del",
          scopeRootType: "workspace_tag",
          scopeRootId: "eng/secret",
          spaceId: null,
          entitySubtype: null,
          visibility: null,
          occurredAt: new Date().toISOString(),
          prevSpaceId: null,
          prevSpaceIds: [],
          prevSubtypes: [],
          prevTags: [],
          prevTrustTiers: null,
        },
        { allowedSpaceIds: "*", tagAllowlist: ["eng"], principalKey: "k" },
      ),
    ).toBe(false);

    // Sync push entity kernel & workspace_tag reject eng/secret for tagAllowlist: ["eng"]
    const { instance } = await startTestServer({ prefix: "inkade-b4-d4-" });
    const engPrincipal = makeTokenPrincipal(engScope, "tok_eng_only");
    let kernelErr: unknown;
    try {
      await handleEntityKernelSyncOp(
        { kernel: instance.kernel, sseHub: instance.sseHub, documentService: instance.services.document } as never,
        engPrincipal,
        {
          op: "relation.mutate",
          relation: "entity_tag",
          action: "attach",
          entityId: createClientDeterministicId(ID_PREFIXES.entityTag),
          targetType: "document",
          targetId: asDocumentId("doc_dummy"),
          tagKey: "eng/secret",
        },
      );
    } catch (err) {
      kernelErr = err;
    }
    expect(kernelErr).toBeInstanceOf(InkadeError);
    expect((kernelErr as InkadeError).code).toBe("FORBIDDEN");

    let wsTagErr: unknown;
    try {
      await handleWorkspaceTagUpsert(
        { kernel: instance.kernel, sseHub: instance.sseHub, documentService: instance.services.document } as never,
        engPrincipal,
        {
          op: "object.upsert",
          entityType: "workspace_tag",
          entityId: "eng/secret",
          payload: { displayName: "Secret" },
        },
      );
    } catch (err) {
      wsTagErr = err;
    }
    expect(wsTagErr).toBeInstanceOf(InkadeError);
    expect((wsTagErr as InkadeError).code).toBe("FORBIDDEN");
  });

  test("case-insensitive tag writes avoid spurious version bumps, saved views normalize tags, renameOrMergeTag atomically resolves case collisions, and tag-service blocks outline_node/custom:* out-of-scope rename", async () => {
    const { instance } = await startTestServer({ prefix: "inkade-b4-tag-surfaces-" });
    const owner = makeOwnerPrincipal();

    // 1. Write & no spurious version bump when changing only casing / "#" prefix
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tag Surface Doc",
      contentMarkdown: "Discussing #Foo inline.",
      tags: ["#Foo"],
    });
    expect(doc.version).toBe(1);
    const untouched = await instance.services.document.updateDocument(owner, doc.id, {
      tags: ["foo"],
    });
    expect(untouched.version).toBe(1);

    // 2. Saved View normalizes tag filter, taskFilter.tag, and rules[dimId="tag"].values
    const view = await instance.services.savedView.createView(owner, {
      name: "Work View",
      filter: {
        tag: "#Foo",
        taskFilter: { tag: "  #FOO  " },
        rules: [{ dimId: "tag", operator: "is_any_of", values: ["#Foo", "foo"] }],
      },
    });
    expect(view.filter.tag).toBe("foo");
    expect(view.filter.taskFilter?.tag).toBe("foo");
    expect(view.filter.rules?.[0]?.values).toEqual(["foo"]);

    // 3. API token with uppercase tagAllowlist stored historically
    const tok = await instance.services.token.createToken(owner, {
      name: "tag-rename-token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["foo"],
        denyHardDelete: true,
      },
    });
    // Simulate legacy uppercase stored tag_key / token scopeJson
    instance.sqlite
      .query("UPDATE api_tokens SET scope_json = ? WHERE id = ?")
      .run(
        JSON.stringify({ ...tok.token.scope, tagAllowlist: ["Foo"] }),
        tok.token.id,
      );
    // Simulate legacy case collision row in entity_tags on the same doc: both "Foo" and "FOO"
    instance.sqlite
      .query(
        `INSERT INTO entity_tags (id, workspace_id, space_id, entity_type, entity_id, tag_key, created_at)
         VALUES ('etg_legacy_upper', ?, ?, 'document', ?, 'FOO', '2026-01-01T00:00:00.000Z')`,
      )
      .run(DEFAULT_WORKSPACE_ID, DEFAULT_SPACE_IDS.research, doc.id);

    // Atomic renameOrMergeTag merges Foo/FOO -> bar without hitting idx_entity_tags_active
    await instance.kernel.object.renameOrMergeTag(DEFAULT_WORKSPACE_ID, "foo", "bar");

    const activeTagRows = instance.sqlite
      .query<{ tag_key: string }, [string, string]>(
        "SELECT tag_key FROM entity_tags WHERE workspace_id = ? AND entity_id = ? AND deleted_at IS NULL",
      )
      .all(DEFAULT_WORKSPACE_ID, doc.id);
    expect(activeTagRows.map((r) => r.tag_key)).toEqual(["bar"]);

    const updatedDoc = await instance.kernel.proseTree.getDocumentById(
      DEFAULT_WORKSPACE_ID,
      doc.id,
    );
    expect((updatedDoc as DocumentRecord).contentMarkdown).toContain("#bar");

    const updatedView = await instance.services.savedView.getView(owner, view.id);
    expect(updatedView.filter.tag).toBe("bar");
    expect(updatedView.filter.taskFilter?.tag).toBe("bar");
    expect(updatedView.filter.rules?.[0]?.values).toEqual(["bar"]);

    const updatedToken = await instance.kernel.workspaceAuth.getApiTokenById(
      DEFAULT_WORKSPACE_ID,
      tok.token.id,
    );
    expect(updatedToken?.scope.tagAllowlist).toEqual(["bar"]);

    // 4. tag-service assertAllTaggedEntitiesMutable checks outline_node (not just doc/task/project)
    const outlineInProjects = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "outline",
      title: "Hidden Space Outline",
      contentMarkdown: "",
    });
    const outOfScopeNode = await instance.kernel.proseTree.createOutlineNode(
      DEFAULT_WORKSPACE_ID,
      {
        documentId: outlineInProjects.id,
        parentNodeId: null,
        contentMarkdown: "Node with shared tag",
      },
    );
    await instance.services.tag.attachTag(owner, {
      entityType: "outline_node",
      entityId: outOfScopeNode.id,
      tagKey: "shared-node-tag",
    });
    const researchOnly = makeTokenPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["shared-node-tag"],
      denyHardDelete: true,
    });
    let renameNodeBlocked = false;
    try {
      await instance.services.tag.updateTag(researchOnly, "shared-node-tag", {
        renameTo: "renamed-node-tag",
      });
    } catch (err) {
      renameNodeBlocked = err instanceof InkadeError && err.code === "FORBIDDEN";
    }
    expect(renameNodeBlocked).toBe(true);

    // 5. Move document into a space where its slug is already active -> sanitized 409 CONFLICT
    const slugSrc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Move Slug Src",
      slug: "move-clash",
      contentMarkdown: "src",
    });
    const slugDst = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Move Slug Dst Secret",
      slug: "move-clash",
      contentMarkdown: "dst",
    });
    let moveErr: unknown;
    try {
      await instance.services.document.updateDocument(owner, slugSrc.id, {
        spaceId: DEFAULT_SPACE_IDS.projects,
      });
    } catch (err) {
      moveErr = err;
    }
    assertNoLeakInConflict(moveErr, [slugDst.id, "Move Slug Dst Secret"]);

    // 6. Sync push document.patch addTags/removeTags normalize case & "#" prefix
    const syncDoc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Sync Tag Patch Doc",
      contentMarkdown: "body",
      tags: ["Alpha"],
    });
    const patchRes = await instance.services.syncPush.push(owner, {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      clientId: "cli_tag_patch",
      mutations: [
        {
          mutationId: "mut_tag_patch_1",
          clientId: "cli_tag_patch",
          clientSeq: 1,
          partitionKey: `doc:${syncDoc.id}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "document",
            entityId: syncDoc.id,
            patch: {
              removeTags: ["#alpha"],
              addTags: ["#Beta", "beta"],
            },
          },
        },
      ],
    });
    expect(patchRes.results[0]?.status).toBe("applied");
    const afterSyncPatch = await instance.services.document.getDocument(owner, syncDoc.id);
    expect(afterSyncPatch.tags.map((t) => t.toLowerCase())).toEqual(["beta"]);
  });
});
