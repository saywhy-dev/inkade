import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  CONTROL_PLANE_PROPERTY_KEYS,
  parseMarkdownWithFrontmatter,
  serializeMarkdownWithFrontmatter,
  stripControlPlaneProperties,
} from "./frontmatter.ts";
import { isValidDailyDate } from "./ids.ts";
import { extractArtifactBlocks, formatInkadeArtifactFence } from "./markdown/artifact.ts";
import {
  isSafeExportHref,
  isSafeExportSrc,
  sanitizeHastUrlAttributes,
} from "./url.ts";
import { buildFtsMatchQuery, tokenizeForSearch } from "./cjk.ts";
import type { TaskRecurrenceRule } from "./task-schemas.ts";
import { computeNextRecurrenceDate, isValidTaskRecurrenceRule } from "./schedule-runtime.ts";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
} from "./types/artifact.ts";

const FC_OPTIONS = { seed: 42, numRuns: 100 } as const;

const arbSafeKey: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-z][a-zA-Z0-9_-]{0,14}$/)
  .filter((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype");

const arbYamlSafeString: fc.Arbitrary<string> = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9 _./:@#-]{1,40}$/),
  fc.constantFrom(
    "中文标题: 架构设计",
    "Line 1\n---\nLine 2",
    "true",
    "12345",
    "quote \"double\" and 'single'",
    "key: value # not a comment",
  ),
);

const arbYamlScalar: fc.Arbitrary<string | number | boolean> = fc.oneof(
  arbYamlSafeString,
  fc.integer({ min: -100_000, max: 100_000 }),
  fc.boolean(),
);

const arbYamlValue: fc.Arbitrary<unknown> = fc.oneof(
  arbYamlScalar,
  fc.array(arbYamlScalar, { maxLength: 5 }),
  fc.dictionary(arbSafeKey, arbYamlScalar, { minKeys: 0, maxKeys: 3 }),
);

const arbFrontmatter: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
  arbSafeKey,
  arbYamlValue,
  { minKeys: 1, maxKeys: 6 },
);

