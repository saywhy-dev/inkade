import { describe, expect, it } from "bun:test";
import {
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  buildHighlightContextFromText,
  commentAnchorSchema,
  createNormalizedTextIndex,
  matchHighlightAnchor,
  matchHighlightAnchorContextual,
  matchHighlightAnchorContextualWithIndex,
  type CommentAnchor,
  type EntityCommentRecord,
} from "@inkade/core";
import fc from "fast-check";

function makeAnchoredCommentRecord(
  id: string,
  anchor: CommentAnchor,
): EntityCommentRecord {
  return {
    id: asEntityCommentId(id),
    workspaceId: asWorkspaceId("ws_roundtrip"),
    spaceId: asSpaceId("spc_roundtrip"),
    targetType: "document",
    targetId: "doc_roundtrip",
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor,
    bodyMarkdown: "Roundtrip check",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: "usr_1",
    authorName: "Owner",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
  };
}

interface AnchorCaseInput {
  readonly doc: string;
  readonly start: number;
  readonly end: number;
  readonly prependEdit?: string;
  readonly appendEdit?: string;
}

function verifyRoundtripCase(sample: AnchorCaseInput, index: number): void {
  const rawQuote = sample.doc.slice(sample.start, sample.end);
  const extracted = buildHighlightContextFromText(sample.doc, rawQuote, sample.start, 48);
  expect(extracted).not.toBeNull();

  const wireJson = JSON.stringify({
    quote: extracted!.quote,
    prefixContext: extracted!.prefixContext,
    suffixContext: extracted!.suffixContext,
    anchorStatus: "anchored",
  });
  const parsedAnchor = commentAnchorSchema.parse(JSON.parse(wireJson));
  const record = makeAnchoredCommentRecord(`cmt_rt_${index}`, parsedAnchor);

  const directMatch = matchHighlightAnchor(sample.doc, {
    quote: record.anchor?.quote ?? "",
    prefixContext: record.anchor?.prefixContext,
    suffixContext: record.anchor?.suffixContext,
  });
  expect(directMatch).not.toBeNull();
  expect(sample.doc.slice(directMatch!.start, directMatch!.end)).toBe(extracted!.quote);

  const ctxMatch = matchHighlightAnchorContextual(sample.doc, {
    quote: record.anchor?.quote ?? "",
    prefixContext: record.anchor?.prefixContext,
    suffixContext: record.anchor?.suffixContext,
  });
  expect(ctxMatch).not.toBeNull();
  expect(sample.doc.slice(ctxMatch!.start, ctxMatch!.end)).toBe(extracted!.quote);

  if (sample.prependEdit !== undefined || sample.appendEdit !== undefined) {
    const editedDoc = `${sample.prependEdit ?? ""}${sample.doc}${sample.appendEdit ?? ""}`;
    const shiftedIndex = createNormalizedTextIndex(editedDoc);
    const shiftedMatch = matchHighlightAnchorContextualWithIndex(shiftedIndex, {
      quote: record.anchor?.quote ?? "",
      prefixContext: record.anchor?.prefixContext,
      suffixContext: record.anchor?.suffixContext,
    });
    expect(shiftedMatch).not.toBeNull();
    expect(editedDoc.slice(shiftedMatch!.start, shiftedMatch!.end)).toBe(extracted!.quote);
    if (sample.prependEdit && sample.doc.indexOf(extracted!.quote) === sample.start) {
      expect(shiftedMatch!.start).toBeGreaterThanOrEqual(sample.prependEdit.length);
    }
  }
}

