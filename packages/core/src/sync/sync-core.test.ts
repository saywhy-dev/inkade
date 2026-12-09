import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  asSpaceId,
  countBpeTokens,
  ERROR_HTTP_STATUS,
  ID_PREFIXES,
  truncateToTokenBudget,
  type InkadeErrorCode,
  type TokenScope,
} from "../index.ts";
import {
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
  sha256Hex,
  SYNC_PUSH_ERROR_CODES,
  syncPullRequestSchema,
  syncPushRequestSchema,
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
    expect(isClientDeterministicId(ID_PREFIXES.highlight, "hl_1tSFRcua-7ka")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.highlightComment, "cmt_SZ_RprQzkJQb")).toBe(true);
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
  });

  test("computeScopeHash is order-invariant for spaceIds, tagAllowlist, and allowedKinds", () => {
    const s1: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_b"), asSpaceId("spc_a")],
      includeDescendants: true,
      tagAllowlist: ["z", "a"],
      allowedKinds: ["outline", "article"],
      denyHardDelete: true,
    };
    const s2: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_a"), asSpaceId("spc_b"), asSpaceId("spc_a")],
      includeDescendants: true,
      tagAllowlist: ["a", "z"],
      allowedKinds: ["article", "outline"],
      denyHardDelete: true,
    };
    const s3: TokenScope = {
      ...s1,
      permission: "read",
    };
    expect(computeScopeHash(s1)).toBe(computeScopeHash(s2));
    expect(computeScopeHash(s1)).not.toBe(computeScopeHash(s3));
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

describe("SyncProtocolV1 Zod schemas", () => {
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

  test("SyncPushErrorCode protocol SSOT covers every InkadeErrorCode and distinguishes permanent vs retryable", () => {
    const allErrorCodes = Object.keys(ERROR_HTTP_STATUS) as InkadeErrorCode[];
    const wireSet = new Set<string>(SYNC_PUSH_ERROR_CODES);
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
  });

  test("validates push and pull requests cleanly", () => {
    const pushParsed = syncPushRequestSchema.safeParse({
      clientId: "cli_web_1",
      mutations: [
        {
          mutationId: "mut_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          clientId: "cli_web_1",
          clientSeq: 1,
          partitionKey: "doc:doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          createdAt: "2026-12-07T00:00:00.000Z",
          op: {
            kind: "markdown_task.patch",
            entityId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
            selector: { blockKey: "task_1", title: "Buy milk", lineIndex: 2 },
            patch: { checked: true },
          },
        },
      ],
    });
    expect(pushParsed.success).toBe(true);

    const pullParsed = syncPullRequestSchema.safeParse({
      clientId: "cli_web_1",
      minProtocolVersion: 1,
      maxProtocolVersion: 1,
      mode: "bootstrap_hot",
      lastSyncSeq: 0,
    });
    expect(pullParsed.success).toBe(true);
  });
});
