import { describe, expect, test } from "bun:test";
import {
  computeUtf8ByteLength,
  configureTokenCountingMode,
  countBpeTokens,
  countTokensForMode,
  resetTokenCountingForTests,
  truncateToTokenBudget,
} from "./token-counting.ts";
import {
  settleBudgetedDocument,
  TokenBudgetLedger,
  type SettleBudgetedDocumentOptions,
} from "./token-budget-ledger.ts";

function assertLedgerInvariant<T>(
  options: SettleBudgetedDocumentOptions<T>,
  result: ReturnType<typeof settleBudgetedDocument<T>>,
): void {
  const tokenBudget = Math.max(0, Math.floor(options.tokenBudget));
  expect(result.renderedText).toBeDefined();
  expect(result.totalTokens).toBe(countBpeTokens(result.renderedText));
  expect(result.totalTokens).toBeLessThanOrEqual(tokenBudget);
  expect(result.totalUtf8Bytes).toBe(computeUtf8ByteLength(result.renderedText));
  if (options.maxUtf8Bytes !== undefined) {
    expect(result.totalUtf8Bytes).toBeLessThanOrEqual(Math.max(0, Math.floor(options.maxUtf8Bytes)));
  }
  const sumItemTokens = result.items.reduce((sum, item) => sum + item.tokens, 0);
  expect(sumItemTokens).toBeLessThanOrEqual(result.totalTokens);
  for (const item of result.items) {
    if (item.status === "omitted") {
      expect(item.tokens).toBe(0);
      expect(item.text).toBe("");
      expect(item.content).toBe("");
    } else {
      expect(item.tokens).toBeGreaterThanOrEqual(0);
      expect(result.renderedText.includes(item.text)).toBe(true);
      if (item.status === "included") {
        expect(item.text).toBe(
          `${options.items[item.index]?.prefix ?? ""}${item.content}${options.items[item.index]?.suffix ?? ""}`,
        );
      }
    }
  }
}

