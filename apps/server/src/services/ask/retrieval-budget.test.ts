import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  configureTokenCountingMode,
  countBpeTokens,
  countTokensForMode,
  resetTokenCountingForTests,
  type ContentTrustTier,
} from "@inkade/core";
import { computeUtf8ByteLength } from "@inkade/core/compute-lite";
import {
  buildAskEvidencePrompt,
  settleAskEvidencePrompt,
  type AskEvidenceEntry,
} from "./retrieval.ts";

function makeTextEntry(options: {
  readonly index: number;
  readonly body: string;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title?: string | undefined;
}): AskEvidenceEntry {
  const trustTier = options.trustTier ?? "external_clip";
  const title = options.title ?? `Evidence ${options.index}`;
  return {
    citation: {
      kind: "text",
      target: { entityType: "document", entityId: `doc_evidence_${options.index}` },
      title,
      spaceId: asSpaceId("spc_research"),
      trustTier,
      score: 1,
      docKind: "article",
      headingPath: `Section ${options.index}`,
      nodeId: null,
      excerpt: `Excerpt ${options.index}`,
    },
    fullBody: options.body,
  };
}

function indexedMetaLines(prompt: string): number[] {
  return [...prompt.matchAll(/^\[(\d+)\] \[/gm)].map((match) => Number(match[1]));
}

function expectCitationAlignment(
  result: ReturnType<typeof settleAskEvidencePrompt>,
  entries: readonly AskEvidenceEntry[],
): void {
  const indexes = result.citations.map((citation) => citation.index);
  expect(indexes).toEqual(indexes.map((_, i) => i + 1));
  expect(indexedMetaLines(result.evidencePrompt)).toEqual(indexes);
  for (const citation of result.citations) {
    const source = entries[citation.index - 1];
    if (!source) throw new Error(`Missing source entry for citation ${citation.index}`);
    expect(citation.target).toEqual(source.citation.target);
    expect(result.evidencePrompt).toContain(
      `[${citation.index}] [${citation.target.entityType}] ${citation.title} (${citation.target.entityId})`,
    );
    if (citation.trustTier !== "owner_authored") {
      const tag = `ask_untrusted_source_${citation.index}`;
      expect(result.evidencePrompt).toContain(`<${tag}>`);
      expect(result.evidencePrompt).toContain(`</${tag}>`);
      expect(result.evidencePrompt).toContain(`Trust: ${citation.trustTier}`);
    }
  }
}

describe("apps/server ask retrieval unified budget ledger", () => {
  test("counts question, meta, trust notice, untrusted tags and separators inside default 6k/10k budgets", () => {
    const entries = Array.from({ length: 10 }, (_, i) =>
      makeTextEntry({
        index: i + 1,
        body: `Excerpt body ${i + 1}: ${"knowledge context sentence with 中文内容 ".repeat(22)}`,
        trustTier: i % 3 === 0 ? "external_clip" : i % 3 === 1 ? "agent_authored" : "owner_authored",
      }),
    );
    const question = `How does the unified ledger settle all wrappers? ${"Explain carefully. ".repeat(20)}`;

    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        for (const [depth, defaultBudget] of [
          ["concise", 6000],
          ["detailed", 10_000],
        ] as const) {
          const result = settleAskEvidencePrompt(question, entries, depth);
          expect(buildAskEvidencePrompt(question, entries, depth)).toBe(result.evidencePrompt);
          expect(result.totalTokens).toBe(countBpeTokens(result.evidencePrompt));
          expect(result.totalTokens).toBeLessThanOrEqual(defaultBudget);
          expect(result.totalUtf8Bytes).toBe(computeUtf8ByteLength(result.evidencePrompt));
          expect(result.citations.length).toBeGreaterThan(0);
          expectCitationAlignment(result, entries);
          if (result.citations.length < entries.length) {
            expect(result.truncationReason === "token_budget" ||
              result.truncationReason === "token_and_utf8_byte_budget").toBe(true);
          }
        }
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("never returns ghost citations when budget cannot fit all evidence; [1]..[k] stays 1:1", () => {
    const entries = Array.from({ length: 7 }, (_, i) =>
      makeTextEntry({
        index: i + 1,
        body: `Candidate ${i + 1} ${"long evidence payload with untrusted wrapper accounting. ".repeat(30)}`,
        trustTier: "external_clip",
      }),
    );
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        const budget = 520;
        const result = settleAskEvidencePrompt("Summarize the evidence budget", entries, "concise", {
          maxContextTokens: budget,
          perBlockCap: 420,
        });
        expect(result.totalTokens).toBe(countBpeTokens(result.evidencePrompt));
        expect(result.totalTokens).toBeLessThanOrEqual(budget);
        expect(result.citations.length).toBeGreaterThan(0);
        expect(result.citations.length).toBeLessThan(entries.length);
        expectCitationAlignment(result, entries);
        const nextIndex = result.citations.length + 1;
        expect(result.evidencePrompt).not.toContain(`\n[${nextIndex}] [`);
        expect(result.evidencePrompt.match(/<ask_untrusted_source_/g)?.length).toBe(
          result.citations.length,
        );
        expect(result.evidencePrompt.match(/<\/ask_untrusted_source_/g)?.length).toBe(
          result.citations.length,
        );
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("enforces independent maxUtf8Bytes and keeps normal zh/en token capacity", () => {
    const zhBody = "知识库需要把离线同步、权限边界、增量分块与全文检索统一在稳定的内核里，避免重复实现过滤逻辑。".repeat(
      20,
    );
    const enBody =
      "Inkade keeps context budget accounting honest for normal prose, code and structured evidence blocks. ".repeat(
        20,
      );

    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        for (const [label, body] of [["zh", zhBody], ["en", enBody]] as const) {
          const ownerEntry = makeTextEntry({
            index: 1,
            body,
            trustTier: "owner_authored",
            title: `Capacity ${label}`,
          });
          const uncapped = settleAskEvidencePrompt("q", [ownerEntry], "concise", {
            maxContextTokens: 220,
            perBlockCap: 1000,
          });
          expect(uncapped.totalTokens).toBe(countBpeTokens(uncapped.evidencePrompt));
          expect(uncapped.totalTokens).toBeLessThanOrEqual(220);
          expect(uncapped.totalTokens).toBeGreaterThanOrEqual(Math.ceil(220 * 0.75));
          expect(countTokensForMode(uncapped.evidencePrompt, "bpe")).toBeGreaterThanOrEqual(
            Math.ceil(220 * 0.75),
          );
          expectCitationAlignment(uncapped, [ownerEntry]);

          const capped = settleAskEvidencePrompt("q", [ownerEntry], "concise", {
            maxContextTokens: 6000,
            perBlockCap: 1100,
            maxUtf8Bytes: 360,
          });
          expect(capped.totalUtf8Bytes).toBe(computeUtf8ByteLength(capped.evidencePrompt));
          expect(capped.totalUtf8Bytes).toBeLessThanOrEqual(360);
          expect(capped.totalTokens).toBeLessThanOrEqual(6000);
          expect(capped.totalTokens).toBeLessThan(uncapped.totalTokens);
          expectCitationAlignment(capped, [ownerEntry]);

          const extremeCapped = settleAskEvidencePrompt(
            "q",
            [makeTextEntry({ index: 1, body: zhBody, trustTier: "external_clip" })],
            "concise",
            { maxContextTokens: 6000, perBlockCap: 1100, maxUtf8Bytes: 12 },
          );
          expect(extremeCapped.totalUtf8Bytes).toBeLessThanOrEqual(12);
          expect(extremeCapped.totalTokens).toBeLessThanOrEqual(6000);
          expect(extremeCapped.citations.length).toBeLessThanOrEqual(1);
          expectCitationAlignment(extremeCapped, [
            makeTextEntry({ index: 1, body: zhBody, trustTier: "external_clip" }),
          ]);
        }
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("long question alone is truncated inside budget without emitting ghost citations", () => {
    const entries = [
      makeTextEntry({ index: 1, body: "Should never produce a citation.", trustTier: "external_clip" }),
    ];
    const longQuestion = "question words repeated to consume the entire context budget ".repeat(80);
    for (const mode of ["estimate", "bpe"] as const) {
      resetTokenCountingForTests();
      configureTokenCountingMode(mode);
      try {
        const budget = 200;
        const result = settleAskEvidencePrompt(longQuestion, entries, "concise", {
          maxContextTokens: budget,
        });
        expect(result.totalTokens).toBe(countBpeTokens(result.evidencePrompt));
        expect(result.totalTokens).toBeLessThanOrEqual(budget);
        expect(result.citations).toEqual([]);
        expect(indexedMetaLines(result.evidencePrompt)).toEqual([]);
        expect(result.evidencePrompt).not.toContain("[1] [document]");
      } finally {
        resetTokenCountingForTests();
      }
    }
  });

  test("[P1-1] bpe mode keeps every <ask_untrusted_source_N> block strictly <= default perBlockCap (750/1100) and tight caps", () => {
    const body =
      "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau. ".repeat(
        60,
      );
    configureTokenCountingMode("bpe");
    try {
      for (const [depth, perBlockCap] of [
        ["concise", 750],
        ["detailed", 1100],
      ] as const) {
        for (const titleLen of [4, 12, 27, 45, 72]) {
          const entry = makeTextEntry({
            index: 1,
            title: "T".repeat(titleLen),
            body,
            trustTier: "external_clip",
          });
          const settled = settleAskEvidencePrompt("Summarize", [entry], depth);
          expect(settled.totalTokens).toBe(countBpeTokens(settled.evidencePrompt));
          expect(settled.citations).toHaveLength(1);
          const blockStart = settled.evidencePrompt.indexOf("[1] [document]");
          const block = settled.evidencePrompt.slice(blockStart);
          expect(countBpeTokens(block)).toBeLessThanOrEqual(perBlockCap);
          expectCitationAlignment(settled, [entry]);
        }
      }

      for (const tightCap of [73, 74, 75, 76, 77, 78]) {
        const entry = makeTextEntry({
          index: 1,
          title: "Untrusted Block Title",
          body,
          trustTier: "external_clip",
        });
        const settled = settleAskEvidencePrompt("Q", [entry], "concise", {
          maxContextTokens: 6000,
          perBlockCap: tightCap,
        });
        expect(settled.totalTokens).toBe(countBpeTokens(settled.evidencePrompt));
        if (settled.citations.length > 0) {
          const block = settled.evidencePrompt.slice(settled.evidencePrompt.indexOf("[1] [document]"));
          expect(countBpeTokens(block)).toBeLessThanOrEqual(tightCap);
        }
      }
    } finally {
      resetTokenCountingForTests();
    }
  });
});
