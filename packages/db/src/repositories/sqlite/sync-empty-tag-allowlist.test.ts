import { describe, expect, test } from "bun:test";
import { asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { buildSyncScopeWhereSql } from "./sync-hydrate-scope.ts";

describe("sync scope empty tagAllowlist fail-closed pushdown", () => {
  test("buildSyncScopeWhereSql emits 0 = 1 for an explicit empty tag allowlist", () => {
    const { clause, clauses } = (() => {
      const built = buildSyncScopeWhereSql(
        { allowedSpaceIds: "*", tagAllowlist: [], principalKey: "user:owner" },
        "c",
      );
      return { clause: built.clauses.join(" AND "), clauses: built.clauses };
    })();
    expect(clauses).toContain("0 = 1");
    expect(clause).toContain("0 = 1");
  });

  test("hydrated sync entity queries return zero rows for an empty tag allowlist", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      const ws = asWorkspaceId("ws_empty_tags");
      const rows = await kernel.syncAudit.hydrateEntitiesForSync(ws, {
        allowedSpaceIds: "*",
        tagAllowlist: [],
        principalKey: "user:owner",
      }, []);
      expect(rows).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