const arbBodyMarkdown: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      fc.stringMatching(/^[A-Za-z0-9 .,!?-]{1,40}$/),
      fc.constantFrom("# Heading", "## 子章节", "- item 1", "```ts\nconst a = 1;\n```", "Body text"),
    ),
    { minLength: 0, maxLength: 5 },
  )
  .map((lines) => lines.join("\n"));

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const arbValidIsoDate: fc.Arbitrary<string> = fc
  .tuple(fc.integer({ min: 1970, max: 2099 }), fc.integer({ min: 1, max: 12 }))
  .chain(([year, month]) => {
    const maxDay = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!;
    return fc.integer({ min: 1, max: maxDay }).map(
      (day) =>
        `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    );
  });

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

const arbValidRecurrenceRule: fc.Arbitrary<TaskRecurrenceRule> = fc.oneof(
  fc.constantFrom<TaskRecurrenceRule>("daily", "weekdays", "weekly", "monthly"),
  fc.integer({ min: 1, max: 30 }).map((n) => `FREQ=DAILY;INTERVAL=${n}`),
  fc
    .tuple(
      fc.integer({ min: 1, max: 8 }),
      fc.subarray([...WEEKDAYS], { minLength: 1, maxLength: 7 }),
      fc.boolean(),
    )
    .map(
      ([interval, days, withPrefix]) =>
        `${withPrefix ? "RRULE:" : ""}FREQ=WEEKLY;INTERVAL=${interval};BYDAY=${days.join(",")}`,
    ),
  fc
    .tuple(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 28 }))
    .map(([interval, day]) => `FREQ=MONTHLY;INTERVAL=${interval};BYMONTHDAY=${day}`),
  fc
    .tuple(fc.constantFrom("1", "-1"), fc.constantFrom(...WEEKDAYS))
    .map(([ord, day]) => `FREQ=MONTHLY;BYDAY=${ord}${day}`),
  fc.integer({ min: 1, max: 4 }).map((interval) => `FREQ=YEARLY;INTERVAL=${interval}`),
);

function randomCase(base: string, mask: readonly boolean[]): string {
  return [...base]
    .map((ch, idx) => (mask[idx % mask.length] ? ch.toUpperCase() : ch.toLowerCase()))
    .join("");
}

function encodeCharObfuscation(ch: string, mode: "raw" | "dec" | "hex" | "pct"): string {
  const code = ch.charCodeAt(0);
  switch (mode) {
    case "raw":
      return ch;
    case "dec":
      return `&#${code};`;
    case "hex":
      return `&#x${code.toString(16)};`;
    case "pct":
      return `%${code.toString(16).padStart(2, "0")}`;
  }
}

const arbObfuscatedDangerousUrl: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom("javascript", "vbscript", "data"),
    fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
    fc.constantFrom("", " ", "\t", "\n", "\u0000", "\u0007", "%20", "&nbsp;"),
    fc.constantFrom("", "\t", "\n", "\r", "\u0000", "\u001f", "\u007f", "&tab;", "&newline;", "%0a", "%09"),
    fc.integer({ min: 1, max: 3 }),
    fc.constantFrom<"raw" | "dec" | "hex" | "pct">("raw", "dec", "hex", "pct"),
    fc.constantFrom(":", "&#58;", "&#00058;", "&#x3a;", "&#X3A;", "&colon;", "%3a", "%3A"),
    fc.oneof(
      fc.stringMatching(/^[A-Za-z0-9()_.,;/=+?<>-]{1,32}$/),
      fc.constantFrom(
        "alert(1)",
        "void(0)",
        "text/html,<script>alert(1)</script>",
        "image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "application/javascript,alert(1)",
      ),
    ),
  )
  .map(([scheme, caseMask, lead, innerCtrl, splitAt, firstCharMode, colon, rawPayload]) => {
    const cased = randomCase(scheme, caseMask);
    const first = encodeCharObfuscation(cased[0]!, firstCharMode);
    const rest = cased.slice(1);
    const cut = Math.min(splitAt, rest.length);
    const mutatedScheme = `${first}${rest.slice(0, cut)}${innerCtrl}${rest.slice(cut)}`;
    const payload =
      scheme === "data" && !/^image\/(?:png|jpeg|gif|webp);base64,/i.test(rawPayload)
        ? rawPayload.includes("/")
          ? rawPayload
          : `text/html,${rawPayload}`
        : scheme === "data"
          ? `text/html,${rawPayload}`
          : rawPayload;
    return `${lead}${mutatedScheme}${colon}${payload}`;
  });

