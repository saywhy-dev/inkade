import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import fc from "fast-check";
import { countBpeTokens, truncateToTokenBudget } from "../token-counting.ts";
import { ENTITY_TYPE_MANIFEST_HASH } from "../entity-registry.ts";
import { ERROR_HTTP_STATUS, type InkadeErrorCode } from "../errors.ts";
import { asSpaceId, asTaskId, ID_PREFIXES } from "../ids.ts";
import type { TokenScope } from "../types/scope.ts";
import {
  LEGACY_WIRE_PROTOCOL_VERSION,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncChecksumsRequest,
  type SyncMutationEnvelope,
  type SyncPullRequest,
  type SyncPullRequestInput,
  type SyncPushRequest,
} from "../types/sync.ts";
import {
  checkSyncProtocolVersion,
  computeScopeHash,
  computeSyncEntityChecksum,
  computeSyncNamespaceId,
  createClientDeterministicId,
  createDailyTemplateNodeId,
  encodeUtf8,
  isBuiltinSeedSpaceId,
  isClientDeterministicId,
  isPermanentSyncRejectionCode,
  mergeMarkdownSafely,
  negotiateSyncProtocolVersion,
  PROTOCOL_VERSION_MISMATCH,
  resolveSyncProtocolRange,
  sha256Hex,
  SYNC_PUSH_ERROR_CODES,
  syncChecksumsProtocolHeaderSchema,
  syncChecksumsRequestSchema,
  syncMutationOpSchema,
  syncProtocolVersionMismatchDetailsSchema,
  syncProtocolVersionMismatchErrorSchema,
  syncPullCvrRootsSchema,
  syncPullProtocolHeaderSchema,
  syncPullRequestSchema,
  syncPullResponseSchema,
  syncPushMutationResultSchema,
  syncPushProtocolHeaderSchema,
  syncPushRequestSchema,
  syncPushResponseSchema,
  xxhash64,
} from "./index.ts";