function buildDeterministicBoundaryMatrix(): AnchorCaseInput[] {
  const cases: AnchorCaseInput[] = [];
  const fixtures: ReadonlyArray<{
    readonly prefix: string;
    readonly quote: string;
    readonly suffix: string;
    readonly prependEdit?: string;
    readonly appendEdit?: string;
  }> = [
    {
      prefix: "前言中英混排：Inkade Kernel V2 supports ",
      quote: "结构化批注与零偏移锚点",
      suffix: " across CJK & Latin prose.",
      prependEdit: "新增顶部导语段落。\n\n",
    },
    {
      prefix: "Emoji & surrogate pairs 🚀✨ before ",
      quote: "家族表情 👨‍👩‍👧‍👦 与代理对 🎯🧪 文本",
      suffix: " followed by trailing 🎉 symbols.",
      prependEdit: "🔥 Prefix edit ",
      appendEdit: " 💡 Suffix edit",
    },
    {
      prefix: "Section A mentions duplicate phrase. Section B uniquely states ",
      quote: "duplicate phrase",
      suffix: " with distinct suffix B.",
      prependEdit: "Section 0 also repeats duplicate phrase! ",
    },
    {
      prefix: "First occurrence: alpha clause. Second occurrence: alpha clause. Third: ",
      quote: "alpha clause",
      suffix: " (canonical third).",
    },
    {
      prefix: "Paragraph one ends cleanly.\n\n",
      quote: "Cross-paragraph start\n\nSecond paragraph continuation",
      suffix: "\n\nThird paragraph follows.",
      prependEdit: "Prepended heading\n\n",
    },
    {
      prefix: "Markdown syntax edge: ",
      quote: "**bold** + `inline_code` + ==highlight== + [[Doc#Sec|Alias]]",
      suffix: " and [link](https://example.com?a=1&b=2).",
    },
    {
      prefix: "Special CJK & typographic punctuation: ",
      quote: "“引用”—…【括号】「直角引号」（全角）！？",
      suffix: " — end.",
    },
    {
      prefix: "Whitespace variations:\t\t",
      quote: "multi   space\tand\nnewline   anchor",
      suffix: "\n\ttrailing whitespace.",
    },
    {
      prefix: "- [ ] Checklist item alpha\n- [x] ",
      quote: "Task promotion anchor target",
      suffix: "\n- [ ] Checklist item gamma",
    },
    {
      prefix: "> [!IMPORTANT]\n> ",
      quote: "Callout quoted rule must stay anchored",
      suffix: "\n\nRegular prose resumes.",
    },
  ];

  // Expand each fixture across 10 deterministic prefix/suffix variations = 100 boundary cases
  for (let i = 0; i < fixtures.length; i += 1) {
    const f = fixtures[i]!;
    for (let v = 0; v < 10; v += 1) {
      const padding = v === 0 ? "" : `[Variant ${v} 中英混合 🚀] `;
      const doc = `${padding}${f.prefix}${f.quote}${f.suffix}${v % 2 === 0 ? " tail" : "\n\n尾注"}`;
      const start = padding.length + f.prefix.length;
      const end = start + f.quote.length;
      cases.push({
        doc,
        start,
        end,
        prependEdit: f.prependEdit ?? `Prepended block ${v} 🚀\n\n`,
        appendEdit: f.appendEdit ?? `\n\nAppended note ${v}`,
      });
    }
  }
  return cases;
}

describe("M5-02a: 1,000-case Marginalia EntityCommentAnchor roundtrip equivalence", () => {
  it("runs 1,000 deterministic + seeded fast-check cases with 100% lossless re-anchoring within 5s", () => {
    const startedAt = performance.now();
    let executedCases = 0;

    // 1. 100 deterministic edge-matrix cases
    const deterministicMatrix = buildDeterministicBoundaryMatrix();
    expect(deterministicMatrix).toHaveLength(100);
    for (const sample of deterministicMatrix) {
      verifyRoundtripCase(sample, executedCases);
      executedCases += 1;
    }

    // 2. 900 seeded fast-check cases (total = 1,000 cases)
    const tokenArb = fc.constantFrom(
      "alpha",
      "beta",
      "kernel",
      "文档锚点",
      "企业级底座",
      "🚀",
      "👨‍👩‍👧‍👦",
      "snake_case_id",
      "**bold**",
      "`code`",
      "[[Link]]",
      "“中文引号”",
      "—",
      "…",
      "123",
    );
    const segmentArb = fc
      .array(tokenArb, { minLength: 2, maxLength: 6 })
      .map((tokens) => tokens.join(" "));
    const separatorArb = fc.constantFrom(" ", "  ", "\n", "\n\n", " — ", "\t");

    fc.assert(
      fc.property(
        segmentArb,
        separatorArb,
        segmentArb,
        separatorArb,
        segmentArb,
        segmentArb,
        (prefixHead, sep1, quoteCore, sep2, suffixTail, prependEdit) => {
          const uniqueAnchorPrefix = `${prefixHead} #ctx_${executedCases % 97}#${sep1}`;
          const quote = quoteCore.trim();
          if (!quote) return;
          // Repeat the quote earlier in the document to force prefix/suffix disambiguation on every run!
          const decoy = `Decoy occurrence: ${quote} (earlier decoy). `;
          const doc = `${decoy}${uniqueAnchorPrefix}${quote}${sep2}${suffixTail}`;
          const start = decoy.length + uniqueAnchorPrefix.length;
          const end = start + quote.length;
          verifyRoundtripCase(
            {
              doc,
              start,
              end,
              prependEdit: `${prependEdit}\n\n`,
              appendEdit: `\n\n${suffixTail}`,
            },
            executedCases,
          );
          executedCases += 1;
        },
      ),
      { numRuns: 900, seed: 20260502 },
    );

    const elapsedMs = performance.now() - startedAt;
    console.log(
      `[marginalia-anchor-roundtrip] verified ${executedCases} cases in ${elapsedMs.toFixed(2)}ms`,
    );
    expect(executedCases).toBe(1_000);
    expect(elapsedMs).toBeLessThan(5_000);
  });
});