describe("@inkade/core token-budget-ledger", () => {
  test("settles header, per-item wrapper/trust tags, separators and footer from actual emitted text", () => {
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        const options = {
          tokenBudget: 500,
          header: "# Pack\n",
          footer: "\n(end)",
          separator: "\n\n---\n\n",
          items: [
            { prefix: "[1] Owner\n", content: "Owner body alpha beta.", suffix: "\n</owner>", meta: 1 },
            {
              prefix: "[2] Untrusted\nnotice\n<untrusted>\n",
              content: "External body gamma delta.",
              suffix: "\n</untrusted>",
              meta: 2,
            },
          ],
        } satisfies SettleBudgetedDocumentOptions<number>;
        const result = settleBudgetedDocument(options);
        expect(new TokenBudgetLedger(options).settle()).toEqual(result);
        assertLedgerInvariant(options, result);
        expect(result.truncationReason).toBe("none");
        expect(result.items.map((item) => item.status)).toEqual(["included", "included"]);
        expect(result.renderedText).toBe(
          `# Pack\n${options.items[0]!.prefix}${options.items[0]!.content}${options.items[0]!.suffix}\n\n---\n\n${options.items[1]!.prefix}${options.items[1]!.content}${options.items[1]!.suffix}\n(end)`,
        );
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("holds totalTokens === countBpeTokens(renderedText) <= budget across boundary behaviour and ellipsis", () => {
    const items = [
      { prefix: "## One\n", content: "First candidate body with repeated words. ".repeat(6), meta: "one" },
      { prefix: "## Two\n", content: "Second candidate body with dense tokens a1a1b2b2. ".repeat(6), meta: "two" },
      { prefix: "## Three\n", content: "Third candidate 中文内容重复出现用于验证容量边界。".repeat(8), meta: "three" },
    ];
    const budgets = [0, 1, 8, 17, 33, 64, 120];
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        for (const budget of budgets) {
          const options = {
            tokenBudget: budget,
            separator: "\n\n",
            truncationSuffix: "\n…",
            items,
          } satisfies SettleBudgetedDocumentOptions<string>;
          const result = settleBudgetedDocument(options);
          assertLedgerInvariant(options, result);
          if (budget === 0) expect(result.renderedText).toBe("");
          if (result.truncationReason === "none") {
            expect(result.items.every((item) => item.status === "included")).toBe(true);
          }
        }
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("supports independent maxUtf8Bytes cap without using bytes as the token ruler", () => {
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        const options = {
          tokenBudget: 500,
          maxUtf8Bytes: 120,
          items: [
            {
              prefix: "来源: ",
              content: "知识库需要把离线同步、权限边界、增量分块与全文检索统一在一个稳定的内核里。🚀".repeat(8),
            },
          ],
        } satisfies SettleBudgetedDocumentOptions;
        const result = settleBudgetedDocument(options);
        assertLedgerInvariant(options, result);
        expect(result.items[0]?.status).toBe("truncated");
        expect(result.totalUtf8Bytes).toBeLessThanOrEqual(120);
        expect(result.totalTokens).toBeLessThanOrEqual(500);
        expect(result.truncationReason).toBe("utf8_byte_budget");
      } finally {
        resetTokenCountingForTests();
      }
    }

    for (const [label, body] of [
      ["en", "Inkade keeps context budget accounting honest for normal English prose and code."],
      ["zh", "知识库需要把离线同步、权限边界、增量分块与全文检索统一在一个稳定的内核里。"],
    ] as const) {
      resetTokenCountingForTests();
      const options = {
        tokenBudget: 120,
        items: [{ content: `${body} `.repeat(30) }],
      } satisfies SettleBudgetedDocumentOptions;
      const result = settleBudgetedDocument(options);
      assertLedgerInvariant(options, result);
      expect(result.totalTokens).toBeGreaterThanOrEqual(90);
      expect(countTokensForMode(result.renderedText, "bpe")).toBeGreaterThanOrEqual(90);
      if (label === "zh") expect(result.renderedText).toContain("知识库");
    }
    resetTokenCountingForTests();
  });

  test("drop_from_start drops leading low-precedence items first, then truncates the last survivor", () => {
    resetTokenCountingForTests();
    try {
      const high = { prefix: "### High\n", content: "High precedence directive text. ".repeat(4) };
      const low = { prefix: "### Low\n", content: "Low precedence directive text. ".repeat(4) };
      const highOnly = `${high.prefix}${high.content}`;
      const both = countBpeTokens(`${low.prefix}${low.content}\n\n${highOnly}`);
      const budget = Math.max(1, both - 1);
      const options = {
        tokenBudget: budget,
        separator: "\n\n",
        selection: "drop_from_start" as const,
        items: [low, high],
      } satisfies SettleBudgetedDocumentOptions;
      const result = settleBudgetedDocument(options);
      assertLedgerInvariant(options, result);
      expect(result.items[0]?.status).toBe("omitted");
      expect(result.items[1]?.status === "included" || result.items[1]?.status === "truncated").toBe(true);
      expect(result.renderedText).toContain("High precedence");
      expect(result.renderedText).not.toContain("Low precedence");

      const tinyBudget = Math.max(1, countBpeTokens(high.prefix) + 4);
      const truncated = settleBudgetedDocument({
        tokenBudget: tinyBudget,
        separator: "\n\n",
        selection: "drop_from_start",
        items: [low, high],
      });
      expect(truncated.items[0]?.status).toBe("omitted");
      expect(truncated.items[1]?.status).toBe("truncated");
      expect(truncated.totalTokens).toBeLessThanOrEqual(tinyBudget);
      expect(truncated.totalTokens).toBe(countBpeTokens(truncated.renderedText));
    } finally {
      resetTokenCountingForTests();
    }
  });

  test("enforces maxItemTokens including wrappers and stopOnOmission prevents ghost trailing items", () => {
    resetTokenCountingForTests();
    try {
      const itemCap = 24;
      const options = {
        tokenBudget: 500,
        maxItemTokens: itemCap,
        items: [{ prefix: "## Header\n", content: "Body sentence repeated. ".repeat(20) }],
      } satisfies SettleBudgetedDocumentOptions;
      const result = settleBudgetedDocument(options);
      assertLedgerInvariant(options, result);
      expect(result.items[0]?.status).toBe("truncated");
      expect(result.items[0]?.tokens).toBeLessThanOrEqual(itemCap);
      expect(countBpeTokens(result.items[0]?.text ?? "")).toBeLessThanOrEqual(itemCap);

      const stop = settleBudgetedDocument({
        tokenBudget: 40,
        stopOnOmission: true,
        items: [
          { prefix: "[1] ", content: "short ok" },
          { prefix: `[2] ${"x".repeat(400)}\n`, content: "cannot fit wrapper" },
          { prefix: "[3] ", content: "must never appear" },
        ],
      });
      expect(stop.items[0]?.status).toBe("included");
      expect(stop.items[1]?.status).toBe("omitted");
      expect(stop.items[2]?.status).toBe("omitted");
      expect(stop.renderedText).not.toContain("[2]");
      expect(stop.renderedText).not.toContain("[3]");
      expect(stop.totalTokens).toBeLessThanOrEqual(40);
      expect(stop.totalTokens).toBe(countBpeTokens(stop.renderedText));
      expect(truncateToTokenBudget(stop.renderedText, 40)).toBe(stop.renderedText);
    } finally {
      resetTokenCountingForTests();
    }
  });

  test("[P1-1] enforces maxItemTokens on assembled prefix+content+suffix across BPE boundary splits", () => {
    resetTokenCountingForTests();
    configureTokenCountingMode("bpe");
    try {
      const minNoClose = settleBudgetedDocument({
        tokenBudget: 500,
        maxItemTokens: 6,
        items: [{ prefix: "foo\n", content: "bar", suffix: "\n</tag" }],
      });
      assertLedgerInvariant({ tokenBudget: 500, maxItemTokens: 6, items: [{ prefix: "foo\n", content: "bar", suffix: "\n</tag" }] }, minNoClose);
      expect(countBpeTokens(minNoClose.items[0]?.text ?? "")).toBeLessThanOrEqual(6);

      const tightNoClose = settleBudgetedDocument({
        tokenBudget: 500,
        maxItemTokens: 5,
        items: [{ prefix: "foo\n", content: "bar", suffix: "\n</tag" }],
      });
      expect(tightNoClose.items[0]?.status).toBe("omitted");
      expect(countBpeTokens(tightNoClose.renderedText)).toBe(0);

      const minWithClose = settleBudgetedDocument({
        tokenBudget: 500,
        maxItemTokens: 6,
        items: [{ prefix: "foo\n", content: "bar", suffix: "\n</tag>" }],
      });
      expect(minWithClose.items[0]?.status).toBe("omitted");
      expect(minWithClose.totalTokens).toBe(0);

      const trimmedWithClose = settleBudgetedDocument({
        tokenBudget: 500,
        maxItemTokens: 7,
        items: [{ prefix: "foo\n", content: "bar baz qux", suffix: "\n</tag>" }],
      });
      assertLedgerInvariant({ tokenBudget: 500, maxItemTokens: 7, items: [{ prefix: "foo\n", content: "bar baz qux", suffix: "\n</tag>" }] }, trimmedWithClose);
      expect(trimmedWithClose.items[0]?.status).toBe("truncated");
      expect(trimmedWithClose.items[0]?.text).toBe("foo\nbar\n</tag>");
      expect(countBpeTokens(trimmedWithClose.items[0]?.text ?? "")).toBeLessThanOrEqual(7);
    } finally {
      resetTokenCountingForTests();
    }
  });

  test("[P1-3] drop_from_start scales beyond 1024 items without exhausting guard or clearing tail survivors", () => {
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        const items = Array.from({ length: 1200 }, (_, i) => ({
          prefix: `[${i}] `,
          content: `Priority directive payload ${i} for budget retention.`,
        }));
        const options = {
          tokenBudget: 50,
          maxItemTokens: 15,
          separator: "\n",
          selection: "drop_from_start",
          items,
        } satisfies SettleBudgetedDocumentOptions;
        const startedAt = performance.now();
        const result = settleBudgetedDocument(options);
        const elapsedMs = performance.now() - startedAt;

        assertLedgerInvariant(options, result);
        expect(result.items[1199]?.status).toBe("included");
        expect(result.renderedText).toContain("[1199] Priority directive payload 1199");
        expect(result.totalTokens).toBeGreaterThan(0);
        expect(result.totalTokens).toBeLessThanOrEqual(50);
        expect(elapsedMs).toBeLessThan(250);

        const byteOnlyItems = Array.from({ length: 1200 }, (_, i) => ({
          prefix: `${i}:`,
          content: "高优条目",
        }));
        const byteOnly = settleBudgetedDocument({
          tokenBudget: 10_000,
          maxUtf8Bytes: 64,
          separator: "\n",
          selection: "drop_from_start",
          items: byteOnlyItems,
        });
        expect(byteOnly.items[1199]?.status).toBe("included");
        expect(byteOnly.totalUtf8Bytes).toBeLessThanOrEqual(64);
        expect(byteOnly.truncationReason).toBe("utf8_byte_budget");

        const manySurvivors = settleBudgetedDocument({
          tokenBudget: 4600,
          separator: "\n",
          selection: "drop_from_start",
          items: Array.from({ length: 1300 }, (_, i) => ({ prefix: `${i}:`, content: "x" })),
        });
        expect(manySurvivors.items[1299]?.status).toBe("included");
        expect(manySurvivors.items.filter((item) => item.status !== "omitted").length).toBeGreaterThan(1024);
        expect(manySurvivors.totalTokens).toBeLessThanOrEqual(4600);
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("[P2-1 & P2-2] assigns non-zero tokens to non-empty items and reports pure utf8_byte_budget omissions accurately", () => {
    resetTokenCountingForTests();
    try {
      const abOpts = {
        tokenBudget: 100,
        separator: "\n",
        items: [{ content: "AB" }, { content: "AB" }],
      } satisfies SettleBudgetedDocumentOptions;
      const ab = settleBudgetedDocument(abOpts);
      assertLedgerInvariant(abOpts, ab);
      expect(ab.items.map((item) => item.tokens)).toEqual([1, 1]);

      const nonMonoOpts = {
        tokenBudget: 100,
        separator: "",
        items: [{ content: "a1a1" }, { content: "bcdefghij" }],
      } satisfies SettleBudgetedDocumentOptions;
      const nonMono = settleBudgetedDocument(nonMonoOpts);
      assertLedgerInvariant(nonMonoOpts, nonMono);
      expect(nonMono.items.every((item) => item.tokens > 0)).toBe(true);
      expect(nonMono.items.reduce((sum, item) => sum + item.tokens, 0)).toBeLessThanOrEqual(nonMono.totalTokens);
    } finally {
      resetTokenCountingForTests();
    }

    for (const mode of ["estimate", "bpe"] as const) {
      for (const selection of ["sequential", "drop_from_start"] as const) {
        resetTokenCountingForTests();
        configureTokenCountingMode(mode);
        try {
          if (mode === "bpe") {
            const bpeMerge = settleBudgetedDocument({
              tokenBudget: 100,
              separator: "",
              selection,
              items: [{ content: "hello " }, { content: "world" }],
            });
            expect(bpeMerge.items.every((item) => item.tokens > 0)).toBe(true);
          }

          const pureByteOmit = settleBudgetedDocument({
            tokenBudget: 1000,
            maxUtf8Bytes: 5,
            selection,
            items: [{ prefix: "HDR:", content: "中文内容" }],
          });
          expect(pureByteOmit.items[0]?.status).toBe("omitted");
          expect(pureByteOmit.totalUtf8Bytes).toBeLessThanOrEqual(5);
          expect(pureByteOmit.truncationReason).toBe("utf8_byte_budget");

          const bothHit = settleBudgetedDocument({
            tokenBudget: 3,
            maxUtf8Bytes: 5,
            selection,
            items: [{ prefix: "HDR:", content: "中文内容重复很多次" }],
          });
          expect(bothHit.items[0]?.status).toBe("omitted");
          expect(bothHit.truncationReason).toBe("token_and_utf8_byte_budget");
        } finally {
          resetTokenCountingForTests();
        }
      }
    }
  });
});
