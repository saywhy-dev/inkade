import { describe, expect, test } from "bun:test";
import { withTestDb } from "./test-helpers/sqlite-harness.ts";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "./seed.ts";

describe("P1-17 persisted seed identity and original fingerprints", () => {
  test("default seed records two identities that match their untouched documents", async () => {
    await withTestDb(async (ctx) => {
      const identities = await ctx.kernel.proseTree.listDocumentSeedIdentities(ctx.workspace.id);
      expect(identities).toHaveLength(2);
      expect(identities.map((identity) => identity.seedVersion)).toEqual([1, 1]);
      expect(identities.map((identity) => identity.seedKey).sort()).toEqual([
        "daily-outline:2026-11-26",
        "welcome-to-inkade",
      ]);
      for (const identity of identities) {
        expect(
          await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(
            ctx.workspace.id,
            identity.documentId,
          ),
        ).toBe(true);
        expect(identity.contentSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(identity.outlineSha256).toMatch(/^[0-9a-f]{64}$/);
      }
    });
  });

  test("body, title and outline-node edits permanently invalidate the seed fingerprint", async () => {
    await withTestDb(async (ctx) => {
      const identities = await ctx.kernel.proseTree.listDocumentSeedIdentities(ctx.workspace.id);
      const welcome = identities.find((identity) => identity.seedKey === "welcome-to-inkade")!;
      const daily = identities.find((identity) => identity.seedKey.startsWith("daily-outline:"))!;

      await ctx.kernel.proseTree.updateDocument(
        ctx.workspace.id,
        welcome.documentId,
        { contentMarkdown: "User rewrote this document" },
        { actorType: "human" },
      );
      expect(
        await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(ctx.workspace.id, welcome.documentId),
      ).toBe(false);

      const second = await ctx.kernel.proseTree.updateDocument(
        ctx.workspace.id,
        welcome.documentId,
        { title: "My Welcome" },
        { actorType: "human" },
      );
      expect(second.version).toBeGreaterThan(1);
      expect(
        await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(ctx.workspace.id, welcome.documentId),
      ).toBe(false);

      await ctx.kernel.proseTree.createOutlineNode(ctx.workspace.id, {
        documentId: daily.documentId,
        parentNodeId: null,
        contentMarkdown: "user node",
        checked: null,
        collapsed: false,
        authorType: "human",
      });
      expect(
        await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(ctx.workspace.id, daily.documentId),
      ).toBe(false);
    });
  });

  test("a tag edit alone invalidates the seed identity", async () => {
    await withTestDb(async (ctx) => {
      const identities = await ctx.kernel.proseTree.listDocumentSeedIdentities(ctx.workspace.id);
      const welcome = identities.find((identity) => identity.seedKey === "welcome-to-inkade")!;
      await ctx.kernel.proseTree.addDocumentTags(ctx.workspace.id, welcome.documentId, ["user-tag"]);
      expect(
        await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(ctx.workspace.id, welcome.documentId),
      ).toBe(false);
    });
  });

  test("structure-only seed creates the workspace shell with zero documents and zero seed identities", async () => {
    await withTestDb(
      async (ctx) => {
        expect(
          await ctx.kernel.proseTree.listDocuments(ctx.workspace.id, { limit: null }),
        ).toHaveLength(0);
        expect(await ctx.kernel.proseTree.listDocumentSeedIdentities(ctx.workspace.id)).toHaveLength(0);
        expect(await ctx.kernel.workspaceAuth.listSpaces(ctx.workspace.id)).toHaveLength(4);

        const userDoc = await ctx.kernel.proseTree.createDocument(
          ctx.workspace.id,
          {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Welcome to Inkade",
            slug: "welcome-to-inkade",
            contentMarkdown: "Hand written",
          },
          { actorType: "human" },
        );
        expect(
          await ctx.kernel.proseTree.matchesDocumentSeedFingerprint(ctx.workspace.id, userDoc.id),
        ).toBe(false);
        expect(await ctx.kernel.proseTree.listDocumentSeedIdentities(ctx.workspace.id)).toHaveLength(0);
        expect(ctx.workspace.id).toBe(DEFAULT_WORKSPACE_ID);
      },
      { skipSeed: false, seedMode: "structure_only" },
    );
  });
});