describe("packages/core sync deterministic IDs & hashing", () => {
  test("createClientDeterministicId produces monotonic prefixed ULIDs accepted by isClientDeterministicId", () => {
    const ids = Array.from({ length: 20 }, () => createClientDeterministicId(ID_PREFIXES.document));
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i]!;
      expect(id.startsWith("doc_")).toBe(true);
      expect(isClientDeterministicId(ID_PREFIXES.document, id)).toBe(true);
      if (i > 0) {
        expect(id > ids[i - 1]!).toBe(true);
      }
    }
    expect(isClientDeterministicId(ID_PREFIXES.document, "doc_short123")).toBe(false);
    expect(isClientDeterministicId(ID_PREFIXES.document, "doc_13chars1234")).toBe(false);
    expect(isClientDeterministicId(ID_PREFIXES.document, "doc_15chars123456")).toBe(false);
    expect(isClientDeterministicId(ID_PREFIXES.document, `doc_${"a".repeat(129)}`)).toBe(false);
    expect(isClientDeterministicId(ID_PREFIXES.document, "spc_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(false);

    // Mode C canonical 12-char REST nanoid IDs and built-in seed space IDs
    expect(isClientDeterministicId(ID_PREFIXES.document, "doc_H4oMzRopHbM1")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.attachment, "att_tNqsqfjo1Oqh")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.space, "spc_egVmZQ0ws41D")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.task, "tsk_1tSFRcua-7ka")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.entityComment, "cmt_SZ_RprQzkJQb")).toBe(true);
    expect(isBuiltinSeedSpaceId("spc_daily")).toBe(true);
    expect(isBuiltinSeedSpaceId("spc_inbox")).toBe(true);
    expect(isBuiltinSeedSpaceId("spc_research")).toBe(true);
    expect(isBuiltinSeedSpaceId("spc_projects")).toBe(true);
    expect(isBuiltinSeedSpaceId("spc_custom")).toBe(false);
    expect(isBuiltinSeedSpaceId("doc_research")).toBe(false);
  });

  test("Hermes compatibility: pure-JS UTF-8, sha256Hex, lazy ULID PRNG, and chunking work without TextEncoder/TextDecoder/crypto.getRandomValues", async () => {
    const nativeEncoder = globalThis.TextEncoder;
    const samples = [
      "",
      "ascii text 123",
      "中文字符与标点：你好世界！",
      "Emoji 🚀✨ & math ∑",
      "unpaired\uD800high\uDFFFlow",
    ];
    for (const sample of samples) {
      expect(encodeUtf8(sample)).toEqual(nativeEncoder.prototype.encode.call(new nativeEncoder(), sample));
    }

    const origTE = Object.getOwnPropertyDescriptor(globalThis, "TextEncoder");
    const origTD = Object.getOwnPropertyDescriptor(globalThis, "TextDecoder");
    const origCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    try {
      await Bun.sleep(2);
      let csprngCalls = 0;
      const realGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
      Object.defineProperty(globalThis, "crypto", {
        value: {
          getRandomValues: (arr: Uint32Array) => {
            csprngCalls += 1;
            return realGetRandomValues(arr);
          },
        },
        configurable: true,
      });
      const csprngId = createClientDeterministicId(ID_PREFIXES.document);
      expect(isClientDeterministicId(ID_PREFIXES.document, csprngId)).toBe(true);
      expect(isClientDeterministicId(ID_PREFIXES.document, `doc_${"0".repeat(16)}`)).toBe(true);
      expect(isClientDeterministicId(ID_PREFIXES.document, `doc_${"0".repeat(15)}`)).toBe(false);
      expect(csprngCalls).toBeGreaterThan(0);

      await Bun.sleep(2);
      Object.defineProperty(globalThis, "TextEncoder", { value: undefined, configurable: true });
      Object.defineProperty(globalThis, "TextDecoder", { value: undefined, configurable: true });
      Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });

      const digest = sha256Hex("hello世界🚀");
      expect(digest).toHaveLength(64);
      const id0 = createClientDeterministicId(ID_PREFIXES.document);
      expect(isClientDeterministicId(ID_PREFIXES.document, id0)).toBe(true);

      await Bun.sleep(2);
      Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
      const id1 = createClientDeterministicId(ID_PREFIXES.document);
      const id2 = createClientDeterministicId(ID_PREFIXES.document);
      expect(isClientDeterministicId(ID_PREFIXES.document, id1)).toBe(true);
      expect(id1 > id0).toBe(true);
      expect(id2 > id1).toBe(true);
      expect(countBpeTokens("hello世界 🚀")).toBeGreaterThan(0);
      expect(truncateToTokenBudget("alpha beta gamma delta epsilon", 2).length).toBeGreaterThan(0);
    } finally {
      if (origTE) Object.defineProperty(globalThis, "TextEncoder", origTE);
      if (origTD) Object.defineProperty(globalThis, "TextDecoder", origTD);
      if (origCrypto) Object.defineProperty(globalThis, "crypto", origCrypto);
    }
  });

  test("createDailyTemplateNodeId is deterministic across devices and distinct by index/date/template", () => {
    const a = createDailyTemplateNodeId("ws_default", "2026-12-07", "tpl_daily", 0);
    const b = createDailyTemplateNodeId("ws_default", "2026-12-07", "tpl_daily", 0);
    const c = createDailyTemplateNodeId("ws_default", "2026-12-07", "tpl_daily", 1);
    const d = createDailyTemplateNodeId("ws_default", "2026-12-08", "tpl_daily", 0);
    expect(a).toBe(b);
    expect(a.startsWith("nod_dtpl_")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, a)).toBe(true);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });

  test("createDailyTemplateNodeId and computeSyncNamespaceId reject each blank or non-integer input independently", () => {
    expect(() => createDailyTemplateNodeId("", "2026-12-07", "tpl_daily", 0)).toThrow(
      /requires non-empty workspaceId, date and templateId/,
    );
    expect(() => createDailyTemplateNodeId("ws_default", "   ", "tpl_daily", 0)).toThrow(
      /requires non-empty workspaceId, date and templateId/,
    );
    expect(() => createDailyTemplateNodeId("ws_default", "2026-12-07", "\t", 0)).toThrow(
      /requires non-empty workspaceId, date and templateId/,
    );
    expect(() => createDailyTemplateNodeId("ws_default", "2026-12-07", "tpl_daily", 1.5)).toThrow(
      /requires a non-negative integer index/,
    );
    expect(() => createDailyTemplateNodeId("ws_default", "2026-12-07", "tpl_daily", -1)).toThrow(
      /requires a non-negative integer index/,
    );

    expect(() => computeSyncNamespaceId("", "ws_default", "usr_1")).toThrow(
      /requires non-empty serverIdentity, workspaceId and principalId/,
    );
    expect(() => computeSyncNamespaceId("  ", "ws_default", "usr_1")).toThrow(
      /requires non-empty serverIdentity, workspaceId and principalId/,
    );
    expect(() => computeSyncNamespaceId("https://notes.example.com", "", "usr_1")).toThrow(
      /requires non-empty serverIdentity, workspaceId and principalId/,
    );
    expect(() => computeSyncNamespaceId("https://notes.example.com", "ws_default", " ")).toThrow(
      /requires non-empty serverIdentity, workspaceId and principalId/,
    );
  });

  test("sha256Hex matches standard NIST test vector without WebCrypto", () => {
    expect(sha256Hex("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  test("computeSyncEntityChecksum keeps bucket stable across seq updates while changing hash halves", () => {
    const c1 = computeSyncEntityChecksum("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV", 10);
    const c2 = computeSyncEntityChecksum("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV", 11);
    expect(c1.bucket).toBe(c2.bucket);
    expect(c1.bucket).toBeGreaterThanOrEqual(0);
    expect(c1.bucket).toBeLessThan(64);
    expect(c1.hashHi !== c2.hashHi || c1.hashLo !== c2.hashLo).toBe(true);
    expect(c1.hashHi).toBeGreaterThanOrEqual(0);
    expect(c1.hashHi).toBeLessThanOrEqual(0xffffffff);
    expect(c1.hashLo).toBeGreaterThanOrEqual(0);
    expect(c1.hashLo).toBeLessThanOrEqual(0xffffffff);
    expect(xxhash64("abc")).toBe(xxhash64("abc"));
    expect(xxhash64("")).toBe(0xef46db3751d8e999n);
    expect(xxhash64("", 0x9e3779b185ebca87n)).toBe(0x6ec6d05f61c7e7a7n);
    expect(xxhash64("a")).toBe(0xd24ec4f1a98c6e5bn);
    expect(xxhash64("abcd")).toBe(0xde0327b0d25d92ccn);
    expect(xxhash64("12345678")).toBe(0xd2d02f08cf7cfd4an);
    expect(xxhash64("1234567890123")).toBe(0x81f613829897771fn);
    expect(xxhash64("The quick brown fox jumps over the lazy dog")).toBe(0x0b242d361fda71bcn);
    expect(xxhash64("The quick brown fox jumps over the lazy dog", 42n)).toBe(0xaa9f288a8baa3d3fn);
    expect(
      xxhash64(
        new Uint8Array(Array.from({ length: 32 }, (_, idx) => idx)),
      ),
    ).toBe(0xcbf59c5116ff32b4n);
    expect(c1).toEqual({
      bucket: 45,
      hashHi: 336318807,
      hashLo: 1421441553,
    });
    expect(sha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("computeScopeHash is order-invariant for spaceIds, tagAllowlist, and allowedEntityTypes", () => {
    const s1: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_b"), asSpaceId("spc_a")],
      includeDescendants: true,
      tagAllowlist: ["z", "a"],
      allowedEntityTypes: ["task", "document", "custom:spec"],
      denyHardDelete: true,
    };
    const s2: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_a"), asSpaceId("spc_b"), asSpaceId("spc_a")],
      includeDescendants: true,
      tagAllowlist: ["a", "z"],
      allowedEntityTypes: ["custom:spec", "document", "task", "task"],
      denyHardDelete: true,
    };
    const s3: TokenScope = {
      ...s1,
      permission: "read",
    };
    const s4: TokenScope = {
      ...s1,
      allowedEntityTypes: ["document"],
    };
    const s5: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: false,
      denyHardDelete: false,
    };
    expect(computeScopeHash(s1)).toBe(computeScopeHash(s2));
    expect(computeScopeHash(s1)).not.toBe(computeScopeHash(s3));
    expect(computeScopeHash(s1)).not.toBe(computeScopeHash(s4));
    expect(computeScopeHash(s1)).not.toBe(computeScopeHash(s5));
    expect(computeScopeHash({ ...s5, spaceIds: [asSpaceId("spc_a")] })).not.toBe(
      computeScopeHash({ ...s5, spaceIds: [asSpaceId("spc_b")] }),
    );
    expect(computeScopeHash({ ...s1, tagAllowlist: ["alpha"] })).not.toBe(
      computeScopeHash({ ...s1, tagAllowlist: ["beta"] }),
    );
    expect(computeScopeHash({ ...s1, tagAllowlist: undefined })).not.toBe(
      computeScopeHash({ ...s1, tagAllowlist: ["alpha"] }),
    );
    expect(computeScopeHash({ ...s1, allowedEntityTypes: undefined })).not.toBe(
      computeScopeHash({ ...s1, allowedEntityTypes: ["task"] }),
    );
    expect(
      computeScopeHash({ ...s1, allowedTrustTiers: ["external_clip", "owner_authored"] }),
    ).toBe(
      computeScopeHash({
        ...s1,
        allowedTrustTiers: ["owner_authored", "external_clip", "owner_authored"],
      }),
    );
    expect(computeScopeHash({ ...s1, allowedTrustTiers: undefined })).not.toBe(
      computeScopeHash({ ...s1, allowedTrustTiers: ["owner_authored"] }),
    );
    expect(computeScopeHash({ ...s1, allowedTrustTiers: ["owner_authored"] })).not.toBe(
      computeScopeHash({ ...s1, allowedTrustTiers: ["external_clip"] }),
    );
    expect(computeSyncNamespaceId("https://Notes.Example.com/", "ws_default", "usr_1")).toBe(
      computeSyncNamespaceId("https://notes.example.com", "ws_default", "usr_1"),
    );
  });
});

