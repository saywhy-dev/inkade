import { describe, expect, it } from "bun:test";
import { computeRevisionDiff } from "@inkade/core";
import fc from "fast-check";
import {
  buildInlineReviewModel,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
  type SuggestionDecision,
} from "../core/track-changes/diff-model.ts";
import { maskMarkdownCodeBlocksAndSpans } from "../markdown/syntax.ts";
import { tokenizeInlineMarkdown } from "../render/InkadeInlineMarkdown.tsx";
import { stabilizeStreamingMarkdown } from "../render/InkadeRichText.tsx";

const PBT_CONFIG = { seed: 42, numRuns: 100 } as const;

const MARKDOWN_LINE_POOL = [
  "",
  "   ",
  "# 标题一",
  "## Hybrid Search Model (RRF)",
  "> [!NOTE]",
  "> [!TIP]",
  "> [!WARNING]",
  "> 引用内容与中文段落",
  "- [ ] 待办事项 A",
  "- [x] 已完成事项 🚀",
  "1. 有序列表项",
  "```ts",
  "const user_auth_token = 'abc';",
  "```",
  "~~~md",
  "~~~",
  "$$x^2 + y^2 = z^2$$",
  "Plain English paragraph with snake_case_var and `inline_code`.",
  "中文长段落：支持 CJK 检索与行内差异比对。",
] as const;

const markdownLineArb = fc.oneof(
  fc.constantFrom(...MARKDOWN_LINE_POOL),
  fc.string({ minLength: 0, maxLength: 32 }).map((s) => s.replace(/[\r\n]/g, "")),
);

const markdownDocArb = fc.oneof(
  fc.constant(""),
  fc.constant("\n"),
  fc.constant("\n\n"),
  fc.array(markdownLineArb, { minLength: 1, maxLength: 14 }).map((lines) => lines.join("\n")),
);

const CODE_MASK_FRAGMENTS = [
  "```",
  "````",
  "```ts\n",
  "```bad`info\n",
  "~~~",
  "~~~~\n",
  "~~~py\n",
  "> ",
  "> > ",
  "   > ",
  "`inline`",
  "``double ` inner``",
  "\\`escaped`",
  "\\\\`code`",
  "`unclosed",
  "\n",
  "\r\n",
  "\n\n",
  "中文内容",
  "🚀✨",
  "**bold** ==hl== [[Wiki]]",
  "<details><summary>s</summary></details>",
] as const;

const codeMaskMarkdownArb = fc
  .array(
    fc.oneof(
      fc.constantFrom(...CODE_MASK_FRAGMENTS),
      fc.string({ minLength: 0, maxLength: 18 }),
    ),
    { minLength: 0, maxLength: 14 },
  )
  .map((parts) => parts.join(""));

const snakeCaseIdentifierArb = fc
  .array(fc.stringMatching(/^[a-z][a-z0-9]{1,6}$/), { minLength: 2, maxLength: 4 })
  .map((parts) => parts.join("_"));

