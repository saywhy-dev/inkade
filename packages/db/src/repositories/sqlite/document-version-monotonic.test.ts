import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import { withTestDb } from "../../test-helpers/sqlite-harness.ts";

describe("document version monotonicity", () => {
  test("metadata-only updates advance version without creating a markdown revision", async () => {
    await withTestDb(async ({ repos, workspace }) => {
      const created = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Version baseline",
        contentMarkdown: "# Version baseline\n\nBody.",
      });
      expect(created.version).toBe(1);

      const revisionsBefore = await repos.revisionLink.listRevisions(created.id);

      const retitled = await repos.document.updateDocument(
        workspace.id,
        created.id,
        { title: "Version baseline renamed", expectedVersion: created.version },
        { actorType: "human" },
      );
      expect(retitled.title).toBe("Version baseline renamed");
      expect(retitled.version).toBe(created.version + 1);
      expect(await repos.revisionLink.listRevisions(created.id)).toHaveLength(
        revisionsBefore.length,
      );

      const pinned = await repos.document.updateDocument(
        workspace.id,
        created.id,
        { pinned: true, expectedVersion: retitled.version },
        { actorType: "human" },
      );
      expect(pinned.pinned).toBe(true);
      expect(pinned.version).toBe(retitled.version + 1);

      const noop = await repos.document.updateDocument(
        workspace.id,
        created.id,
        { title: pinned.title, expectedVersion: pinned.version },
        { actorType: "human" },
      );
      expect(noop.version).toBe(pinned.version);

      // A stale expectedVersion must now be rejected even for title-only patches.
      let conflict = false;
      try {
        await repos.document.updateDocument(
          workspace.id,
          created.id,
          { title: "stale overwrite", expectedVersion: created.version },
          { actorType: "human" },
        );
      } catch (error) {
        conflict =
          error instanceof Error && "code" in error && error.code === "VERSION_CONFLICT";
      }
      expect(conflict).toBe(true);
    });
  });

  test("markdown updates still record exactly one revision per accepted version", async () => {
    await withTestDb(async ({ repos, workspace }) => {
      const created = await repos.document.createDocument(workspace.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Markdown revisions",
        contentMarkdown: "# Markdown revisions\n\nFirst.",
      });
      const revisionsBefore = await repos.revisionLink.listRevisions(created.id);

      const updated = await repos.document.updateDocument(
        workspace.id,
        created.id,
        { contentMarkdown: "# Markdown revisions\n\nSecond.", expectedVersion: created.version },
        { actorType: "human" },
      );
      expect(updated.version).toBe(created.version + 1);

      const revisionsAfter = await repos.revisionLink.listRevisions(created.id);
      expect(revisionsAfter.length).toBe(revisionsBefore.length + 1);
      expect(revisionsAfter[0]?.version).toBe(updated.version);
    });
  });
});