describe("frontmatter, artifact fence, URL sanitization, FTS query, and recurrence properties (fast-check)", () => {
  test("frontmatter serialize -> parse roundtrip is lossless and idempotent, and stripControlPlaneProperties removes all control keys", () => {
    fc.assert(
      fc.property(arbFrontmatter, arbBodyMarkdown, (frontmatter, bodyMarkdown) => {
        const serialized = serializeMarkdownWithFrontmatter({ bodyMarkdown, frontmatter });
        const parsed = parseMarkdownWithFrontmatter(serialized);

        expect(parsed.hasFrontmatter).toBe(true);
        expect(parsed.warnings).toEqual([]);
        expect(parsed.frontmatter).toEqual(frontmatter);

        const expectedBody = bodyMarkdown.replace(/^\n+/, "").trimEnd();
        expect(parsed.bodyMarkdown).toBe(expectedBody ? `${expectedBody}\n` : "");

        // Re-serializing parsed output must converge byte-for-byte
        const reSerialized = serializeMarkdownWithFrontmatter({
          bodyMarkdown: parsed.bodyMarkdown,
          frontmatter: parsed.frontmatter,
        });
        expect(reSerialized).toBe(serialized);
      }),
      FC_OPTIONS,
    );

    fc.assert(
      fc.property(
        arbFrontmatter,
        fc.subarray([...CONTROL_PLANE_PROPERTY_KEYS], { minLength: 1 }),
        (safeProps, injectedControlKeys) => {
          const mixed: Record<string, unknown> = { ...safeProps };
          for (const key of injectedControlKeys) {
            mixed[key] = "spoofed";
          }
          const stripped = stripControlPlaneProperties(mixed);
          expect(stripped).not.toBeNull();
          expect(stripped).not.toBeUndefined();
          for (const key of CONTROL_PLANE_PROPERTY_KEYS) {
            expect(key in (stripped ?? {})).toBe(false);
          }
          for (const [k, v] of Object.entries(safeProps)) {
            if (!CONTROL_PLANE_PROPERTY_KEYS.has(k)) {
              expect(stripped?.[k]).toEqual(v);
            }
          }
        },
      ),
      FC_OPTIONS,
    );
  });

  test("formatInkadeArtifactFence + extractArtifactBlocks never closes early or escapes on arbitrary consecutive backtick runs", () => {
    const arbBacktickTitle = fc
      .tuple(
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 1, max: 20 }),
        fc.constantFrom("Chart", "Widget", "图表", "Summary: v2"),
        fc.boolean(),
      )
      .map(([run1, run2, label, includeFakeClose]) => {
        const ticks1 = "`".repeat(run1);
        const ticks2 = "`".repeat(run2);
        return includeFakeClose
          ? `${label} ${ticks1}\n${ticks2}\n\`\`\`inkade-artifact\nid: art_injected\n\`\`\` ${ticks1}`
          : `${label} ${ticks1} middle ${ticks2}`;
      });

    fc.assert(
      fc.property(
        fc.stringMatching(/^art_[a-z0-9]{4,12}$/),
        arbBacktickTitle,
        fc.option(fc.integer({ min: -50, max: 3000 }), { nil: undefined }),
        fc.constantFrom("# Prefix Heading\n\nIntro paragraph.", "Before block."),
        fc.constantFrom("Trailing paragraph.", "## Footer\n\nDone."),
        (id, title, height, prefix, suffix) => {
          const fence = formatInkadeArtifactFence({ id, title, height });
          const doc = `${prefix}\n\n${fence}\n\n${suffix}`;
          const blocks = extractArtifactBlocks(doc);

          expect(blocks).toHaveLength(1);
          const block = blocks[0]!;
          expect(block.id).toBe(id);
          expect(block.title).toBe(title.trim());

          const expectedHeight =
            height === undefined
              ? ARTIFACT_DEFAULT_HEIGHT_PX
              : height <= 0
                ? undefined
                : Math.min(ARTIFACT_MAX_HEIGHT_PX, Math.max(ARTIFACT_MIN_HEIGHT_PX, height));
          expect(block.height).toBe(expectedHeight);

          // Exact offset boundaries guarantee zero leakage into surrounding Markdown
          expect(doc.slice(0, block.startOffset)).toBe(`${prefix}\n\n`);
          expect(doc.slice(block.endOffset)).toBe(`\n\n${suffix}`);
          expect(block.rawFence).toBe(fence);
        },
      ),
      FC_OPTIONS,
    );
  });

  test("isSafeExportHref and sanitizeHastUrlAttributes reject/strip 100% of obfuscated javascript:/data:/vbscript: URLs", () => {
    fc.assert(
      fc.property(arbObfuscatedDangerousUrl, (dangerousUrl) => {
        expect(isSafeExportHref(dangerousUrl)).toBe(false);
        expect(isSafeExportSrc(dangerousUrl)).toBe(false);

        const tree = {
          type: "root",
          children: [
            {
              type: "element",
              tagName: "a",
              properties: { href: dangerousUrl, title: "safe-title" },
              children: [],
            },
            {
              type: "element",
              tagName: "img",
              properties: { src: dangerousUrl, alt: "safe-alt" },
              children: [],
            },
            {
              type: "element",
              tagName: "iframe",
              properties: { src: dangerousUrl },
              children: [],
            },
            {
              type: "element",
              tagName: "object",
              properties: { data: dangerousUrl },
              children: [],
            },
            {
              type: "element",
              tagName: "form",
              properties: { action: dangerousUrl, formAction: dangerousUrl },
              children: [
                {
                  type: "element",
                  tagName: "button",
                  properties: { formaction: dangerousUrl, type: "submit" },
                  children: [],
                },
                {
                  type: "element",
                  tagName: "use",
                  properties: { xlinkHref: dangerousUrl },
                  children: [],
                },
              ],
            },
            {
              type: "element",
              tagName: "a",
              properties: { href: "https://inkade.app/safe" },
              children: [],
            },
            {
              type: "element",
              tagName: "img",
              properties: { src: "data:image/png;base64,iVBORw0KGgo=" },
              children: [],
            },
          ],
        };

        sanitizeHastUrlAttributes(tree);

        const [anchor, img, iframe, obj, form, safeAnchor, safeImg] = tree.children;
        expect(anchor?.properties?.href).toBeUndefined();
        expect(anchor?.properties?.title).toBe("safe-title");
        expect(img?.properties?.src).toBeUndefined();
        expect(img?.properties?.alt).toBe("safe-alt");
        expect(iframe?.properties?.src).toBeUndefined();
        expect(obj?.properties?.data).toBeUndefined();
        expect(form?.properties?.action).toBeUndefined();
        expect(form?.properties?.formAction).toBeUndefined();
        expect(form?.children[0]?.properties?.formaction).toBeUndefined();
        expect(form?.children[0]?.properties?.type).toBe("submit");
        expect(form?.children[1]?.properties?.xlinkHref).toBeUndefined();
        expect(safeAnchor?.properties?.href).toBe("https://inkade.app/safe");
        expect(safeImg?.properties?.src).toBe("data:image/png;base64,iVBORw0KGgo=");
      }),
      FC_OPTIONS,
    );
  });

  test("buildFtsMatchQuery never throws on arbitrary Unicode or SQLite FTS5 operators and emits strictly quoted clauses", () => {
    const arbFtsAdversarial: fc.Arbitrary<string> = fc.oneof(
      fc.string({ unit: "binary", maxLength: 80 }),
      fc
        .array(
          fc.constantFrom(
            "AND",
            "OR",
            "NOT",
            "NEAR",
            "NEAR/3",
            "*",
            "^",
            ":",
            '"',
            "'",
            "(",
            ")",
            "[",
            "]",
            "{",
            "}",
            "-",
            "+",
            "\u0000",
            "\n",
            "知识库",
            "检索",
            "RAG检索",
            "🚀✨",
            "日本語",
            "한국어",
            "col:value",
            'foo"bar',
          ),
          { minLength: 0, maxLength: 10 },
        )
        .map((parts) => parts.join(" ")),
    );

    fc.assert(
      fc.property(arbFtsAdversarial, (rawQuery) => {
        const result = buildFtsMatchQuery(rawQuery);
        const tokens = tokenizeForSearch(rawQuery);
        expect(typeof tokens).toBe("string");

        const hasSearchableChar = /[\p{L}\p{N}_]/u.test(rawQuery);
        if (!hasSearchableChar) {
          expect(result).toBeNull();
          return;
        }

        expect(typeof result).toBe("string");
        expect((result ?? "").length).toBeGreaterThan(0);

        const clauses = (result ?? "").split(" ");
        expect(new Set(clauses).size).toBe(clauses.length);
        for (const clause of clauses) {
          expect(clause).toMatch(/^"[^"]+"\*?$/);
        }

        // Deterministic across repeated invocations
        expect(buildFtsMatchQuery(rawQuery)).toBe(result);
      }),
      FC_OPTIONS,
    );
  });

  test("computeNextRecurrenceDate always returns a valid daily date strictly greater than the base date", () => {
    fc.assert(
      fc.property(arbValidIsoDate, arbValidRecurrenceRule, (baseIsoDate, rule) => {
        expect(isValidDailyDate(baseIsoDate)).toBe(true);
        expect(isValidTaskRecurrenceRule(rule)).toBe(true);

        const next = computeNextRecurrenceDate(baseIsoDate, rule);
        expect(isValidDailyDate(next)).toBe(true);
        expect(next > baseIsoDate).toBe(true);

        if (rule === "weekdays") {
          const [y = 1970, m = 1, d = 1] = next.split("-").map(Number);
          const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
          expect(utcDay).toBeGreaterThanOrEqual(1);
          expect(utcDay).toBeLessThanOrEqual(5);
        }
      }),
      FC_OPTIONS,
    );
  });
});
