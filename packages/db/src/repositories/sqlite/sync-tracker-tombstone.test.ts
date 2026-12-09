import { describe, expect, test } from "bun:test";
import { createSqliteDatabase, createSqliteRepositories, seedDefaultWorkspace } from "../../index.ts";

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
});