describe("mergeMarkdownSafely (node-diff3 + remark AST safety gate)", () => {
  test("auto-merges disjoint section edits cleanly", () => {
    const ancestor = [
      "# Title",
      "",
      "## Section A",
      "Original A",
      "",
      "## Section B",
      "Original B",
    ].join("\n");
    const local = ancestor.replace("Original A", "Local edit A");
    const server = ancestor.replace("Original B", "Server edit B");

    const res = mergeMarkdownSafely(ancestor, local, server);
    expect(res.status).toBe("merged");
    if (res.status === "merged") {
      expect(res.mergedMarkdown).toContain("Local edit A");
      expect(res.mergedMarkdown).toContain("Server edit B");
      expect(res.changedByLocal).toBe(true);
      expect(res.changedByServer).toBe(true);
    }
  });

  test("flags overlapping edits on the same line as conflict", () => {
    const ancestor = "# Doc\n\nShared paragraph line\n";
    const local = "# Doc\n\nLocal version of line\n";
    const server = "# Doc\n\nServer version of line\n";

    const res = mergeMarkdownSafely(ancestor, local, server);
    expect(res.status).toBe("conflict");
    if (res.status === "conflict") {
      expect(res.reason).toBe("overlapping_changes");
      expect(res.conflictRegions.length).toBeGreaterThan(0);
    }
  });

  test("downgrades dual frontmatter edits to conflict even on different keys", () => {
    const ancestor = "---\ntitle: A\ntags:\n  - x\n---\n\nBody\n";
    const local = "---\ntitle: Local\ntags:\n  - x\n---\n\nBody\n";
    const server = "---\ntitle: A\ntags:\n  - y\n---\n\nBody\n";

    const res = mergeMarkdownSafely(ancestor, local, server);
    expect(res.status).toBe("conflict");
    if (res.status === "conflict") {
      expect(res.reason).toBe("frontmatter_both_modified");
    }
  });

  test("downgrades dual inkade-view typed fence edits to conflict", () => {
    const ancestor = [
      "# Board",
      "",
      "```inkade-view",
      "mode: table",
      "limit: 20",
      "```",
    ].join("\n");
    const local = ancestor.replace("mode: table", "mode: board");
    const server = ancestor.replace("limit: 20", "limit: 50");

    const res = mergeMarkdownSafely(ancestor, local, server);
    expect(res.status).toBe("conflict");
    if (res.status === "conflict") {
      expect(res.reason).toBe("typed_fence_both_modified");
    }
  });

  test("downgrades structurally broken merged output (unclosed fence or broken GFM table) to conflict", () => {
    const ancestor = "Intro\n\nMiddle\n\nEnd";
    const local = "Intro\n```ts\nconst a = 1;\n\nMiddle\n\nEnd";
    const server = "Intro\n\nMiddle\n\nEnd\nFooter";

    const res = mergeMarkdownSafely(ancestor, local, server);
    expect(res.status).toBe("conflict");
    if (res.status === "conflict") {
      expect(res.reason).toBe("ast_integrity_failed");
    }

    const tableBase = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nTail";
    const tableLocal = "| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n\nTail";
    const tableServer = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nTail updated";
    const tableRes = mergeMarkdownSafely(tableBase, tableLocal, tableServer);
    expect(tableRes.status).toBe("conflict");
    if (tableRes.status === "conflict") {
      expect(tableRes.reason).toBe("ast_integrity_failed");
    }
  });

  test("property: mergeMarkdownSafely never emits conflict markers or unclosed fences on merged status", () => {
    const safeLineArb = fc.constantFrom(
      "alpha paragraph",
      "beta paragraph",
      "- [ ] task item",
      "## Heading",
      "```ts",
      "const x = 1;",
      "```",
      "",
    );
    fc.assert(
      fc.property(
        fc.array(safeLineArb, { minLength: 1, maxLength: 8 }),
        fc.array(safeLineArb, { minLength: 1, maxLength: 8 }),
        fc.array(safeLineArb, { minLength: 1, maxLength: 8 }),
        (baseArr, localArr, serverArr) => {
          const res = mergeMarkdownSafely(
            baseArr.join("\n"),
            localArr.join("\n"),
            serverArr.join("\n"),
          );
          if (res.status === "merged") {
            expect(res.mergedMarkdown).not.toContain("<<<<<<<");
            expect(res.mergedMarkdown).not.toContain(">>>>>>>");
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("SyncProtocolV3 Zod schemas", () => {
  test("normalizes lone CR and avoids false trailing-newline overlapping conflicts from TipTap", () => {
    const crRes = mergeMarkdownSafely(
      "# Header\r\rParagraph one\r\rParagraph two\r",
      "# Header local\r\rParagraph one\r\rParagraph two",
      "# Header\r\rParagraph one\r\rParagraph two remote\r",
    );
    expect(crRes.status).toBe("merged");
    if (crRes.status === "merged") {
      expect(crRes.mergedMarkdown).not.toContain("\r");
      expect(crRes.mergedMarkdown).toContain("# Header local");
      expect(crRes.mergedMarkdown).toContain("Paragraph two remote");
    }

    const trailingRes = mergeMarkdownSafely(
      "Line 1\n\nLast line\n",
      "Line 1 local edit\n\nLast line",
      "Line 1\n\nLast line remote edit\n",
    );
    expect(trailingRes.status).toBe("merged");
    if (trailingRes.status === "merged") {
      expect(trailingRes.mergedMarkdown).toContain("Line 1 local edit");
      expect(trailingRes.mergedMarkdown).toContain("Last line remote edit");
    }

    const noopNoTrailingRes = mergeMarkdownSafely(
      "Alpha\nBeta\n",
      "Alpha\nBeta",
      "Alpha\nBeta\nGamma\n",
    );
    expect(noopNoTrailingRes.status).toBe("merged");
    if (noopNoTrailingRes.status === "merged") {
      expect(noopNoTrailingRes.mergedMarkdown).toBe("Alpha\nBeta\nGamma\n");
      expect(noopNoTrailingRes.changedByLocal).toBe(false);
      expect(noopNoTrailingRes.changedByServer).toBe(true);
    }
  });

  test("handles trailing-newline resolution, fence edge cases, table validation, frontmatter integrity, and identical edits", () => {
    // Identical unchanged vs identical changed
    expect(mergeMarkdownSafely("Same", "Same", "Same")).toEqual({
      status: "merged",
      mergedMarkdown: "Same",
      autoMergedSections: 0,
      changedByLocal: false,
      changedByServer: false,
    });
    expect(mergeMarkdownSafely("Old", "New", "New")).toEqual({
      status: "merged",
      mergedMarkdown: "New",
      autoMergedSections: 0,
      changedByLocal: true,
      changedByServer: true,
    });

    // Trailing newline resolution branches
    expect(mergeMarkdownSafely("A\n\nB\n", "A local\n\nB\n\n", "A\n\nB remote\n\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A local\n\nB remote\n\n",
    });
    expect(mergeMarkdownSafely("A\n\nB\n", "A local\n\nB", "A\n\nB remote\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A local\n\nB remote\n",
    });
    expect(mergeMarkdownSafely("A\n\nB\n\n", "A local\n\nB\n", "A\n\nB remote\n\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A local\n\nB remote\n",
    });
    expect(mergeMarkdownSafely("A\n\nB", "A local\n\nB\n", "A\n\nB remote\n\n\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A local\n\nB remote\n\n\n",
    });
    expect(mergeMarkdownSafely("A\nB", "A\nB\n", "A\nB\n\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A\nB\n\n",
      changedByLocal: false,
      changedByServer: false,
    });
    expect(mergeMarkdownSafely("A\nB\n", "A\nB", "A\nB\n")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A\nB",
      changedByLocal: true,
      changedByServer: false,
    });
    expect(mergeMarkdownSafely("A\nB\n", "A\nB\n", "A\nB")).toMatchObject({
      status: "merged",
      mergedMarkdown: "A\nB",
      changedByLocal: false,
      changedByServer: true,
    });

    // One-sided frontmatter & typed fence changes merge cleanly
    const fmRes = mergeMarkdownSafely(
      "---\ntitle: Base\n---\n\nBody\n\nEnd",
      "---\ntitle: Local\n---\n\nBody\n\nEnd",
      "---\ntitle: Base\n---\n\nBody\n\nEnd server",
    );
    expect(fmRes.status).toBe("merged");

    const fenceOneSide = mergeMarkdownSafely(
      "```inkade-view\nmode: table\n```\n\nBody\n\nEnd",
      "```inkade-view\nmode: board\n```\n\nBody\n\nEnd",
      "```inkade-view\nmode: table\n```\n\nBody\n\nEnd server",
    );
    expect(fenceOneSide.status).toBe("merged");

    // Backtick in info string is not a fence opener
    const inlineBacktickFence = mergeMarkdownSafely(
      "Intro\n\nEnd",
      "Intro\n```a`b\n\nEnd",
      "Intro\n\nEnd server",
    );
    expect(inlineBacktickFence.status).toBe("merged");

    // Mismatched fence char / shorter closing marker / trailing info string stay unclosed
    expect(
      mergeMarkdownSafely("Intro\n\nEnd", "Intro\n~~~\ncode\n```\n\nEnd", "Intro\n\nEnd server").status,
    ).toBe("conflict");
    expect(
      mergeMarkdownSafely("Intro\n\nEnd", "Intro\n````\ncode\n```\n\nEnd", "Intro\n\nEnd server").status,
    ).toBe("conflict");
    expect(
      mergeMarkdownSafely("Intro\n\nEnd", "Intro\n```\ncode\n``` trailing\n\nEnd", "Intro\n\nEnd server").status,
    ).toBe("conflict");

    // Properly closed tilde fence merges cleanly
    expect(
      mergeMarkdownSafely("Intro\n\nEnd", "Intro\n~~~\ncode\n~~~\n\nEnd", "Intro\n\nEnd server").status,
    ).toBe("merged");

    // GFM tables: escaped pipes & fence-wrapped pipes merge; header/sep mismatch conflicts
    const validTable = mergeMarkdownSafely(
      "| A | B |\n| --- | --- |\n| x \\| y | z |\n\nTail\n\nNote",
      "| A | B |\n| --- | --- |\n| x \\| y | z1 |\n\nTail\n\nNote",
      "| A | B |\n| --- | --- |\n| x \\| y | z |\n\nTail\n\nNote server",
    );
    expect(validTable.status).toBe("merged");

    const badHeaderSep = mergeMarkdownSafely(
      "Intro\n\nEnd",
      "Intro\n| A | B | C |\n| --- | --- |\n| 1 | 2 | 3 |\n\nEnd",
      "Intro\n\nEnd server",
    );
    expect(badHeaderSep.status).toBe("conflict");

    const fencedPipes = mergeMarkdownSafely(
      "Intro\n\nEnd",
      "Intro\n```\n| A | B |\n| --- | --- |\n| 1 |\n```\n\nEnd",
      "Intro\n\nEnd server",
    );
    expect(fencedPipes.status).toBe("merged");

    // Non-matching closing fence char / trailing info string / shorter marker inside table scanner must stay fenced
    expect(
      mergeMarkdownSafely(
        "Intro\n\nMiddle\n\nEnd",
        "Intro\n\n~~~\ncode\n```\n| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n~~~\n\nMiddle\n\nEnd",
        "Intro\n\nMiddle\n\nEnd server",
      ).status,
    ).toBe("merged");
    expect(
      mergeMarkdownSafely(
        "Intro\n\nMiddle\n\nEnd",
        "Intro\n\n```\ncode\n``` keep-open\n| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n```\n\nMiddle\n\nEnd",
        "Intro\n\nMiddle\n\nEnd server",
      ).status,
    ).toBe("merged");
    expect(
      mergeMarkdownSafely(
        "Intro\n\nMiddle\n\nEnd",
        "Intro\n\n````\ncode\n```\n| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n````\n\nMiddle\n\nEnd",
        "Intro\n\nMiddle\n\nEnd server",
      ).status,
    ).toBe("merged");
    // Tilde fence with backtick in info string still opens a fence in CommonMark
    expect(
      mergeMarkdownSafely(
        "Intro\n\nEnd",
        "Intro\n~~~a`b\n| A | B |\n| --- | --- |\n| 1 |\n~~~\n\nEnd",
        "Intro\n\nEnd server",
      ).status,
    ).toBe("merged");

    // Non-pipe heading immediately ends table; non-pipe line before separator is not a header
    expect(
      mergeMarkdownSafely(
        "Intro\n\nMiddle\n\nEnd",
        "Intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n# After\na | b | c\n\nMiddle\n\nEnd",
        "Intro\n\nMiddle\n\nEnd server",
      ).status,
    ).toBe("merged");
    expect(
      mergeMarkdownSafely(
        "Intro\n\nEnd",
        "Intro\nNot a pipe header\n| --- | --- |\n\nEnd",
        "Intro\n\nEnd server",
      ).status,
    ).toBe("merged");

    // Frontmatter YAML errors, non-object YAML, and unclosed leading --- conflict
    expect(
      mergeMarkdownSafely("Body\n\nEnd", "---\nkey: [unclosed\n---\nBody\n\nEnd", "Body\n\nEnd server"),
    ).toMatchObject({ status: "conflict", reason: "ast_integrity_failed" });
    expect(
      mergeMarkdownSafely("Body\n\nEnd", "---\n- list\n---\nBody\n\nEnd", "Body\n\nEnd server"),
    ).toMatchObject({ status: "conflict", reason: "ast_integrity_failed" });
    expect(
      mergeMarkdownSafely("Body\n\nEnd", "---\ntitle: unclosed\nBody\n\nEnd", "Body\n\nEnd server"),
    ).toMatchObject({ status: "conflict", reason: "ast_integrity_failed" });
    expect(
      mergeMarkdownSafely("Body\n\nEnd", "Before\n\n---\ntitle: dup\n---\nBody\n\nEnd", "Body\n\nEnd server"),
    ).toMatchObject({ status: "merged" });
  });

  test("SyncPushErrorCode protocol SSOT covers every InkadeErrorCode and negotiates V3 strictly", () => {
    const allErrorCodes = Object.keys(ERROR_HTTP_STATUS) as InkadeErrorCode[];
    const wireSet = new Set<string>(SYNC_PUSH_ERROR_CODES.values);
    for (const code of allErrorCodes) {
      expect(wireSet.has(code)).toBe(true);
    }
    expect(isPermanentSyncRejectionCode("HARD_DELETE_BLOCKED")).toBe(true);
    expect(isPermanentSyncRejectionCode("INVALID_PARENT_CYCLE")).toBe(true);
    expect(isPermanentSyncRejectionCode("VERSION_CONFLICT")).toBe(true);
    expect(isPermanentSyncRejectionCode("SECTION_NOT_FOUND")).toBe(true);
    expect(isPermanentSyncRejectionCode("SESSION_EXPIRED")).toBe(true);
    expect(isPermanentSyncRejectionCode("TOKEN_REVOKED")).toBe(true);
    expect(isPermanentSyncRejectionCode("RATE_LIMITED")).toBe(false);
    expect(isPermanentSyncRejectionCode("INTERNAL_ERROR")).toBe(false);
    expect(wireSet.has("GROUP_ABORTED")).toBe(true);
    expect(isPermanentSyncRejectionCode("GROUP_ABORTED")).toBe(false);

    expect(LEGACY_WIRE_PROTOCOL_VERSION).toBe(3);
    expect(SYNC_WIRE_PROTOCOL_VERSION).toBe(SYNC_MAX_PROTOCOL_VERSION);
    expect(negotiateSyncProtocolVersion(1, 1)).toBeNull();
    expect(negotiateSyncProtocolVersion(1, SYNC_WIRE_PROTOCOL_VERSION - 1)).toBeNull();
    expect(
      negotiateSyncProtocolVersion(SYNC_WIRE_PROTOCOL_VERSION - 1, SYNC_WIRE_PROTOCOL_VERSION - 1),
    ).toBeNull();
    expect(
      negotiateSyncProtocolVersion(SYNC_WIRE_PROTOCOL_VERSION - 1, SYNC_WIRE_PROTOCOL_VERSION),
    ).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(
      negotiateSyncProtocolVersion(SYNC_WIRE_PROTOCOL_VERSION, SYNC_WIRE_PROTOCOL_VERSION),
    ).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(
      negotiateSyncProtocolVersion(SYNC_WIRE_PROTOCOL_VERSION + 1, SYNC_WIRE_PROTOCOL_VERSION),
    ).toBeNull();
    expect(
      negotiateSyncProtocolVersion(
        SYNC_WIRE_PROTOCOL_VERSION + 0.5,
        SYNC_WIRE_PROTOCOL_VERSION + 0.5,
      ),
    ).toBeNull();
  });

  test("validates V3 push/pull requests, CVR roots[], entityTypeManifestHash, workspaceSchemaVersion, and rejects legacy V1/V2 ops", () => {
    const pushParsed = syncPushRequestSchema.safeParse({
      clientId: "cli_web_1",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          clientId: "cli_web_1",
          clientSeq: 1,
          partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          groupId: "grp_promote_1",
          createdAt: "2026-12-11T00:00:00.000Z",
          op: {
            op: "object.upsert",
            entityType: "task",
            entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            payload: {
              spaceId: "spc_research",
              title: "Ship V3 protocol",
              priority: "p1",
            },
          },
        },
        {
          mutationId: "mut_01ARZ3NDEKTSV4RRFFQ69G5FAW",
          clientId: "cli_web_1",
          clientSeq: 2,
          partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          groupId: "grp_promote_1",
          createdAt: "2026-12-11T00:00:01.000Z",
          op: {
            op: "relation.mutate",
            relation: "entity_link",
            action: "create",
            entityId: "lnk_01ARZ3NDEKTSV4RRFFQ69G5FAX",
            input: {
              srcType: "document",
              srcId: "doc_1",
              dstType: "task",
              dstId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
              relationKind: "derived_from",
            },
          },
        },
      ],
    });
    expect(pushParsed.success).toBe(true);

    expect(
      syncMutationOpSchema.safeParse({
        op: "relation.mutate",
        relation: "object_blob",
        action: "bind",
        entityId: "eat_1",
        blobId: "att_1",
        targetType: "task",
        targetId: "tsk_1",
        role: "inline",
      }).success,
    ).toBe(true);

    expect(
      syncMutationOpSchema.safeParse({
        op: "relation.mutate",
        relation: "entity_tag",
        action: "attach",
        entityId: "etg_1",
        targetType: "task",
        targetId: "tsk_1",
        tagKey: "#Kernel/V3",
      }).success,
    ).toBe(true);

    // Incompatible protocol versions parse here and reach service-level mismatch handling;
    // deleted legacy V1/V2 operation shapes are still rejected at the schema layer.
    expect(
      syncPushRequestSchema.safeParse({
        clientId: "cli_web_1",
        protocolVersion: 2,
        mutations: pushParsed.success ? pushParsed.data.mutations.slice(0, 1) : [],
      }).success,
    ).toBe(true);
    expect(
      syncMutationOpSchema.safeParse({
        kind: "task.create",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        input: { spaceId: "spc_1", title: "Legacy V2" },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        kind: ["markdown_task", "patch"].join("."),
        entityId: "doc_1",
        selector: { blockKey: "b1", title: "Old" },
        patch: { checked: true },
      }).success,
    ).toBe(false);
    expect(
      syncMutationOpSchema.safeParse({
        kind: ["attachment", "bind_document"].join("."),
        entityId: "att_1",
        documentId: "doc_1",
      }).success,
    ).toBe(false);

    // Non-overlapping pull protocol ranges parse so the service can return PROTOCOL_VERSION_MISMATCH;
    // CVR roots[] remain accepted on V3 requests.
    expect(
      syncPullRequestSchema.safeParse({
        clientId: "cli_web_1",
        minProtocolVersion: 2,
        maxProtocolVersion: 2,
        mode: "bootstrap_hot",
        lastSyncSeq: 0,
      }).success,
    ).toBe(true);

    const cvrRoots = syncPullCvrRootsSchema.parse({
      roots: [
        { entityType: "space", entityIds: ["spc_1"] },
        { entityType: "project", entityIds: ["prj_1"] },
        { entityType: "task", entityIds: ["tsk_1"] },
        { entityType: "custom:media_asset", entityIds: ["obj_1"] },
      ],
    });
    const pullParsed = syncPullRequestSchema.safeParse({
      clientId: "cli_web_1",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 12,
      cvrRoots,
    });
    expect(pullParsed.success).toBe(true);

    // Response schemas require entityTypeManifestHash + workspaceSchemaVersion and support assignedFields
    const pushResult = syncPushMutationResultSchema.parse({
      mutationId: "mut_1",
      status: "applied",
      entityType: "task",
      entityId: "tsk_1",
      newVersion: 1,
      syncSeq: 42,
      assignedFields: { sequenceNumber: 42, taskKey: "INK-42" },
    });
    expect(pushResult.status).toBe("applied");
    if (pushResult.status === "applied") {
      expect(pushResult.assignedFields).toEqual({ sequenceNumber: 42, taskKey: "INK-42" });
    }

    expect(
      syncPushResponseSchema.parse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        syncEpoch: "ep_1",
        serverCurrentSeq: 42,
        results: [pushResult],
      }).entityTypeManifestHash,
    ).toBe(ENTITY_TYPE_MANIFEST_HASH);

    expect(
      syncPullResponseSchema.parse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_1",
        serverCurrentSeq: 42,
        bootstrapStartSeq: null,
        scopeHash: "abc123",
        rebootstrapRequired: false,
        rebootstrapReason: null,
        entries: [
          {
            entityType: "task",
            entityId: "tsk_1",
            op: "put",
            syncSeq: 42,
            scopeRootType: "task",
            scopeRootId: "tsk_1",
            spaceId: "spc_1",
            data: { id: "tsk_1", taskKey: "INK-42" },
          },
        ],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 42,
      }).workspaceSchemaVersion,
    ).toBe(4);

    // Sync V4 discriminated union negative contract checks
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_rej_entity",
        status: "rejected",
        errorCode: "FORBIDDEN",
        entity: { id: "doc_1" },
      }).success,
    ).toBe(false);
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_rej_replay",
        status: "rejected",
        errorCode: "FORBIDDEN",
        idempotentReplay: true,
      }).success,
    ).toBe(false);
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_rej_nocode",
        status: "rejected",
      }).success,
    ).toBe(false);
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_conflict_replay",
        status: "conflict",
        idempotentReplay: true,
      }).success,
    ).toBe(false);
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_redirect_no_canon",
        status: "redirected",
      }).success,
    ).toBe(false);
    expect(
      syncPushMutationResultSchema.safeParse({
        mutationId: "mut_applied_err",
        status: "applied",
        errorCode: "INTERNAL_ERROR",
      }).success,
    ).toBe(false);
    expect(
      syncPushResponseSchema.safeParse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: [],
      }).success,
    ).toBe(false);
    expect(
      syncPullResponseSchema.safeParse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        bootstrapStartSeq: null,
        scopeHash: "abc123",
        rebootstrapRequired: true,
        rebootstrapReason: null,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 0,
      }).success,
    ).toBe(false);
    expect(
      syncPullResponseSchema.safeParse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        bootstrapStartSeq: null,
        scopeHash: "abc123",
        rebootstrapRequired: false,
        rebootstrapReason: null,
        entries: [
          {
            entityType: "task",
            entityId: "tsk_1",
            op: "del",
            syncSeq: 2,
            scopeRootType: "task",
            scopeRootId: "tsk_1",
          },
        ],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
      }).success,
    ).toBe(false);
    expect(
      syncPullResponseSchema.safeParse({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        bootstrapStartSeq: null,
        scopeHash: "abc123",
        rebootstrapRequired: false,
        rebootstrapReason: null,
        entries: [
          {
            entityType: "task",
            entityId: "tsk_1",
            op: "del",
            syncSeq: 2,
            scopeRootType: "task",
            scopeRootId: "tsk_1",
            spaceId: null,
          },
        ],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
      }).success,
    ).toBe(true);
    // Reject legacy v3 wire responses against strict v4 schema
    expect(
      syncPushResponseSchema.safeParse({
        protocolVersion: LEGACY_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: [],
      }).success,
    ).toBe(false);
  });

  test("exposes the PROTOCOL_VERSION_MISMATCH contract and only rejects malformed protocol versions at the schema layer", () => {
    expect(PROTOCOL_VERSION_MISMATCH).toBe("PROTOCOL_VERSION_MISMATCH");
    expect(SYNC_PUSH_ERROR_CODES.values).toContain(PROTOCOL_VERSION_MISMATCH);
    expect(isPermanentSyncRejectionCode(PROTOCOL_VERSION_MISMATCH)).toBe(true);

    const sampleMutation = {
      mutationId: "mut_proto_1",
      clientId: "cli_web_1",
      clientSeq: 1,
      partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      createdAt: "2026-12-11T00:00:00.000Z",
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: "tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        payload: { spaceId: "spc_research", title: "Protocol boundary probe" },
      },
    } as const;

    for (const protocolVersion of [
      1,
      SYNC_WIRE_PROTOCOL_VERSION - 1,
      SYNC_WIRE_PROTOCOL_VERSION + 1,
      99,
    ]) {
      const parsed = syncPushRequestSchema.safeParse({
        clientId: "cli_web_1",
        protocolVersion,
        mutations: [sampleMutation],
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.protocolVersion).toBe(protocolVersion);
    }
    expect(
      syncPushRequestSchema.safeParse({
        clientId: "cli_web_1",
        protocolVersion: 0,
        mutations: [sampleMutation],
      }).success,
    ).toBe(false);
    expect(
      syncPushRequestSchema.safeParse({
        clientId: "cli_web_1",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 0.5,
        mutations: [sampleMutation],
      }).success,
    ).toBe(false);

    for (const [minProtocolVersion, maxProtocolVersion] of [
      [1, SYNC_WIRE_PROTOCOL_VERSION - 1],
      [SYNC_WIRE_PROTOCOL_VERSION + 1, SYNC_WIRE_PROTOCOL_VERSION + 2],
      [SYNC_WIRE_PROTOCOL_VERSION, SYNC_WIRE_PROTOCOL_VERSION - 1],
    ] as const) {
      const parsed = syncPullRequestSchema.safeParse({
        clientId: "cli_web_1",
        minProtocolVersion,
        maxProtocolVersion,
        mode: "delta",
        lastSyncSeq: 0,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.minProtocolVersion).toBe(minProtocolVersion);
        expect(parsed.data.maxProtocolVersion).toBe(maxProtocolVersion);
      }
    }
    expect(
      syncPullRequestSchema.safeParse({
        clientId: "cli_web_1",
        minProtocolVersion: 0,
        maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
      }).success,
    ).toBe(false);

    const mismatchDetails = syncProtocolVersionMismatchDetailsSchema.parse({
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
      supportedMinProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    });
    expect(mismatchDetails).toEqual({
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
      supportedMinProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      supportedMaxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    });
    expect(
      syncProtocolVersionMismatchErrorSchema.parse({
        error: {
          code: PROTOCOL_VERSION_MISMATCH,
          message: "Unsupported sync protocolVersion 2",
          details: mismatchDetails,
        },
      }).error.code,
    ).toBe(PROTOCOL_VERSION_MISMATCH);
    expect(
      syncProtocolVersionMismatchDetailsSchema.safeParse({
        supportedMinProtocolVersion: 0,
        supportedMaxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      }).success,
    ).toBe(false);
    expect(
      syncProtocolVersionMismatchErrorSchema.safeParse({
        error: { code: "VALIDATION_ERROR", message: "legacy mismatch code" },
      }).success,
    ).toBe(false);
  });

  test("aligns SyncChecksumsRequest.manual, SyncPullRequestInput defaults, and readonly SyncPushRequest.mutations with Zod schemas", () => {
    const defaultPullParsed = syncPullRequestSchema.parse({ clientId: "cli_defaults" });
    expect(defaultPullParsed).toEqual({
      clientId: "cli_defaults",
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });

    const manualChecksumParsed = syncChecksumsRequestSchema.parse({
      clientId: "cli_chk",
      clientSyncSeq: 5,
      syncEpoch: "ep_1",
      manual: true,
    });
    expect(manualChecksumParsed.manual).toBe(true);
    expect(
      syncChecksumsRequestSchema.safeParse({
        clientId: "cli_chk",
        clientSyncSeq: 5,
        syncEpoch: "ep_1",
        manual: "yes",
      }).success,
    ).toBe(false);

    // Compile-time type parity assertions between pure TS contracts and Zod schema inputs/outputs
    const pullInput: SyncPullRequestInput = { clientId: "cli_input" };
    const pullInputAsSchemaIn: z.input<typeof syncPullRequestSchema> = pullInput;
    const pullParsedAsContract: SyncPullRequest = defaultPullParsed;

    const checksumsContract: SyncChecksumsRequest = {
      clientId: "cli_chk",
      clientSyncSeq: 5,
      syncEpoch: "ep_1",
      manual: true,
    };
    const checksumsParsedAsContract: SyncChecksumsRequest = manualChecksumParsed;
    const checksumsContractAsIn: z.input<typeof syncChecksumsRequestSchema> = checksumsContract;

    const readonlyMutations: readonly SyncMutationEnvelope[] = [
      {
        mutationId: "mut_ro_1",
        clientId: "cli_ro",
        clientSeq: 1,
        partitionKey: "task:tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        createdAt: "2026-12-11T00:00:00.000Z",
        op: {
          op: "object.upsert",
          entityType: "task",
          entityId: asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
          payload: { spaceId: asSpaceId("spc_research"), title: "Readonly mutation array" },
        },
      },
    ];
    const pushParsed = syncPushRequestSchema.parse({
      clientId: "cli_ro",
      mutations: readonlyMutations,
    });
    const pushParsedAsContract: SyncPushRequest = pushParsed;
    const pushContractAsOut: z.output<typeof syncPushRequestSchema> = pushParsedAsContract;

    expect(pullInputAsSchemaIn.clientId).toBe("cli_input");
    expect(pullParsedAsContract.mode).toBe("delta");
    expect(checksumsParsedAsContract.manual).toBe(true);
    expect(checksumsContractAsIn.clientId).toBe("cli_chk");
    expect(pushContractAsOut.mutations).toHaveLength(1);
  });

  test("validates pure protocol version/range helpers and non-strict Stage-3 protocol header schemas", () => {
    const cur = SYNC_WIRE_PROTOCOL_VERSION;
    expect(checkSyncProtocolVersion(cur)).toEqual({ ok: true, version: cur });
    expect(checkSyncProtocolVersion(cur - 1)).toEqual({ ok: false, min: cur, max: cur });
    expect(checkSyncProtocolVersion(cur + 1)).toEqual({ ok: false, min: cur, max: cur });
    expect(checkSyncProtocolVersion(cur + 0.5)).toEqual({ ok: false, min: cur, max: cur });

    expect(resolveSyncProtocolRange(undefined, undefined)).toEqual({ kind: "ok", version: cur });
    expect(resolveSyncProtocolRange(undefined, cur - 1)).toEqual({ kind: "mismatch", max: cur - 1 });
    expect(resolveSyncProtocolRange(undefined, cur + 1)).toEqual({ kind: "ok", version: cur });
    expect(resolveSyncProtocolRange(cur + 1, undefined)).toEqual({ kind: "mismatch", min: cur + 1 });
    expect(resolveSyncProtocolRange(cur - 1, undefined)).toEqual({ kind: "ok", version: cur });
    expect(resolveSyncProtocolRange(1, cur - 1)).toEqual({ kind: "mismatch", min: 1, max: cur - 1 });
    expect(resolveSyncProtocolRange(cur + 1, cur + 2)).toEqual({
      kind: "mismatch",
      min: cur + 1,
      max: cur + 2,
    });
    expect(resolveSyncProtocolRange(1, cur)).toEqual({ kind: "ok", version: cur });
    expect(resolveSyncProtocolRange(cur + 1, cur - 1)).toEqual({ kind: "invalid" });
    expect(resolveSyncProtocolRange(0, undefined)).toEqual({ kind: "invalid" });
    expect(resolveSyncProtocolRange(undefined, 0)).toEqual({ kind: "invalid" });

    expect(syncPushProtocolHeaderSchema.parse({ protocolVersion: cur - 1, ops: [] })).toEqual({
      protocolVersion: cur - 1,
    });
    expect(
      syncChecksumsProtocolHeaderSchema.parse({ protocolVersion: cur - 1, entityTypes: ["legacy"] }),
    ).toEqual({
      protocolVersion: cur - 1,
    });
    expect(
      syncPullProtocolHeaderSchema.parse({ maxProtocolVersion: cur - 1, mode: "legacy_full" }),
    ).toEqual({
      maxProtocolVersion: cur - 1,
    });
    expect(syncPushProtocolHeaderSchema.safeParse({ protocolVersion: 0 }).success).toBe(false);
    expect(syncChecksumsRequestSchema.parse({
      clientId: "cli_chk_v",
      protocolVersion: cur,
      clientSyncSeq: 0,
      syncEpoch: "ep_1",
    }).protocolVersion).toBe(cur);
  });

  test("computeScopeHash normalizes tagAllowlist casing, '#' prefixes, and drops empty normalized entries", () => {
    const baseScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    };
    expect(computeScopeHash({ ...baseScope, tagAllowlist: ["#Work", "work", "   ", "#"] })).toBe(
      computeScopeHash({ ...baseScope, tagAllowlist: ["work"] }),
    );
    expect(computeScopeHash({ ...baseScope, tagAllowlist: ["   ", "#"] })).toBe(
      computeScopeHash({ ...baseScope, tagAllowlist: [] }),
    );
    expect(computeScopeHash({ ...baseScope, tagAllowlist: [] })).not.toBe(
      computeScopeHash(baseScope),
    );
    expect(
      computeScopeHash({ ...baseScope, allowedEntityTypes: ["custom:*", "custom:invoice"] }),
    ).toBe(computeScopeHash({ ...baseScope, allowedEntityTypes: ["custom:*"] }));
  });
});
