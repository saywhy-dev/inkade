import { describe, expect, test } from "bun:test";
import { InkadeError } from "../errors.ts";
import {
  decodeObjectQueryCursor,
  encodeObjectQueryCursor,
  inferPropertyValueColumnKind,
  isAllowedSortField,
  isQueryScalarArray,
  isScalarFilterField,
  normalizeQueryTagPrefixes,
  normalizeQueryTags,
  parseObjectQueryAst,
  parseObjectQueryScopeFilter,
  parsePropertyFilterField,
  type ObjectQueryAST,
  type ObjectQueryFilterLeaf,
} from "./ast.ts";
import {
  compileFilterClause,
  resolveScalarColumnExpr,
  type SqlBindParam,
  type TableBindingContext,
} from "./compiler-clauses.ts";
import { compileObjectQueryToSql } from "./compiler.ts";

function makeTableCtx(
  targetTable: TableBindingContext["targetTable"],
  profile: TableBindingContext["profile"] = targetTable === "replica" ? "replica" : "server",
): TableBindingContext {
  return {
    profile,
    targetTable,
    idCol: targetTable === "replica" ? "e.entity_id" : "e.id",
    entityTypeExpr:
      targetTable === "documents"
        ? "'document'"
        : targetTable === "tasks"
          ? "'task'"
          : targetTable === "replica"
            ? "e.entity_type"
            : "e.type_id",
    entityTypeIsColumn: targetTable === "objects" || targetTable === "replica",
    subtypeCol: targetTable === "documents" ? "e.kind" : targetTable === "tasks" ? "e.source_kind" : null,
    visibilityCol: targetTable === "tasks" ? null : "e.visibility",
    deletedAtNullRequired: targetTable === "objects",
    fromSql: targetTable === "replica" ? "local_replica_entities e" : `${targetTable} e`,
    requiredJoins: [],
    selectColsSql: "e.*",
  };
}