describe("packages/editor markdown, diff-model, masking & streaming property-based invariants", () => {
  it("buildInlineReviewModel + reconstructMarkdownFromSuggestions reconstructs exact oldMarkdown on reject-all and newMarkdown on accept-all", () => {
    fc.assert(
      fc.property(markdownDocArb, markdownDocArb, (oldMarkdown, newMarkdown) => {
        const model = buildInlineReviewModel(oldMarkdown, newMarkdown);

        const allRejected: Record<string, SuggestionDecision> = Object.fromEntries(
          model.hunks.map((h) => [h.id, "rejected" as const]),
        );
        const allAccepted: Record<string, SuggestionDecision> = Object.fromEntries(
          model.hunks.map((h) => [h.id, "accepted" as const]),
        );

        expect(reconstructMarkdownFromSuggestions(model.segments, allRejected)).toBe(oldMarkdown);
        expect(reconstructMarkdownFromSuggestions(model.segments, allAccepted)).toBe(newMarkdown);

        // Pending fallback symmetry
        expect(reconstructMarkdownFromSuggestions(model.segments, {}, "old")).toBe(oldMarkdown);
        expect(reconstructMarkdownFromSuggestions(model.segments, {}, "new")).toBe(newMarkdown);

        if (oldMarkdown === newMarkdown) {
          expect(model.hunks).toEqual([]);
        }
      }),
      PBT_CONFIG,
    );
  });

  it("computeWordDiffTokens conserves both oldText and newText exactly, and computeRevisionDiff satisfies zero/antisymmetry invariants", () => {
    fc.assert(
      fc.property(markdownLineArb, markdownLineArb, (oldLine, newLine) => {
        const tokens = computeWordDiffTokens(oldLine, newLine);
        const rebuiltOld = tokens
          .filter((t) => t.kind !== "insert")
          .map((t) => t.text)
          .join("");
        const rebuiltNew = tokens
          .filter((t) => t.kind !== "delete")
          .map((t) => t.text)
          .join("");

        expect(rebuiltOld).toBe(oldLine);
        expect(rebuiltNew).toBe(newLine);
      }),
      PBT_CONFIG,
    );

    fc.assert(
      fc.property(markdownDocArb, markdownDocArb, (oldMd, newMd) => {
        const selfDiff = computeRevisionDiff(oldMd, oldMd);
        expect(selfDiff.additions).toBe(0);
        expect(selfDiff.deletions).toBe(0);
        expect(selfDiff.hunks).toEqual([]);

        const fwd = computeRevisionDiff(oldMd, newMd);
        const rev = computeRevisionDiff(newMd, oldMd);
        expect(fwd.additions).toBe(rev.deletions);
        expect(fwd.deletions).toBe(rev.additions);
      }),
      PBT_CONFIG,
    );
  });

  it("maskMarkdownCodeBlocksAndSpans preserves exact length, 1:1 CR/LF offsets, space-only masking, and idempotence", () => {
    fc.assert(
      fc.property(codeMaskMarkdownArb, fc.boolean(), (src, startsAtLineBoundary) => {
        const masked = maskMarkdownCodeBlocksAndSpans(src, startsAtLineBoundary);

        // Exact 1:1 length preservation
        expect(masked.length).toBe(src.length);

        // Exact 1:1 newline & carriage-return alignment, and only spaces are substituted
        for (let i = 0; i < src.length; i += 1) {
          const origCh = src[i]!;
          const maskCh = masked[i]!;
          if (origCh === "\n" || origCh === "\r") {
            expect(maskCh).toBe(origCh);
          } else {
            expect(maskCh === origCh || maskCh === " ").toBe(true);
            expect(maskCh).not.toBe("\n");
            expect(maskCh).not.toBe("\r");
          }
        }

        // Idempotence: masking an already-masked string produces the exact same string
        expect(maskMarkdownCodeBlocksAndSpans(masked, startsAtLineBoundary)).toBe(masked);
      }),
      PBT_CONFIG,
    );
  });

  it("stabilizeStreamingMarkdown and tokenizeInlineMarkdown never throw on any streaming prefix md.slice(0, k) and preserve snake_case identifiers", () => {
    const streamDocArb = fc
      .record({
        identA: snakeCaseIdentifierArb,
        identB: snakeCaseIdentifierArb,
        fenceChar: fc.constantFrom<"```" | "~~~" | "````">("```", "~~~", "````"),
        lang: fc.constantFrom("ts", "python", "", "json"),
        prose: fc.constantFrom("分析结论：", "Streaming result with **bold** and *em*"),
        codeBody: fc.constantFrom("const x = 1;\nreturn x;", "def run_task():\n  pass"),
        closeFence: fc.boolean(),
        extraChunk: codeMaskMarkdownArb,
      })
      .map(({ identA, identB, fenceChar, lang, prose, codeBody, closeFence, extraChunk }) => {
        const lines = [
          `${prose} ${identA} 和 ${identB}`,
          `${fenceChar}${lang}`,
          `${codeBody} # ${identA}`,
          ...(closeFence ? [fenceChar] : []),
          extraChunk,
        ];
        return {
          markdown: lines.join("\n"),
          identA,
          identB,
        };
      });

    fc.assert(
      fc.property(
        streamDocArb,
        fc.array(fc.integer({ min: 0, max: 500 }), { minLength: 4, maxLength: 10 }),
        ({ markdown, identA, identB }, rawCutIndices) => {
          // Test boundary prefixes (0, full length) plus random cut points across the stream
          const cutPoints = [
            0,
            markdown.length,
            ...rawCutIndices.map((k) => k % (markdown.length + 1)),
          ];

          for (const k of cutPoints) {
            const prefix = markdown.slice(0, k);

            const stabilized = stabilizeStreamingMarkdown(prefix);
            expect(typeof stabilized).toBe("string");
            // Never truncates or mutates already-streamed content
            expect(stabilized.startsWith(prefix)).toBe(true);
            // Idempotent: stabilizing an already-stabilized stream buffer does not append extra fences
            expect(stabilizeStreamingMarkdown(stabilized)).toBe(stabilized);

            if (prefix.includes(identA)) {
              expect(stabilized).toContain(identA);
            }
            if (prefix.includes(identB)) {
              expect(stabilized).toContain(identB);
            }

            // Inline tokenizer must never throw on arbitrary streaming prefixes
            const tokens = tokenizeInlineMarkdown(prefix, { allowCitations: true });
            expect(Array.isArray(tokens)).toBe(true);
          }
        },
      ),
      PBT_CONFIG,
    );
  });

  it("tokenizeInlineMarkdown never splits snake_case identifiers into underscore emphasis across arbitrary surrounding text and prefixes", () => {
    const surroundingArb = fc.constantFrom(
      "",
      "Check ",
      "调用 ",
      "**bold** ",
      "*italic* ",
      "==highlight== ",
      "🚀 ",
      "a + ",
    );
    const trailingArb = fc.constantFrom(
      "",
      " done",
      " 完成",
      " and **more**",
      ".",
      "()",
      " [1]",
    );

    fc.assert(
      fc.property(
        surroundingArb,
        snakeCaseIdentifierArb,
        trailingArb,
        fc.integer({ min: 0, max: 200 }),
        (before, ident, after, cutSeed) => {
          const full = `${before}${ident}${after}`;
          const prefixes = [full, full.slice(0, cutSeed % (full.length + 1))];

          for (const text of prefixes) {
            const tokens = tokenizeInlineMarkdown(text, { allowCitations: true });
            // No underscore inside snake_case should turn into an italic/bold token containing part of ident
            if (text.includes(ident)) {
              const plainCombined = tokens
                .filter((t): t is Extract<typeof t, { kind: "text" }> => t.kind === "text")
                .map((t) => t.value)
                .join("");
              expect(plainCombined).toContain(ident);
            }
          }
        },
      ),
      PBT_CONFIG,
    );
  });
});
