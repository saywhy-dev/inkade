import { describe, expect, test } from "bun:test";
import { InkadeError } from "../errors.ts";
import {
  BOUND_CURSOR_MAX_LENGTH,
  computeBoundCursorFingerprint,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  decodeBoundCursor,
  encodeBoundCursor,
} from "./bound-cursor.ts";

function expectValidationError(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(InkadeError);
  expect((caught as InkadeError).code).toBe("VALIDATION_ERROR");
}

describe("bound-cursor", () => {
  test("round-trips a canonical bound cursor well under 500 chars", () => {
    const scopeHash = computeBoundCursorScopeHash({
      workspaceId: "ws_default",
      spaceIds: ["spc_b", "spc_a"],
      allowedEntityTypes: ["task", "document"],
      tagAllowlist: ["Beta", "alpha"],
      allowedTrustTiers: ["owner_authored", "agent_authored"],
      includeSystem: false,
    });
    const scopeHashReordered = computeBoundCursorScopeHash({
      workspaceId: "ws_default",
      spaceIds: ["spc_a", "spc_b"],
      allowedEntityTypes: ["document", "task"],
      tagAllowlist: ["alpha", "beta"],
      allowedTrustTiers: ["agent_authored", "owner_authored"],
      includeSystem: false,
    });
    expect(scopeHash).toBe(scopeHashReordered);

    const fingerprint = computeBoundCursorFingerprint({
      q: "nebula",
      scopeHash,
      filters: { kind: "article", spaceId: "spc_a" },
      sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
    });
    const encoded = encodeBoundCursor({
      domain: "search_fts",
      fingerprint,
      sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
      key: [-12.5, "doc:doc_0123456789abcdef"],
    });
    expect(encoded.length).toBeLessThanOrEqual(500);
    expect(encoded.length).toBeLessThanOrEqual(BOUND_CURSOR_MAX_LENGTH);

    const decoded = decodeBoundCursor(encoded, {
      domain: "search_fts",
      fingerprint,
      sort: [{ field: "rank", dir: "asc" }, { field: "entity_key", dir: "asc" }],
      keyLength: 2,
    });
    expect(decoded.v).toBe(2);
    expect(decoded.domain).toBe("search_fts");
    expect(decoded.fingerprint).toBe(fingerprint);
    expect(decoded.key).toEqual([-12.5, "doc:doc_0123456789abcdef"]);
  });

  test("rejects malformed, tampered, cross-domain, cross-query, cross-scope, and cross-sort cursors", () => {
    const scopeA = computeBoundCursorScopeHash({ workspaceId: "ws_1", spaceIds: ["spc_a"] });
    const scopeB = computeBoundCursorScopeHash({ workspaceId: "ws_1", spaceIds: ["spc_b"] });
    const fpA = computeBoundCursorFingerprint({ q: "alpha", scopeHash: scopeA });
    const fpB = computeBoundCursorFingerprint({ q: "beta", scopeHash: scopeA });
    const fpScopeB = computeBoundCursorFingerprint({ q: "alpha", scopeHash: scopeB });
    const sort = [{ field: "updated_at", dir: "desc" as const }, { field: "id", dir: "asc" as const }];
    const token = encodeBoundCursor({
      domain: "documents",
      fingerprint: fpA,
      sort,
      key: ["2026-12-20T00:00:00.000Z", "doc_1"],
    });

    // Invalid base64url / empty / non-UTF8 / invalid JSON / unknown field / wrong version
    expectValidationError(() => decodeBoundCursor("", { domain: "documents", fingerprint: fpA }));
    expectValidationError(() => decodeBoundCursor("not+valid/base64=", { domain: "documents", fingerprint: fpA }));
    expectValidationError(() =>
      decodeBoundCursor(Buffer.from([0xff, 0xfe]).toString("base64url"), {
        domain: "documents",
        fingerprint: fpA,
      }),
    );
    expectValidationError(() =>
      decodeBoundCursor(Buffer.from("not-json", "utf8").toString("base64url"), {
        domain: "documents",
        fingerprint: fpA,
      }),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        Buffer.from(
          JSON.stringify({ v: 1, domain: "documents", fingerprint: fpA, sort, key: ["a", "b"] }),
          "utf8",
        ).toString("base64url"),
        { domain: "documents", fingerprint: fpA },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        Buffer.from(
          JSON.stringify({
            v: 2,
            domain: "documents",
            fingerprint: fpA,
            sort,
            key: ["a", "b"],
            extra: true,
          }),
          "utf8",
        ).toString("base64url"),
        { domain: "documents", fingerprint: fpA },
      ),
    );

    // Cross-domain, cross-query, cross-scope, cross-sort, key length mismatch, tampered byte
    expectValidationError(() => decodeBoundCursor(token, { domain: "search_fts", fingerprint: fpA }));
    expectValidationError(() => decodeBoundCursor(token, { domain: "documents", fingerprint: fpB }));
    expectValidationError(() => decodeBoundCursor(token, { domain: "documents", fingerprint: fpScopeB }));
    expectValidationError(() =>
      decodeBoundCursor(token, {
        domain: "documents",
        fingerprint: fpA,
        sort: [{ field: "trashed_at", dir: "desc" }, { field: "id", dir: "asc" }],
      }),
    );
    expectValidationError(() =>
      decodeBoundCursor(token, { domain: "documents", fingerprint: fpA, keyLength: 3 }),
    );
    const flipped = `${token.slice(0, -2)}${token.endsWith("A") ? "B" : "A"}${token.slice(-1)}`;
    expectValidationError(() => decodeBoundCursor(flipped, { domain: "documents", fingerprint: fpA }));

    // Document list fingerprint separates trashedOnly from regular mode
    const regFp = computeDocumentListFingerprint({ scopeHash: scopeA, trashedOnly: false });
    const trashFp = computeDocumentListFingerprint({ scopeHash: scopeA, trashedOnly: true });
    expect(regFp).not.toBe(trashFp);
  });

  test("rejects encoding cursors longer than BOUND_CURSOR_MAX_LENGTH", () => {
    const fp = computeBoundCursorFingerprint({ q: "x" });
    expectValidationError(() =>
      encodeBoundCursor({
        domain: "entities_query",
        fingerprint: fp,
        sort: [{ field: "updatedAt", dir: "desc" }],
        key: ["x".repeat(BOUND_CURSOR_MAX_LENGTH)],
      }),
    );
  });

  test("covers canonicalization, document/search fingerprints, watermarks, and malformed payload edges", () => {
    const scopeA = computeBoundCursorScopeHash({
      workspaceId: "ws_1",
      spaceIds: ["spc_a", " ", "spc_a"],
      includeSystem: true,
    });
    const scopeNoSys = computeBoundCursorScopeHash({
      workspaceId: "ws_1",
      spaceIds: ["spc_a"],
      includeSystem: false,
    });
    expect(scopeA).not.toBe(scopeNoSys);

    // Non-finite numbers canonicalize to null; finite numbers stay distinct; bigint/symbol/function stringify cleanly
    expect(computeBoundCursorFingerprint({ n: Number.POSITIVE_INFINITY })).toBe(
      computeBoundCursorFingerprint({ n: null }),
    );
    expect(computeBoundCursorFingerprint({ n: 42 })).not.toBe(
      computeBoundCursorFingerprint({ n: null }),
    );
    expect(computeBoundCursorFingerprint({ b: 10n })).not.toBe(
      computeBoundCursorFingerprint({ b: null }),
    );
    expect(computeBoundCursorFingerprint({ s: Symbol("k") })).not.toBe(
      computeBoundCursorFingerprint({ s: null }),
    );

    // Document list fingerprint toggles pinnedOnly, includeTrashed, unreadOnly independently
    const baseDocFp = computeDocumentListFingerprint({ scopeHash: scopeA });
    expect(computeDocumentListFingerprint({ scopeHash: scopeA, pinnedOnly: true })).not.toBe(baseDocFp);
    expect(computeDocumentListFingerprint({ scopeHash: scopeA, includeTrashed: true })).not.toBe(baseDocFp);
    expect(computeDocumentListFingerprint({ scopeHash: scopeA, unreadOnly: true })).not.toBe(baseDocFp);

    // Watermark round-trip (string and number) + null/boolean key primitives
    const sort = [{ field: "updated_at", dir: "desc" as const }];
    const withStrWatermark = encodeBoundCursor({
      domain: "revisions",
      fingerprint: baseDocFp,
      watermark: "2026-12-20T00:00:00.000Z",
      sort,
      key: [null, true, 7, "rev_1"],
    });
    const decodedStr = decodeBoundCursor(withStrWatermark, {
      domain: "revisions",
      fingerprint: baseDocFp,
      sort,
      keyLength: 4,
    });
    expect(decodedStr.watermark).toBe("2026-12-20T00:00:00.000Z");
    expect(decodedStr.key).toEqual([null, true, 7, "rev_1"]);

    const withNumWatermark = encodeBoundCursor({
      domain: "revisions",
      fingerprint: baseDocFp,
      watermark: 123,
      sort,
      key: ["rev_2"],
    });
    expect(decodeBoundCursor(withNumWatermark, { domain: "revisions", fingerprint: baseDocFp }).watermark).toBe(123);

    const encRaw = (obj: unknown) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
    // Oversized cursor, remainder===1 length, non-object JSON (array/null/string)
    expectValidationError(() =>
      decodeBoundCursor("a".repeat(BOUND_CURSOR_MAX_LENGTH + 1), { domain: "revisions", fingerprint: baseDocFp }),
    );
    expectValidationError(() => decodeBoundCursor("a", { domain: "revisions", fingerprint: baseDocFp }));
    expectValidationError(() => decodeBoundCursor(encRaw([]), { domain: "revisions", fingerprint: baseDocFp }));
    expectValidationError(() => decodeBoundCursor(encRaw(null), { domain: "revisions", fingerprint: baseDocFp }));
    // Invalid domain, invalid watermark, invalid sort entries, empty sort, empty/object key
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "unknown_domain", fingerprint: baseDocFp, sort, key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, watermark: true, sort, key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort: [], key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort: [null], key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort: [{ field: "", dir: "asc" }], key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort: [{ field: "id", dir: "sideways" }], key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort: [{ field: "id", dir: "asc", extra: 1 }], key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort, key: [] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort, key: [{ bad: true }] }),
        { domain: "revisions", fingerprint: baseDocFp },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort, key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp, sort: [{ field: "updated_at", dir: "asc" }] },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "revisions", fingerprint: baseDocFp, sort, key: ["a"] }),
        { domain: "revisions", fingerprint: baseDocFp, sort: [{ field: "updated_at", dir: "desc" }, { field: "id", dir: "asc" }] },
      ),
    );

    // Exact BOUND_CURSOR_MAX_LENGTH boundary passes encoding/decoding
    const exactBase = JSON.stringify({ v: 2, domain: "entities_query", fingerprint: baseDocFp, sort, key: [""] });
    const targetRawLen = Math.floor((BOUND_CURSOR_MAX_LENGTH * 3) / 4);
    const padLen = Math.max(0, targetRawLen - exactBase.length);
    const exactEncoded = encodeBoundCursor({
      domain: "entities_query",
      fingerprint: baseDocFp,
      sort,
      key: ["x".repeat(padLen)],
    });
    expect(exactEncoded.length).toBe(BOUND_CURSOR_MAX_LENGTH);
    expect(
      decodeBoundCursor(exactEncoded, { domain: "entities_query", fingerprint: baseDocFp }).key,
    ).toEqual(["x".repeat(padLen)]);

    // allowForeignFingerprint accepts valid 16-hex foreign fingerprints and rejects malformed ones
    const foreignFp = "0123456789abcdef";
    const foreignCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: foreignFp,
      sort,
      key: ["doc_foreign"],
    });
    expect(
      decodeBoundCursor(foreignCursor, {
        domain: "documents",
        fingerprint: baseDocFp,
        allowForeignFingerprint: true,
      }).fingerprint,
    ).toBe(foreignFp);
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "documents", fingerprint: "NOTHEX1234567890", sort, key: ["doc_1"] }),
        { domain: "documents", fingerprint: baseDocFp, allowForeignFingerprint: true },
      ),
    );
    expectValidationError(() =>
      decodeBoundCursor(
        encRaw({ v: 2, domain: "documents", fingerprint: "0123abcd", sort, key: ["doc_1"] }),
        { domain: "documents", fingerprint: baseDocFp, allowForeignFingerprint: true },
      ),
    );
  });
});