describe("query/ast helpers, validation & cursor codecs", () => {
  test("validates scalar fields, sort fields, property prefixes, tags, and array guards", () => {
    expect(isScalarFilterField("title")).toBe(true);
    expect(isScalarFilterField("password_hash")).toBe(false);
    expect(isAllowedSortField("pinned")).toBe(true);
    expect(isAllowedSortField("summary")).toBe(false);
    expect(parsePropertyFilterField("title")).toBeNull();
    expect(parsePropertyFilterField("property:bad key")).toBeNull();
    expect(parsePropertyFilterField("property:story_points")).toBe("story_points");

    expect(normalizeQueryTags([" #ops/k8s ", "ops/k8s", "#", "  ", "core"])).toEqual([
      "ops/k8s",
      "core",
    ]);
    expect(normalizeQueryTagPrefixes([" #Ops ", "ops", "#"])).toEqual(["ops"]);

    expect(isQueryScalarArray(["a", 1, true])).toBe(true);
    expect(isQueryScalarArray(["a", null])).toBe(false);
    expect(isQueryScalarArray("not-array")).toBe(false);
  });

  test("infers property column kinds across explicit hints and dynamic literals", () => {
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: "1", propertyType: "number" })).toBe("number");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: true, propertyType: "checkbox" })).toBe("bool");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: "2026-01-01", propertyType: "date" })).toBe("date");
    for (const pt of ["text", "select", "multi_select", "url", "relation_doc"] as const) {
      expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: "2026-01-01", propertyType: pt })).toBe("text");
      expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: 123, propertyType: pt })).toBe("text");
    }
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "in", value: [42] })).toBe("number");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: false })).toBe("bool");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: "2026-12-15" })).toBe("any_date_or_text");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "contains", value: "2026-12-15" })).toBe("text");
    expect(inferPropertyValueColumnKind({ field: "property:a", op: "eq", value: "plain" })).toBe("text");

    const parsedValidRange = parseObjectQueryAst({
      entityTypes: ["document"],
      filters: [
        { field: "pinned", op: "neq", value: true },
        { field: "created_at", op: "gt", value: "2026-01-01" },
        { field: "property:score", op: "lte", value: 10 },
      ],
    });
    expect(parsedValidRange.filters).toHaveLength(3);
    expect(() =>
      parseObjectQueryAst({
        entityTypes: ["document"],
        filters: [{ and: [{ or: [{ field: "title", op: "eq", value: "ok", offset: 2 }] }] }],
      }),
    ).toThrow(/OFFSET/i);
    expect(() =>
      parseObjectQueryAst({ entityTypes: [] }),
    ).toThrow(/Invalid ObjectQueryAST/);
  });

  test("rejects malformed cursors, nested offset keys, invalid leaves, and invalid scopeFilter", () => {
    expect(() => decodeObjectQueryCursor("not*base64url!")).toThrow(InkadeError);
    const badJsonCursor = btoa("{not-json").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    expect(() => decodeObjectQueryCursor(badJsonCursor)).toThrow(InkadeError);
    const mismatchedLengths = btoa(
      JSON.stringify({ v: 1, sort: [{ field: "id", dir: "asc" }], values: ["a", "b"], id: "doc_1" }),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    expect(() => decodeObjectQueryCursor(mismatchedLengths)).toThrow(InkadeError);

    const valid = encodeObjectQueryCursor({
      v: 1,
      sort: [{ field: "pinned", dir: "desc" }],
      values: [1],
      id: "doc_1",
    });
    expect(decodeObjectQueryCursor(valid).values).toEqual([1]);

    expect(() =>
      parseObjectQueryAst({
        entityTypes: ["document"],
        filters: [{ and: [{ field: "title", op: "eq", value: "ok", offset: 1 }] }],
      }),
    ).toThrow(/OFFSET/i);
    expect(() =>
      parseObjectQueryAst({
        entityTypes: ["document"],
        filters: [{ or: [{ field: "id", op: "in", value: "not-array" }] }],
      }),
    ).toThrow(InkadeError);
    expect(() =>
      parseObjectQueryAst({
        entityTypes: ["document"],
        filters: [{ field: "title", op: "contains", value: "" }],
      }),
    ).toThrow(InkadeError);
    expect(() =>
      parseObjectQueryAst({
        entityTypes: ["document"],
        filters: [{ field: "pinned", op: "gt", value: true }],
      }),
    ).toThrow(InkadeError);

    expect(() => parseObjectQueryScopeFilter(null)).toThrow(InkadeError);
    expect(() => parseObjectQueryScopeFilter([])).toThrow(InkadeError);
    expect(() => parseObjectQueryScopeFilter({ spaceIds: [123] })).toThrow(InkadeError);
  });
});

