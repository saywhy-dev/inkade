import { describe, expect, test } from "bun:test";
import { asSpaceId, type ExtractedWikilink } from "@inkade/core";
import { withTestDb } from "../../test-helpers/sqlite-harness.ts";
import {
  replaceOutgoingEntityLinksSync,
  resolveSameSpacePendingLinksSync,
} from "./helpers/links.ts";

function wikilink(target: string, snippet = `context ${target}`): ExtractedWikilink {
  return {
    raw: `[[${target}]]`,
    targetSlugOrTitle: target,
    anchorText: target,
    alias: null,
    contextSnippet: snippet,
  };
}

describe("entity link helpers", () => {
  test("keeps derived link ids stable across re-sync and resolves same-space pending links", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const spaceId = asSpaceId("spc_research");
      const target = await ctx.kernel.proseTree.createDocument(workspaceId, {
        spaceId,
        kind: "article",
        title: "Target Doc",
        contentMarkdown: "body",
      });
      const source = await ctx.kernel.proseTree.createDocument(workspaceId, {
        spaceId,
        kind: "article",
        title: "Source Doc",
        contentMarkdown: "see [[Target Doc]]",
      });
      const params = {
        workspaceId,
        srcType: "document" as const,
        srcId: source.id,
        srcSpaceId: spaceId,
        extracted: [wikilink("Target Doc")],
      };
      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, params);
      const first = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(first).toHaveLength(1);
      const firstId = first[0]?.id;
      expect(first[0]?.dstId).toBe(target.id);

      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, params);
      const second = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(second).toHaveLength(1);
      expect(second[0]?.id).toBe(firstId);

      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
        ...params,
        extracted: [wikilink("Target Doc", "changed context")],
      });
      const third = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(third).toHaveLength(1);
      expect(third[0]?.id).toBe(firstId);

      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
        ...params,
        extracted: [wikilink("Future Note")],
      });
      const pending = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(pending).toHaveLength(1);
      expect(pending[0]?.dstId).toBeNull();

      const resolved = resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, {
        id: target.id,
        spaceId,
        slug: "target-doc",
        title: "Future Note",
      });
      expect(resolved).toHaveLength(1);
      expect(resolved[0]?.srcId).toBe(source.id);
      const relinked = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(relinked[0]?.dstId).toBe(target.id);

      const unrelated = resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, {
        id: target.id,
        spaceId,
        slug: "",
        title: "",
      });
      expect(unrelated).toEqual([]);
    });
  });

  test("preserves existing link ID on anchor update, updates srcSpaceId on space move, and deletes stale links", async () => {
    await withTestDb(async (ctx) => {
      const workspaceId = ctx.workspace.id;
      const spaceA = asSpaceId("spc_research");
      const spaceB = asSpaceId("spc_notes");
      await ctx.kernel.workspaceAuth.createSpace(workspaceId, { name: "Notes", slug: "notes" }, { id: spaceB });
      const target = await ctx.kernel.proseTree.createDocument(workspaceId, {
        spaceId: spaceA,
        kind: "article",
        title: "Alpha Target",
        contentMarkdown: "body",
      });
      const source = await ctx.kernel.proseTree.createDocument(workspaceId, {
        spaceId: spaceA,
        kind: "article",
        title: "Alpha Source",
        contentMarkdown: "see [[Alpha Target]]",
      });

      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
        workspaceId,
        srcType: "document",
        srcId: source.id,
        srcSpaceId: spaceA,
        extracted: [wikilink("Alpha Target", "ctx one"), wikilink("Second Note", "ctx two")],
      });
      const initial = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(initial).toHaveLength(2);
      const alphaLink = initial.find((l) => l.dstId === target.id);
      if (!alphaLink) {
        throw new Error("Expected initial link to target document");
      }

      // Same target with changed anchor + moved srcSpaceId keeps ID and updates srcSpaceId; removed link is deleted.
      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
        workspaceId,
        srcType: "document",
        srcId: source.id,
        srcSpaceId: spaceB,
        allowCrossSpace: true,
        extracted: [wikilink("Alpha Target", "ctx updated")],
      });
      const updated = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(updated).toHaveLength(1);
      expect(updated[0]?.id).toBe(alphaLink.id);
      expect(updated[0]?.srcSpaceId).toBe(spaceB);
      expect(updated[0]?.anchor?.contextSnippet).toBe("ctx updated");

      // Null unresolved key still matches when dstId matches.
      ctx.sqlite
        .query("UPDATE entity_links SET dst_unresolved_key = NULL WHERE id = ?")
        .run(alphaLink.id);
      replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
        workspaceId,
        srcType: "document",
        srcId: source.id,
        srcSpaceId: spaceB,
        allowCrossSpace: true,
        extracted: [wikilink("Alpha Target", "ctx updated")],
      });
      const matchedByDstId = await ctx.kernel.object.listLinks(workspaceId, {
        srcType: "document",
        srcId: source.id,
      });
      expect(matchedByDstId).toHaveLength(1);
      expect(matchedByDstId[0]?.id).toBe(alphaLink.id);
    });
  });
});
