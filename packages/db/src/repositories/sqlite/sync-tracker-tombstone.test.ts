import { describe, expect, test } from "bun:test";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
} from "../../index.ts";

function parseSortedJsonArray(raw: string | null | undefined): string[] {
  return (JSON.parse(raw ?? "[]") as string[]).sort();
}

describe("sync changelog previous-space tracking", () => {
  test("records the pre-move space only for entities that already had one", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const allowed = await repos.space.createSpace(wsId, { name: "Allowed" });
      const outsider = await repos.space.createSpace(wsId, { name: "Outsider" });

      const migrated = await repos.document.createDocument(wsId, {
        spaceId: allowed.id,
        kind: "article",
        title: "migrated",
        contentMarkdown: "body",
      });
      const neverOwned = await repos.document.createDocument(wsId, {
        spaceId: outsider.id,
        kind: "article",
        title: "never owned",
        contentMarkdown: "body",
      });

      const readRow = (documentId: string) =>
        bundle.sqlite
          .query<{ space_id: string | null; prev_space_id: string | null }, [string]>(
            `SELECT space_id, prev_space_id FROM sync_changelog
             WHERE entity_type = 'document' AND entity_id = ?`,
          )
          .get(documentId);

      expect(readRow(migrated.id)?.prev_space_id).toBeNull();
      expect(readRow(neverOwned.id)?.prev_space_id).toBeNull();

      await repos.document.updateDocument(wsId, migrated.id, { spaceId: outsider.id });
      await repos.document.updateDocument(wsId, neverOwned.id, { title: "edited outside" });

      expect(readRow(migrated.id)).toEqual({
        space_id: outsider.id,
        prev_space_id: allowed.id,
      });
      expect(readRow(neverOwned.id)?.prev_space_id).toBe(outsider.id);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("accumulates every historical space through chained A -> B -> C moves", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const spaceA = await repos.space.createSpace(wsId, { name: "A" });
      const spaceB = await repos.space.createSpace(wsId, { name: "B" });
      const spaceC = await repos.space.createSpace(wsId, { name: "C" });
      const doc = await repos.document.createDocument(wsId, {
        spaceId: spaceA.id,
        kind: "article",
        title: "chained",
        contentMarkdown: "body",
      });

      await repos.document.updateDocument(wsId, doc.id, { spaceId: spaceB.id });
      await repos.document.updateDocument(wsId, doc.id, { spaceId: spaceC.id });

      const row = bundle.sqlite
        .query<
          {
            space_id: string | null;
            prev_space_id: string | null;
            prev_space_ids_json: string | null;
          },
          [string]
        >(
          `SELECT space_id, prev_space_id, prev_space_ids_json FROM sync_changelog
           WHERE entity_type = 'document' AND entity_id = ?`,
        )
        .get(doc.id);

      expect(row?.space_id).toBe(spaceC.id);
      expect(row?.prev_space_id).toBe(spaceB.id);
      expect(parseSortedJsonArray(row?.prev_space_ids_json)).toEqual(
        [spaceA.id, spaceB.id].sort(),
      );
    } finally {
      bundle.sqlite.close();
    }
  });

  test("snapshots document kind and cumulative tags for restricted delta tombstones", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const doc = await repos.document.createDocument(wsId, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "tags",
        contentMarkdown: "body",
        tags: ["keep", "research"],
      });

      const readSnapshot = () =>
        bundle.sqlite
          .query<
            { prev_kind: string | null; prev_tags_json: string | null },
            [string]
          >(
            `SELECT prev_kind, prev_tags_json FROM sync_changelog
             WHERE entity_type = 'document' AND entity_id = ?`,
          )
          .get(doc.id);

      expect(readSnapshot()?.prev_kind).toBe("article");
      expect(parseSortedJsonArray(readSnapshot()?.prev_tags_json)).toEqual([
        "keep",
        "research",
      ]);

      // Removing a tag must keep it in the cumulative history so a tag-scoped token that already
      // replicated the document still receives a tombstone.
      await repos.document.updateDocument(wsId, doc.id, { tags: ["research"] });
      await repos.document.trashDocument(wsId, doc.id);

      expect(parseSortedJsonArray(readSnapshot()?.prev_tags_json)).toEqual([
        "keep",
        "research",
      ]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