describe("query/compiler-clauses SQL generation", () => {
  test("resolves scalar columns per target table and rejects incompatible cross-table fields", () => {
    const replicaCtx = makeTableCtx("replica");
    expect(resolveScalarColumnExpr(replicaCtx, "id")).toBe("e.entity_id");
    expect(resolveScalarColumnExpr(replicaCtx, "type_id")).toBe("e.entity_type");
    expect(resolveScalarColumnExpr(replicaCtx, "pinned")).toBe("COALESCE(e.pinned, 0)");
    expect(resolveScalarColumnExpr(replicaCtx, "title")).toBe("e.title");

    const docsCtx = makeTableCtx("documents");
    expect(resolveScalarColumnExpr(docsCtx, "type_id")).toBe("'document'");
    expect(resolveScalarColumnExpr(docsCtx, "parent_id")).toBe("o_sat.parent_id");
    expect(resolveScalarColumnExpr(docsCtx, "summary")).toBe("e.excerpt");
    expect(() => resolveScalarColumnExpr(docsCtx, "status_id")).toThrow(InkadeError);

    const tasksCtx = makeTableCtx("tasks");
    expect(resolveScalarColumnExpr(tasksCtx, "type_id")).toBe("'task'");
    expect(resolveScalarColumnExpr(tasksCtx, "parent_id")).toBe("o_sat.parent_id");
    expect(resolveScalarColumnExpr(tasksCtx, "summary")).toBe("o_sat.summary");
    expect(resolveScalarColumnExpr(tasksCtx, "visibility")).toBe("'user'");
    expect(() => resolveScalarColumnExpr(tasksCtx, "pinned")).toThrow(InkadeError);

    const objectsCtx = makeTableCtx("objects");
    expect(resolveScalarColumnExpr(objectsCtx, "pinned")).toBe("COALESCE(d_sat.pinned, 0)");
    expect(resolveScalarColumnExpr(objectsCtx, "kind")).toBe("d_sat.kind");
    expect(resolveScalarColumnExpr(objectsCtx, "task_key")).toBe("t_sat.task_key");
  });

  test("compiles scalar & property predicates for all operators, types, nullability, and boolean/numeric coercions", () => {
    const objCtx = makeTableCtx("objects");
    const repCtx = makeTableCtx("replica");
    const params: SqlBindParam[] = [];

    expect(compileFilterClause(objCtx, { field: "summary", op: "eq", value: null }, "ws_1", params)).toBe(
      "e.summary IS NULL",
    );
    expect(compileFilterClause(objCtx, { field: "summary", op: "neq", value: null }, "ws_1", params)).toBe(
      "e.summary IS NOT NULL",
    );
    expect(compileFilterClause(objCtx, { field: "title", op: "neq", value: "x" }, "ws_1", params)).toBe(
      "e.title != ?",
    );
    expect(compileFilterClause(objCtx, { field: "summary", op: "neq", value: "x" }, "ws_1", params)).toBe(
      "(e.summary IS NULL OR e.summary != ?)",
    );
    expect(compileFilterClause(objCtx, { field: "pinned", op: "eq", value: "true" }, "ws_1", params)).toBe(
      "COALESCE(d_sat.pinned, 0) = ?",
    );
    expect(compileFilterClause(objCtx, { field: "pinned", op: "eq", value: false }, "ws_1", params)).toBe(
      "COALESCE(d_sat.pinned, 0) = ?",
    );
    expect(compileFilterClause(objCtx, { field: "id", op: "in", value: [] }, "ws_1", params)).toBe("0 = 1");
    expect(
      compileFilterClause(objCtx, { field: "title", op: "contains", value: "100%_\\ok" }, "ws_1", params),
    ).toBe("LOWER(e.title) LIKE ? ESCAPE '\\'");
    expect(compileFilterClause(objCtx, { field: "created_at", op: "gte", value: "2026-01-01" }, "ws_1", params)).toBe(
      "e.created_at >= ?",
    );

    // Property leaves across server & replica, null, in (empty/typed), contains, and numeric string/bool
    expect(
      compileFilterClause(objCtx, { field: "property:n", op: "eq", value: null }, "ws_1", params),
    ).toContain("NOT EXISTS (SELECT 1 FROM entity_property_index pi");
    expect(
      compileFilterClause(objCtx, { field: "property:n", op: "neq", value: null }, "ws_1", params),
    ).toContain("EXISTS (SELECT 1 FROM entity_property_index pi");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:n", op: "in", value: [1, "2.5"], propertyType: "number" },
        undefined,
        params,
      ),
    ).toContain("pi.value_num_int IN (?, ?)");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:b", op: "in", value: [true, "true", 1, false], propertyType: "checkbox" },
        undefined,
        params,
      ),
    ).toContain("pi.value_bool IN (?, ?, ?, ?)");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:d", op: "in", value: ["2026-12-01"], propertyType: "date" },
        undefined,
        params,
      ),
    ).toContain("pi.value_date IN (?)");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:ad", op: "in", value: ["2026-12-01"] },
        undefined,
        params,
      ),
    ).toContain("(pi.value_date IN (?) OR pi.value_text IN (?))");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:t", op: "in", value: ["alpha"], propertyType: "text" },
        undefined,
        params,
      ),
    ).toContain("pi.value_text IN (?)");
    expect(
      compileFilterClause(repCtx, { field: "property:t", op: "in", value: [] }, undefined, params),
    ).toContain("0 = 1");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:b", op: "neq", value: "true", propertyType: "checkbox" },
        undefined,
        params,
      ),
    ).toContain("NOT EXISTS (SELECT 1 FROM local_replica_property_index pi");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:d", op: "gt", value: "2026-01-01", propertyType: "date" },
        undefined,
        params,
      ),
    ).toContain("pi.value_date > ?");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:ad", op: "lte", value: "2026-12-31" },
        undefined,
        params,
      ),
    ).toContain("(pi.value_date <= ? OR pi.value_text <= ?)");
    expect(
      compileFilterClause(
        repCtx,
        { field: "property:s", op: "contains", value: "Abc" },
        undefined,
        params,
      ),
    ).toContain("LOWER(pi.value_text) LIKE ? ESCAPE '\\'");

    // Nested single-item & multi-item AND/OR grouping
    expect(
      compileFilterClause(
        objCtx,
        { and: [{ or: [{ field: "title", op: "eq", value: "A" }] }, { field: "id", op: "eq", value: "1" }] },
        "ws_1",
        params,
      ),
    ).toBe("(e.title = ? AND e.id = ?)");

    // Error paths
    expect(() =>
      compileFilterClause(objCtx, { field: "property:n", op: "eq", value: 1 }, undefined, params),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "property:n", op: "gt", value: null } as unknown as ObjectQueryFilterLeaf,
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "property:n", op: "eq", value: "bad", propertyType: "number" },
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "title", op: "eq", value: ["arr"] } as unknown as ObjectQueryFilterLeaf,
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "title", op: "neq", value: ["arr"] } as unknown as ObjectQueryFilterLeaf,
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "title", op: "contains", value: 123 } as unknown as ObjectQueryFilterLeaf,
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
    expect(() =>
      compileFilterClause(
        objCtx,
        { field: "unknown_field" as never, op: "eq", value: "1" },
        "ws_1",
        params,
      ),
    ).toThrow(InkadeError);
  });

  test("compiles replica FTS, visibility/trashed/parentId/entitySubtypes, and keyset cursor branches", () => {
    const replicaFts = compileObjectQueryToSql(
      {
        entityTypes: ["document"],
        q: "sync",
        includeSystem: true,
        includeTrashed: true,
        parentId: null,
        excludeTags: ["draft"],
        limit: 10,
      },
      { allowedVisibilities: ["user", "system_hidden"] },
      "replica",
    );
    expect(replicaFts.sql).toContain("local_replica_fts MATCH ?");
    expect(replicaFts.sql).toContain("e.parent_id IS NULL");
    expect(replicaFts.sql).toContain("NOT EXISTS");

    const emptyFts = compileObjectQueryToSql(
      { entityTypes: ["document"], q: "ignored", limit: 10 },
      { workspaceId: "ws_1" },
      "server",
      { buildFtsMatchExpr: () => null },
    );
    expect(emptyFts.isEmpty).toBe(true);

    const trashedDocs = compileObjectQueryToSql(
      {
        entityTypes: ["document"],
        trashedOnly: true,
        parentId: "obj_parent",
        tags: ["#ops"],
        tagMode: "all",
        trustTiers: ["owner_authored"],
        limit: 5,
      },
      { workspaceId: "ws_1", entitySubtypes: ["article"], tagAllowlist: ["ops"] },
      "server",
      { overfetchOne: true },
    );
    expect(trashedDocs.sql).toContain("e.trashed_at IS NOT NULL");
    expect(trashedDocs.sql).toContain("o_sat.parent_id = ?");
    expect(trashedDocs.params[trashedDocs.params.length - 1]).toBe(6);

    const emptyAllTags = compileObjectQueryToSql(
      { entityTypes: ["document"], tags: ["#"], tagMode: "all", limit: 5 },
      { workspaceId: "ws_1" },
      "server",
    );
    expect(emptyAllTags.isEmpty).toBe(true);

    const emptyAllPrefixes = compileObjectQueryToSql(
      { entityTypes: ["document"], tagPrefixes: ["#"], tagMode: "all", limit: 5 },
      { workspaceId: "ws_1" },
      "server",
    );
    expect(emptyAllPrefixes.isEmpty).toBe(true);

    const nullableCursor = encodeObjectQueryCursor({
      v: 1,
      sort: [
        { field: "due_date", dir: "asc" },
        { field: "pinned", dir: "desc" },
      ],
      values: [null, "true"],
      id: "tsk_1",
    });
    const keysetQuery = compileObjectQueryToSql(
      {
        entityTypes: ["task"],
        sort: [
          { field: "due_date", dir: "asc" },
          { field: "pinned", dir: "desc" },
        ],
        cursor: nullableCursor,
        limit: 10,
      },
      { workspaceId: "ws_1" },
      "replica",
    );
    expect(keysetQuery.sql).toContain("e.due_date IS NULL");
    expect(keysetQuery.sql).toContain("0 = 1");
    expect(keysetQuery.params).toContain(1);
    expect(keysetQuery.params).not.toContain("true");

    // Non-null sort columns (`created_at`, `title`, `id`) & `order_key` non-nullable on `tasks` vs nullable on `objects`
    const taskOrderCursor = encodeObjectQueryCursor({
      v: 1,
      sort: [
        { field: "order_key", dir: "asc" },
        { field: "created_at", dir: "desc" },
        { field: "title", dir: "asc" },
        { field: "id", dir: "asc" },
      ],
      values: ["a0", "2026-01-01", "Alpha", "tsk_1"],
      id: "tsk_1",
    });
    const taskOrderQuery = compileObjectQueryToSql(
      {
        entityTypes: ["task"],
        sort: [
          { field: "order_key", dir: "asc" },
          { field: "created_at", dir: "desc" },
          { field: "title", dir: "asc" },
          { field: "id", dir: "asc" },
        ],
        cursor: taskOrderCursor,
        limit: 10,
      },
      { workspaceId: "ws_1" },
      "server",
    );
    expect(taskOrderQuery.sql).not.toContain("e.order_key IS NULL");
    expect(taskOrderQuery.sql).not.toContain("e.created_at IS NULL");

    const objectOrderQuery = compileObjectQueryToSql(
      {
        entityTypes: ["custom:asset"],
        sort: [{ field: "order_key", dir: "asc" }],
        limit: 10,
      },
      { workspaceId: "ws_1" },
      "server",
    );
    expect(objectOrderQuery.sql).toContain("t_sat.order_key IS NULL");

    // Empty allow-slices & visibility/trust short-circuits
    const emptyCases: Array<[Partial<ObjectQueryAST>, Record<string, unknown>]> = [
      [{ spaceIds: [] }, { workspaceId: "ws_1" }],
      [{ tags: [] }, { workspaceId: "ws_1" }],
      [{ tagPrefixes: [] }, { workspaceId: "ws_1" }],
      [{ trustTiers: [] }, { workspaceId: "ws_1" }],
      [{}, { workspaceId: "ws_1", entitySubtypes: [] }],
      [{ includeSystem: false }, { workspaceId: "ws_1", allowedVisibilities: ["system_hidden"] }],
      [{ trustTiers: ["owner_authored", "agent_authored"] }, { workspaceId: "ws_1" }],
    ];
    for (const [astPatch, scope] of emptyCases) {
      const compiled = compileObjectQueryToSql(
        { entityTypes: ["document"], limit: 10, ...astPatch },
        scope,
        "server",
      );
      if ("trustTiers" in astPatch && astPatch.trustTiers?.length === 2) {
        expect(compiled.isEmpty).toBe(false);
        expect(compiled.sql).toContain("e.trust_tier IN (?, ?)");
      } else {
        expect(compiled.isEmpty).toBe(true);
      }
    }

    const customObjectTrust = compileObjectQueryToSql(
      { entityTypes: ["custom:asset"], limit: 10 },
      { workspaceId: "ws_1", allowedTrustTiers: ["owner_authored"] },
      "server",
    );
    expect(customObjectTrust.sql).toContain("e.trust_tier IN (?)");

    expect(() =>
      compileObjectQueryToSql(
        { entityTypes: ["document"], limit: 10 },
        { workspaceId: "ws_1" },
        "invalid" as never,
      ),
    ).toThrow(InkadeError);
  });
});
